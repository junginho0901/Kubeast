package k8s

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// appTurns sets the pages a yielding read takes in a turn and gives the big reads one place.
func appTurns(t *testing.T, pages int) {
	t.Helper()
	wasPages, wasShare := yieldPages, bigReadShare
	yieldPages, bigReadShare = pages, newClusterShare("t turns", limits.NewSlots("t turns", 1))
	t.Cleanup(func() {
		appReadsEnd(t)
		yieldPages, bigReadShare = wasPages, wasShare
	})
}

// appPages is a list of n pages that notes each it gives, and calls before of the number.
type appPages struct {
	name   string
	n      int
	mu     *sync.Mutex
	said   *[]string
	before func(page int)
	asked  int
}

func (l *appPages) page(cont string) (string, error) {
	i := 1
	if cont != "" {
		i, _ = strconv.Atoi(cont)
	}
	if l.asked++; l.asked > 10*l.n {
		return "", errors.New("asked again and again")
	}
	if l.before != nil {
		l.before(i)
	}
	l.mu.Lock()
	*l.said = append(*l.said, l.name+strconv.Itoa(i))
	l.mu.Unlock()
	if i == l.n {
		return "", nil
	}
	return strconv.Itoa(i + 1), nil
}

func (l *appPages) read(ctx context.Context) error {
	return eachPage(ctx, metav1.ListOptions{}, func(o metav1.ListOptions) (*metav1.ListMeta, error) {
		next, err := l.page(o.Continue)
		return &metav1.ListMeta{Continue: next}, err
	}, func(*metav1.ListMeta) {})
}

func (l *appPages) kind() appKind {
	return appKind{name: l.name, page: func(_ context.Context, _ string, o metav1.ListOptions) (metav1.ListMeta, int, error) {
		next, err := l.page(o.Continue)
		return metav1.ListMeta{Continue: next}, 0, err
	}}
}

func appBundleRead(ctx context.Context, kinds ...appKind) error {
	r := &appRead{left: map[string]map[string]bool{}, onePlace: true}
	return readAppKinds(ctx, r, kinds, []string{""}, func(string) error { return nil })
}

// B1, B2: a read of everything lets the next in line in after its turn and goes on where it was.
func TestAppBigReadsTakeTurns(t *testing.T) {
	appTurns(t, 2)
	var mu sync.Mutex
	var said []string
	var second sync.WaitGroup
	app := &appPages{name: "app", n: 3, mu: &mu, said: &said}
	var appErr error
	events := &appPages{name: "events", n: 12, mu: &mu, said: &said}
	events.before = func(page int) {
		if page == 2 {
			second.Go(func() { appErr = appBundleRead(yielding(context.Background()), app.kind()) })
			appWaiting(t, 1, appInPlaceLine)
		}
	}
	if err := events.read(yielding(context.Background())); err != nil {
		t.Fatal(err)
	}
	second.Wait()
	if appErr != nil {
		t.Fatal(appErr)
	}
	if at := slices.Index(said, "app2"); at < 0 || at > slices.Index(said, "events4") {
		t.Errorf("the app's second page came late: %v", said)
	}
	if len(said) != 15 || events.asked != 12 || app.asked != 3 {
		t.Errorf("%d and %d pages asked: %v", events.asked, app.asked, said)
	}
}

// B3: a read of a namespace, or as a person, keeps its place to its end.
func TestAppBigReadOfOneKeepsItsPlace(t *testing.T) {
	appTurns(t, 2)
	var mu sync.Mutex
	var said []string
	var got atomic.Bool
	var other sync.WaitGroup
	list := &appPages{name: "p", n: 10, mu: &mu, said: &said}
	list.before = func(page int) {
		if page == 3 {
			other.Go(func() {
				give, err := bigReadShare.all.Take(context.Background())
				if err == nil {
					got.Store(true)
					give()
				}
			})
			appWaiting(t, 1, []string{".(*Slots).Take"})
		}
		if got.Load() {
			t.Errorf("the place was given up before page %d", page)
		}
	}
	if err := list.read(context.Background()); err != nil {
		t.Fatal(err)
	}
	other.Wait()
}

// B4: the kinds of a bundle share one place: forty pages past the first take it twice.
func TestAppBigReadOfABundleTakesOnePlace(t *testing.T) {
	appTurns(t, 20)
	var mu sync.Mutex
	var said []string
	var kinds []appKind
	for i := range 8 {
		kinds = append(kinds, (&appPages{name: "k" + strconv.Itoa(i) + "-", n: 6, mu: &mu, said: &said}).kind())
	}
	taken := 0
	placeTaken = func() { taken++ }
	t.Cleanup(func() { placeTaken = nil })
	if err := appBundleRead(yielding(context.Background()), kinds...); err != nil {
		t.Fatal(err)
	}
	if taken != 2 || len(said) != 48 {
		t.Errorf("%d places for %d pages", taken, len(said))
	}
}

// B8: the reads of everything of three clusters end.
func TestAppBigReadsOfThreeClustersEnd(t *testing.T) {
	appTurns(t, 1)
	bigReadShare = newClusterShare("t three", limits.NewSlots("t three", 2))
	bigReadShare.registered(3)
	var all sync.WaitGroup
	var mu sync.Mutex
	for _, id := range []cluster.ID{"a", "b", "c"} {
		namespaces, a, pods := appSetsFixture()
		a.c.paged = map[string]bool{"jobs": true, "replicasets": true}
		s := appPlainService()
		s.defaultBundle.Store(a.bundle(t, id, readyInformers(t, pods...)))
		var said []string
		events := &appPages{name: "e", n: 6, mu: &mu, said: &said}
		all.Go(func() {
			if _, err := s.GetApplications(wideCaller("a@x"), nil, false); err != nil {
				t.Error(err)
			}
		})
		all.Go(func() {
			if _, err := s.GetApplicationObjects(wideCaller("b@x"), namespaces[0]+"/web", nil, false); err != nil {
				t.Error(err)
			}
		})
		all.Go(func() {
			if err := events.read(yielding(cluster.WithID(context.Background(), id))); err != nil {
				t.Error(err)
			}
		})
	}
	done := make(chan struct{})
	go func() {
		all.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(30 * time.Second):
		t.Fatal("the reads stand in each other's way")
	}
}

// B9: a cluster that does not answer a later page ends the read at its time, and no place stays taken.
func TestAppBigReadNotAnswered(t *testing.T) {
	a := &appShare{c: appCluster{items: appShareItems("shop"), paged: map[string]bool{"jobs": true}}}
	s, _ := a.service(t)
	appTurns(t, 20)
	appLimits(t, time.Second, time.Minute)
	_, release := appHold(a, func(r *http.Request) bool {
		return strings.HasSuffix(r.URL.Path, "/jobs") && r.URL.Query().Get("continue") != ""
	})
	defer release()
	done := make(chan error, 1)
	go func() {
		_, err := s.GetApplications(wideCaller("a@x"), nil, false)
		done <- err
	}()
	select {
	case err := <-done:
		if err == nil {
			t.Error("a read without its jobs was answered")
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the read did not end")
	}
	appReadsEnd(t)
	if n := bigReadShare.all.InUse(); n != 0 {
		t.Errorf("%d places taken", n)
	}
}
