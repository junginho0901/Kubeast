package k8s

import (
	"context"
	"errors"
	"net/http"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
	"weak"
)

// appWaiting waits until n goroutines stand in every one of fns and in none of not: a test orders those who come in by
// it, without sleeping.
func appWaiting(t *testing.T, n int, fns []string, not ...string) {
	t.Helper()
	buf := make([]byte, 16<<20)
	appUntil(t, strings.Join(fns, " in "), func() bool {
		found := 0
	goroutines:
		for _, stack := range strings.Split(string(buf[:runtime.Stack(buf, true)]), "\n\n") {
			for _, fn := range fns {
				if !strings.Contains(stack, fn+"(") {
					continue goroutines
				}
			}
			for _, fn := range not {
				if strings.Contains(stack, fn+"(") {
					continue goroutines
				}
			}
			found++
		}
		return found >= n
	})
}

// appOwnRoom gives the test a room of its own, so that what earlier tests keep, leaving the shared one while it counts,
// does not change its count.
func appOwnRoom(t *testing.T) {
	t.Helper()
	room := appRoom
	appRoom = newKeptBudget(512, 64<<20)
	t.Cleanup(func() {
		appReadsEnd(t)
		appRoom = room
	})
}

// appReadsEnd waits for every goroutine that may outlive its request: they use the package's variables, which a test
// puts back only afterwards. Each one's end happens before Wait returns.
func appReadsEnd(t *testing.T) {
	t.Helper()
	done := make(chan struct{})
	go func() {
		appApart.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(time.Minute):
		t.Error("the reads left behind do not end")
	}
}

// appUntil yields until done says so.
func appUntil(t *testing.T, what string, done func() bool) {
	t.Helper()
	for deadline := time.Now().Add(10 * time.Second); !done(); runtime.Gosched() {
		if time.Now().After(deadline) {
			t.Fatalf("never: %s", what)
		}
	}
}

// appHold holds the first request that match says, until release; held is closed when it arrives.
func appHold(a *appShare, match func(*http.Request) bool) (held chan struct{}, release func()) {
	held, open := make(chan struct{}), make(chan struct{})
	var arrived, opened sync.Once
	a.answer = func(_ http.ResponseWriter, r *http.Request) bool {
		if match(r) {
			first := false
			arrived.Do(func() { first = true; close(held) })
			if first {
				<-open
			}
		}
		return false
	}
	return held, func() { opened.Do(func() { close(open) }) }
}

// A table of the application filter does not keep the bundles it was made of.
func TestAppSharedTableLetsTheBundlesGo(t *testing.T) {
	a := &appShare{c: appCluster{items: appShareItems("shop")}}
	s, b := a.service(t)
	ctx := wideCaller("a@x")
	// the filter's answer for Deployments needs no table: the table is asked for itself
	if _, _, err := s.appTableFor(ctx, "", false); err != nil {
		t.Fatal(err)
	}
	p := b.apps.place("")
	p.mu.Lock()
	if p.kept == nil {
		p.mu.Unlock()
		t.Fatal("no bundle was kept")
	}
	bundle := weak.Make(p.kept)
	p.drop()
	p.mu.Unlock()
	appUntil(t, "the bundle is let go", func() bool { runtime.GC(); return bundle.Value() == nil })
	runtime.KeepAlive(s)
}

// A change of roles heard and not yet acted on refuses nobody the screen.
func TestAppSharedUnappliedRoleChange(t *testing.T) {
	a := &appShare{c: appCluster{items: appShareItems("shop")}}
	s, b := a.service(t)
	g := &grantWatch{stop: make(chan struct{})}
	g.unapplied.Add(1)
	b.grantMu.Lock()
	b.grants = g
	b.grantMu.Unlock()
	if _, err := s.GetApplications(wideCaller("a@x"), nil, false); err != nil {
		t.Error(err)
	}
	if _, err := s.GetApplicationObjects(wideCaller("a@x"), "shop/web", nil, false); err != nil {
		t.Error(err)
	}
}

// A cluster of more than a page is read whole by one at a time, whichever cluster it is.
func TestAppSharedOneLargeReadAtATime(t *testing.T) {
	a := &appShare{c: appCluster{items: appShareItems("shop"), paged: map[string]bool{"jobs": true}}}
	s, _ := a.service(t)
	give, err := appLargeRead.Take(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	release := sync.OnceFunc(give)
	defer release()
	done := make(chan error, 1)
	go func() {
		_, err := s.GetApplications(wideCaller("a@x"), nil, false)
		done <- err
	}()
	appWaiting(t, 1, []string{".(*Service).readAppBundle", ".(*Slots).Take"}, ".(*Service).readAppPages")
	// the first pages only: one request of each kind
	if n := len(a.lists(overviewCacheUser)); n != 8 || len(done) != 0 {
		t.Errorf("while another is read: %d lists, answered %d", n, len(done))
	}
	release()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if appLargeRead.InUse() != 0 {
		t.Error("the turn was not given back")
	}
}

// A large cut waits while the places of the large ones are taken; a small one does not. Two places since the
// Applications screen of 500 people at once took more than a minute with one.
func TestAppSharedLargeCutWaitsForAPlace(t *testing.T) {
	large := appLargeCut
	appLargeCut = 10
	defer func() { appLargeCut = large }()
	defer appReadsEnd(t)
	a := &appShare{c: appCluster{items: appShareItems("shop", "pay")}}
	s, _ := a.service(t)
	var gives []func()
	for range appLargeView.Cap() {
		give, err := appLargeView.Take(context.Background())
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
	done := make(chan error, 1)
	go func() {
		_, err := s.GetApplications(wideCaller("a@x"), nil, false)
		done <- err
	}()
	appWaiting(t, 1, []string{".(*appView).takeView", ".(*Slots).Take"})
	ctx, cancel := context.WithTimeout(grantCaller("b@x", "shop"), 10*time.Second)
	defer cancel()
	if _, err := s.GetApplications(ctx, nil, false); err != nil {
		t.Error("a small cut waited:", err)
	}
	if len(done) != 0 {
		t.Error("a large cut did not wait")
	}
	release()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if appLargeView.InUse() != 0 || appViewShare.all.InUse() != 0 {
		t.Error("places were not given back")
	}
}

// Two large cuts are made at once and a third waits, with one cluster registered and with two, where one cluster has
// half of the views' places; whoever leaves, standing in line or cutting, gives the place back.
func TestAppSharedTwoLargeCutsAtATime(t *testing.T) {
	large := appLargeCut
	appLargeCut = 10
	defer func() { appLargeCut = large }()
	for name, clusters := range map[string]int{"one cluster": 1, "two clusters": 2} {
		t.Run(name, func(t *testing.T) {
			defer appReadsEnd(t)
			var s *Service
			caller := wideCaller
			if clusters == 1 {
				a := &appShare{c: appCluster{items: appShareItems("shop", "pay", "web")}}
				s, _ = a.service(t)
			} else {
				s, _, _ = appTwoClusters(t)
				caller = appOther
			}
			// each cut made is held until its own gate is closed
			arrived := make(chan chan struct{}, 8)
			free := make(chan struct{})
			appCutSeen = func(delta int, _ *appView) {
				if delta > 0 {
					gate := make(chan struct{})
					arrived <- gate
					select {
					case <-gate:
					case <-free:
					}
				}
			}
			var wg sync.WaitGroup
			release := sync.OnceFunc(func() { close(free) })
			defer func() {
				release()
				wg.Wait()
				appCutSeen = nil
			}()
			ask := func(ctx context.Context) chan error {
				done := make(chan error, 1)
				wg.Add(1)
				go func() {
					defer wg.Done()
					_, err := s.GetApplications(ctx, nil, false)
					done <- err
				}()
				return done
			}
			next := func() chan struct{} {
				t.Helper()
				select {
				case gate := <-arrived:
					return gate
				case <-time.After(10 * time.Second):
					t.Fatal("no cut arrived")
					return nil
				}
			}
			inLine := func() {
				t.Helper()
				appWaiting(t, 1, []string{".(*appView).takeView", ".(*Slots).Take"}, ".(*clusterShare).take")
				if len(arrived) != 0 || appLargeView.InUse() != 2 || appViewShare.all.InUse() != 2 {
					t.Errorf("%d more cuts, %d large places and %d views held", len(arrived), appLargeView.InUse(), appViewShare.all.InUse())
				}
			}
			ctx1, leave1 := context.WithCancel(caller("a@x"))
			defer leave1()
			first := ask(ctx1)
			gate := next()
			second := ask(caller("b@x"))
			next()
			ctx3, leave3 := context.WithCancel(caller("c@x"))
			defer leave3()
			third := ask(ctx3)
			inLine()
			leave3()
			if err := <-third; !errors.Is(err, context.Canceled) {
				t.Error("left the line with", err)
			}
			fourth := ask(caller("d@x"))
			inLine()
			// the first leaves while cutting: its place goes to the fourth, the second still cutting
			leave1()
			close(gate)
			next()
			<-first
			release()
			for _, done := range []chan error{second, fourth} {
				if err := <-done; err != nil {
					t.Error(err)
				}
			}
			if appLargeView.InUse() != 0 || appViewShare.all.InUse() != 0 {
				t.Errorf("%d large places and %d views left", appLargeView.InUse(), appViewShare.all.InUse())
			}
		})
	}
}

// What a read under way holds is counted in the room of the kept bundles.
func TestAppSharedRoomCountsTheReadUnderWay(t *testing.T) {
	room := appRoom
	appRoom = newKeptBudget(512, 64<<20)
	defer func() { appRoom = room }()
	defer appReadsEnd(t)
	a := &appShare{c: appCluster{items: appShareItems("shop"), paged: map[string]bool{"jobs": true}}}
	held, release := appHold(a, func(r *http.Request) bool { return r.URL.Query().Get("continue") != "" })
	defer release()
	s, b := a.service(t)
	done := make(chan error, 1)
	go func() {
		_, err := s.GetApplications(wideCaller("a@x"), nil, false)
		done <- err
	}()
	<-held
	if got := appRoom.bytes.Load(); got < 4*appObjectBytes {
		t.Errorf("%d bytes counted while read", got)
	}
	release()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	p := b.apps.place("")
	p.mu.Lock()
	p.drop()
	p.mu.Unlock()
	if got := appRoom.bytes.Load(); got != 0 {
		t.Errorf("%d bytes left", got)
	}
}
