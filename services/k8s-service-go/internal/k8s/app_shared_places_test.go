package k8s

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// appTwoClusters are a service of the clusters "default" and "other", both with shop's application, that knows of two.
func appTwoClusters(t *testing.T) (s *Service, first, second *appShare) {
	t.Helper()
	first = &appShare{c: appCluster{items: appShareItems("shop")}}
	second = &appShare{c: appCluster{items: appShareItems("a", "b", "c", "d")}}
	s, _ = first.service(t)
	s.pool().Add("other", second.bundle(t, "other", readyInformers(t)))
	s.Registered(2)
	t.Cleanup(func() { s.Registered(1) })
	return s, first, second
}

// appOther is a caller of the cluster "other".
func appOther(user string) context.Context {
	return cluster.WithID(auth.WithPayload(context.Background(),
		auth.TokenPayload{UserID: user, Email: user, Roles: map[string]string{"default": "Read", "other": "Read"}}), "other")
}

// T4: Rollouts are read in the cluster that serves them, whichever it is.
func TestAppSharedRolloutsOfOneCluster(t *testing.T) {
	const path = "/apis/argoproj.io/v1alpha1/rollouts"
	for _, served := range []cluster.ID{"default", "other"} {
		s, first, second := appTwoClusters(t)
		for _, a := range []*appShare{first, second} {
			a.answer = func(w http.ResponseWriter, r *http.Request) bool {
				if !strings.HasSuffix(r.URL.Path, "/rollouts") {
					return false
				}
				writeJSON(w, map[string]any{"apiVersion": "argoproj.io/v1alpha1", "kind": "RolloutList", "metadata": map[string]any{}, "items": []any{}})
				return true
			}
		}
		s.apiResourcesCache[served] = []metav1.APIResourceList{{GroupVersion: "v1"},
			{GroupVersion: "argoproj.io/v1alpha1", APIResources: []metav1.APIResource{{Name: "rollouts", Kind: "Rollout", Namespaced: true}}}}
		appShareRead(t, s, wideCaller("a@x"))
		appShareRead(t, s, appOther("a@x"))
		for id, a := range map[cluster.ID]*appShare{"default": first, "other": second} {
			if got := slices.Contains(a.lists(overviewCacheUser), path); got != (id == served) {
				t.Errorf("served by %s: %s asked for rollouts %v", served, id, got)
			}
		}
	}
}

// T4: a cluster slow to answer holds two of the four places of the reads, and the other one is still read.
func TestAppSharedSlowClusterHoldsHalfTheReads(t *testing.T) {
	s, _, second := appTwoClusters(t)
	open := make(chan struct{})
	release := sync.OnceFunc(func() { close(open) })
	defer release()
	arrived := make(chan string, 100)
	second.answer = func(_ http.ResponseWriter, r *http.Request) bool {
		if parts := strings.Split(r.URL.Path, "/"); strings.HasSuffix(r.URL.Path, "/deployments") {
			arrived <- parts[len(parts)-2]
		}
		<-open
		return false
	}
	other, _ := s.pool().Get("other")
	p := other.apps.place("")
	p.mu.Lock()
	p.paged = true
	p.mu.Unlock()
	done := make(chan error, 1)
	go func() {
		_, err := s.GetApplications(appOther("a@x"), []string{"a", "b", "c", "d"}, false)
		done <- err
	}()
	for range 2 {
		select {
		case <-arrived:
		case <-time.After(10 * time.Second):
			t.Fatal("two reads did not arrive")
		}
	}
	appWaiting(t, 2, []string{".(*Service).readAppPages", ".(*clusterShare).take"})
	if len(arrived) != 0 || appReadShare.all.InUse() != 2 {
		t.Errorf("%d more arrived, %d places held", len(arrived), appReadShare.all.InUse())
	}
	ctx, cancel := context.WithTimeout(wideCaller("b@x"), 10*time.Second)
	defer cancel()
	if _, err := s.GetApplications(ctx, nil, false); err != nil {
		t.Error("the other cluster:", err)
	}
	release()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

// The places of the views a cluster gets: all three where it is the only one, two while more are registered.
func TestAppSharedViewPlacesPerCluster(t *testing.T) {
	defer appViewShare.registered(1)
	for clusters, want := range map[int]map[cluster.ID]int{1: {"default": 3}, 2: {"default": 2, "other": 1}, 3: {"default": 2, "other": 1}} {
		appViewShare.registered(clusters)
		var gives []func()
		// "default" asks first: what it leaves is what "other" can get
		for _, id := range []cluster.ID{"default", "other"} {
			n := want[id]
			got := 0
			for {
				give, ok := appViewShare.tryTake(id)
				if !ok {
					break
				}
				gives, got = append(gives, give), got+1
			}
			if got != n {
				t.Errorf("%d clusters: %q took %d places of the views, want %d", clusters, id, got, n)
			}
		}
		for _, give := range gives {
			give()
		}
	}
}

// T4: a cut held for one cluster does not take the places of the views from another.
func TestAppSharedViewsOfOneClusterHeld(t *testing.T) {
	s, _, _ := appTwoClusters(t)
	// the cluster's half of the views' places: two of three
	var gives []func()
	for range (appViewShare.all.Cap() + 1) / 2 {
		give, err := appViewShare.take(context.Background(), "other")
		if err != nil {
			t.Fatal(err)
		}
		gives = append(gives, give)
	}
	release := sync.OnceFunc(func() {
		for _, give := range gives {
			give()
		}
	})
	defer release()
	done := make(chan error, 2)
	for range 2 {
		go func() {
			_, err := s.GetApplications(appOther("a@x"), nil, false)
			done <- err
		}()
	}
	appWaiting(t, 2, []string{".(*appView).takeView", ".(*clusterShare).take"})
	ctx, cancel := context.WithTimeout(wideCaller("b@x"), 10*time.Second)
	defer cancel()
	if _, err := s.GetApplications(ctx, nil, false); err != nil {
		t.Error("the other cluster:", err)
	}
	release()
	for range 2 {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
}

// T11: the reads for everyone do not wait for the places of the reads as a caller.
func TestAppSharedReadsBesideTheOwnPlaces(t *testing.T) {
	a := &appShare{c: appCluster{items: appShareItems("shop")}}
	s, _ := a.service(t)
	var gives []func()
	for range appOwnShare.all.Cap() {
		give, err := appOwnShare.all.Take(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		gives = append(gives, give)
	}
	defer func() {
		for _, give := range gives {
			give()
		}
	}()
	ctx, cancel := context.WithTimeout(wideCaller("a@x"), 10*time.Second)
	defer cancel()
	if _, err := s.GetApplications(ctx, nil, false); err != nil {
		t.Error(err)
	}
}

// T11: whoever leaves while standing in line for the views, or while cutting, leaves no place taken.
func TestAppSharedLeaversLeaveNoPlace(t *testing.T) {
	a := &appShare{c: appCluster{items: appShareItems("shop")}}
	s, _ := a.service(t)
	var gives []func()
	for range appViewShare.all.Cap() {
		give, err := appViewShare.all.Take(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		gives = append(gives, give)
	}
	release := sync.OnceFunc(func() {
		for _, give := range gives {
			give()
		}
	})
	defer release()
	ctx, leave := context.WithCancel(wideCaller("a@x"))
	defer leave()
	done := make(chan error, 1)
	go func() {
		_, err := s.GetApplications(ctx, nil, false)
		done <- err
	}()
	appWaiting(t, 1, []string{".(*appView).takeView", ".(*clusterShare).take"})
	leave()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Error("left with", err)
		}
	case <-time.After(10 * time.Second):
		t.Error("stayed in line")
	}
	release()

	ctx, leave = context.WithCancel(wideCaller("b@x"))
	defer leave()
	appCutSeen = func(delta int, _ *appView) {
		if delta > 0 {
			leave()
		}
	}
	defer func() { appCutSeen = nil }()
	defer appReadsEnd(t)
	_, _ = s.GetApplications(ctx, nil, false)
	if n := appViewShare.all.InUse(); n != 0 {
		t.Errorf("%d places left", n)
	}
}

// T11: a bundle past its age takes no room.
func TestAppSharedAgedBundleTakesNoRoom(t *testing.T) {
	room, fresh := appRoom, appFreshFor
	appRoom, appFreshFor = newKeptBudget(512, 64<<20), time.Millisecond
	defer func() { appRoom, appFreshFor = room, fresh }()
	defer appReadsEnd(t)
	a := &appShare{c: appCluster{items: appShareItems("shop")}}
	s, b := a.service(t)
	appShareRead(t, s, wideCaller("a@x"))
	appUntil(t, "the room is given back", func() bool { return appRoom.bytes.Load() == 0 && appRoom.places.InUse() == 0 })
	p := b.apps.place("")
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.kept != nil {
		t.Error("the bundle stayed")
	}
}
