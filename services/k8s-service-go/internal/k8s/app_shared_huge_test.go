package k8s

import (
	"context"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	k8sruntime "k8s.io/apimachinery/pkg/runtime"
)

// appAsk takes the large places of a cut of n in a goroutine and hands over the function that gives them back. At the
// end of the test the ask leaves, its goroutine is waited for and what it still holds is given back.
func appAsk(ctx context.Context, t *testing.T, n int) (got chan func(), failed chan error) {
	got, failed = make(chan func(), 1), make(chan error, 1)
	ctx, leave := context.WithCancel(ctx)
	done := make(chan struct{})
	var held func()
	go func() {
		defer close(done)
		give, err := takeLargeView(ctx, n)
		if err != nil {
			failed <- err
			return
		}
		held = sync.OnceFunc(give)
		got <- held
	}()
	t.Cleanup(func() {
		leave()
		select {
		case <-done:
		case <-time.After(10 * time.Second):
			t.Error("an ask for places does not end")
			return
		}
		if held != nil {
			appBack(t, held)
		}
	})
	return got, failed
}

// appBack gives places back within a time limit: giving back more than were taken waits for ever.
func appBack(t *testing.T, give func()) {
	t.Helper()
	done := make(chan struct{})
	go func() {
		defer close(done)
		give()
	}()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Error("giving places back does not end")
	}
}

func appGot(t *testing.T, got chan func()) func() {
	t.Helper()
	select {
	case give := <-got:
		return give
	case <-time.After(10 * time.Second):
		t.Fatal("no places")
		return nil
	}
}

// appInLine waits until n goroutines stand in the line of takeLargeView: waiting in Take's select, not on the way into
// it and not with the place already theirs.
func appInLine(t *testing.T, n int) {
	t.Helper()
	buf := make([]byte, 16<<20)
	appUntil(t, "in the line of the large places", func() bool {
		found := 0
		for _, stack := range strings.Split(string(buf[:runtime.Stack(buf, true)]), "\n\n") {
			head, _, _ := strings.Cut(stack, "\n")
			if strings.Contains(head, "[select") && strings.Contains(stack, ".takeLargeView(") && strings.Contains(stack, ".(*Slots).Take(") {
				found++
			}
		}
		return found >= n
	})
}

func appPlacesAre(t *testing.T, what string, large, huge int) {
	t.Helper()
	if appLargeView.InUse() != large || appHugeView.InUse() != huge {
		t.Errorf("%s: %d large places and %d huge held, want %d and %d", what, appLargeView.InUse(), appHugeView.InUse(), large, huge)
	}
}

// A cut of up to 2,000 takes no large place, one of up to 10,000 takes one, one past it both.
func TestAppSharedLargePlacesByTheSizeOfACut(t *testing.T) {
	for _, tc := range []struct{ n, large, huge int }{{2000, 0, 0}, {2001, 1, 0}, {10000, 1, 0}, {10001, 2, 1}, {31200, 2, 1}} {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		give, err := takeLargeView(ctx, tc.n)
		cancel()
		if err != nil {
			t.Fatalf("no places for a cut of %d: %v", tc.n, err)
		}
		appPlacesAre(t, "taken", tc.large, tc.huge)
		appBack(t, give)
		appPlacesAre(t, "given back", 0, 0)
	}
}

// Cuts past 10,000 and smaller large ones asking at once all get their turn, never more than two places' worth at once.
func TestAppSharedHugeAndLargeCutsDoNotHoldEachOther(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	var held, over atomic.Int64
	var wg sync.WaitGroup
	for i := range 200 {
		n, weight := 2001, int64(1)
		if i%5 < 2 {
			n, weight = 10001, 2
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			give, err := takeLargeView(ctx, n)
			if err != nil {
				t.Error(err)
				return
			}
			if held.Add(weight) > 2 {
				over.Add(1)
			}
			time.Sleep(100 * time.Microsecond)
			held.Add(-weight)
			give()
		}()
	}
	wg.Wait()
	if over.Load() != 0 {
		t.Errorf("%d times more than two places' worth", over.Load())
	}
	appPlacesAre(t, "after", 0, 0)
}

// A cut past 10,000 stands in line once for each of the two large places. Smaller large cuts in line when it asks go
// before it, also those that came between its two asks; those that come after its second ask do not pass it.
func TestAppSharedHugeCutIsNotPassedBy(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	first := appGot(t, appAskGot(ctx, t, 2001))
	second := appGot(t, appAskGot(ctx, t, 2001))
	huge := appAskGot(ctx, t, 10001)
	appInLine(t, 1)
	waited := appAskGot(ctx, t, 2001)
	appInLine(t, 2)
	first() // to the huge one, which then asks for its second place behind the cut already in line
	appInLine(t, 2)
	if len(huge) != 0 || len(waited) != 0 {
		t.Fatalf("after one place came back: huge %d, waiting %d", len(huge), len(waited))
	}
	second()
	before := appGot(t, waited)
	after := appAskGot(ctx, t, 2001) // came after the huge one's second ask
	appInLine(t, 2)
	before()
	give := appGot(t, huge)
	appInLine(t, 1)
	if len(after) != 0 {
		t.Fatal("a later cut passed the huge one")
	}
	give()
	appGot(t, after)()
	appPlacesAre(t, "after", 0, 0)
}

func appAskGot(ctx context.Context, t *testing.T, n int) chan func() {
	got, _ := appAsk(ctx, t, n)
	return got
}

// Whoever leaves the line gives back every place it had taken.
func TestAppSharedHugeCutLeavesNoPlace(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	leaves := func(t *testing.T, n, large, huge int) {
		t.Helper()
		mine, leave := context.WithCancel(ctx)
		defer leave()
		got, failed := appAsk(mine, t, n)
		appInLine(t, 1)
		leave()
		select {
		case err := <-failed:
			if !errors.Is(err, context.Canceled) {
				t.Error("left with", err)
			}
		case <-got:
			t.Fatal("got places while they were taken")
		case <-time.After(10 * time.Second):
			t.Fatal("the ask that left the line does not end")
		}
		appPlacesAre(t, "left", large, huge)
	}
	t.Run("holding one large place", func(t *testing.T) {
		one := appGot(t, appAskGot(ctx, t, 2001))
		leaves(t, 10001, 1, 0)
		other := appGot(t, appAskGot(ctx, t, 2001))
		one()
		other()
	})
	t.Run("holding none of the large places", func(t *testing.T) {
		one, two := appGot(t, appAskGot(ctx, t, 2001)), appGot(t, appAskGot(ctx, t, 2001))
		leaves(t, 10001, 2, 0)
		leaves(t, 2001, 2, 0)
		one()
		two()
	})
	t.Run("behind another huge one", func(t *testing.T) {
		give := appGot(t, appAskGot(ctx, t, 10001))
		leaves(t, 10001, 2, 1)
		leaves(t, 2001, 2, 1)
		give()
	})
	appPlacesAre(t, "after", 0, 0)
}

// With two clusters registered: a cut past the huge size is made with no other large one, of its cluster or another,
// and one that leaves the line or the cut leaves no place taken.
func TestAppSharedOneHugeCutAcrossClusters(t *testing.T) {
	large, huge := appLargeCut, appHugeCut
	appLargeCut, appHugeCut = 2, 10
	defer func() { appLargeCut, appHugeCut = large, huge }()
	defer appReadsEnd(t)
	s, _, _ := appTwoClusters(t)
	arrived := make(chan struct{}, 8)
	gate := make(chan struct{})
	appCutSeen = func(delta int, _ *appView) {
		if delta > 0 {
			arrived <- struct{}{}
			<-gate
		}
	}
	var wg sync.WaitGroup
	release := sync.OnceFunc(func() { close(gate) })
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
	first := ask(appOther("a@x"))
	select {
	case <-arrived:
	case <-time.After(10 * time.Second):
		t.Fatal("no cut arrived")
	}
	appPlacesAre(t, "a huge cut", 2, 1)
	ctx, leave := context.WithCancel(appOther("b@x"))
	defer leave()
	second := ask(ctx)
	appInLine(t, 1)
	smaller := ask(wideCaller("c@x"))
	appInLine(t, 2)
	if len(arrived) != 0 {
		t.Error("another large cut beside a huge one")
	}
	leave()
	if err := <-second; !errors.Is(err, context.Canceled) {
		t.Error("left with", err)
	}
	appPlacesAre(t, "after one left", 2, 1)
	release()
	for _, done := range []chan error{first, smaller} {
		if err := <-done; err != nil {
			t.Error(err)
		}
	}
	appPlacesAre(t, "after", 0, 0)
	if appViewShare.all.InUse() != 0 {
		t.Errorf("%d views left", appViewShare.all.InUse())
	}
}

// A screen of one application weighs each pod, a list each owner of pods, in the namespaces the caller sees.
func TestAppSharedPodsWeighACut(t *testing.T) {
	large, huge := appLargeCut, appHugeCut
	defer func() { appLargeCut, appHugeCut = large, huge }()
	defer appReadsEnd(t)
	a := &appShare{c: appCluster{items: appShareItems("shop", "pay")}}
	var pods []k8sruntime.Object
	for i := range 20 {
		pods = append(pods, appRunningPod("shop", fmt.Sprintf("p%d", i)))
	}
	// pods of pay that nothing owns but a label each: one owner per label
	for i := range 30 {
		p := appRunningPod("pay", fmt.Sprintf("q%d", i))
		p.Labels = map[string]string{"app.kubernetes.io/instance": fmt.Sprintf("i%d", i)}
		pods = append(pods, p)
	}
	s, b := a.service(t, pods...)
	var n, weight, held, hugeHeld int
	appCutSeen = func(delta int, v *appView) {
		if delta > 0 {
			n, weight, held, hugeHeld = v.cutObjects+v.cutWorkloads, v.weight(), appLargeView.InUse(), appHugeView.InUse()
		}
	}
	defer func() { appCutSeen = nil }()
	list := func(namespaces ...string) {
		t.Helper()
		if _, err := s.GetApplications(wideCaller("a@x"), namespaces, false); err != nil {
			t.Fatal(err)
		}
	}
	screen := func() {
		t.Helper()
		if _, err := s.GetApplicationObjects(wideCaller("a@x"), "shop/web", []string{"shop"}, false); err != nil {
			t.Fatal(err)
		}
	}
	list()
	owners := b.apps.place("").kept.owners
	all := owners["shop"] + owners["pay"]
	if owners["pay"] <= owners["shop"] || weight != n+2*all {
		t.Fatalf("a list of %d objects, owners %v, weighs %d", n, owners, weight)
	}
	list("shop")
	if weight != n+2*owners["shop"] {
		t.Errorf("a list of one namespace of %d objects, owners %v, weighs %d", n, owners, weight)
	}
	// the owners alone take a list into the large places, and past both
	appLargeCut, appHugeCut = n+2*owners["shop"], n+2*owners["shop"]+1
	list("shop")
	if held != 0 {
		t.Errorf("a narrow list: %d large places", held)
	}
	appLargeCut, appHugeCut = weight, 1<<30
	list()
	if held != 1 {
		t.Errorf("a list of many owners: %d large places", held)
	}
	appHugeCut = weight - 1
	list()
	if held != 2 || hugeHeld != 1 {
		t.Errorf("a list of very many owners: %d large places, %d huge", held, hugeHeld)
	}
	screen()
	if weight != n+2*20 {
		t.Errorf("a screen of %d objects and 20 pods weighs %d", n, weight)
	}
	appLargeCut, appHugeCut = weight-1, weight
	screen()
	if held != 1 || hugeHeld != 0 {
		t.Errorf("a screen at the huge size: %d large places, %d huge", held, hugeHeld)
	}
	appHugeCut = weight - 1
	screen()
	if held != 2 || hugeHeld != 1 {
		t.Errorf("a screen past the huge size: %d large places, %d huge", held, hugeHeld)
	}
}

// With two clusters, the two large cuts of one leave the other's small cut a place of the views.
func TestAppSharedLargeCutsOfOneClusterLeaveAViewPlace(t *testing.T) {
	large := appLargeCut
	appLargeCut = 20
	defer func() { appLargeCut = large }()
	defer appReadsEnd(t)
	s, _, _ := appTwoClusters(t)
	arrived := make(chan struct{}, 8)
	gate := make(chan struct{})
	appCutSeen = func(delta int, v *appView) {
		if delta > 0 && v.cb.id == "other" {
			arrived <- struct{}{}
			<-gate
		}
	}
	var wg sync.WaitGroup
	defer func() {
		close(gate)
		wg.Wait()
		appCutSeen = nil
	}()
	for _, user := range []string{"a@x", "b@x"} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := s.GetApplications(appOther(user), nil, false); err != nil {
				t.Error(err)
			}
		}()
	}
	for range 2 {
		select {
		case <-arrived:
		case <-time.After(10 * time.Second):
			t.Fatal("two large cuts did not arrive")
		}
	}
	ctx, cancel := context.WithTimeout(wideCaller("c@x"), 10*time.Second)
	defer cancel()
	if _, err := s.GetApplications(ctx, nil, false); err != nil {
		t.Error("the other cluster:", err)
	}
	appPlacesAre(t, "two large cuts of one cluster", 2, 0)
}

// 20 pods of one owner: an application's screen weighs a row of each, a list one group.
func TestAppSharedScreenWeighsPodsNotOwners(t *testing.T) {
	defer appReadsEnd(t)
	a := &appShare{c: appCluster{items: appShareItems("shop", "pay")}}
	var pods []k8sruntime.Object
	for i := range 20 {
		p := appRunningPod("shop", "web")
		p.Name = fmt.Sprintf("web-abc-%d", i)
		pods = append(pods, p)
	}
	s, _ := a.service(t, pods...)
	n, weight := 0, 0
	appCutSeen = func(delta int, v *appView) {
		if delta > 0 {
			n, weight = v.cutObjects+v.cutWorkloads, v.weight()
		}
	}
	defer func() { appCutSeen = nil }()
	if _, err := s.GetApplications(wideCaller("a@x"), nil, false); err != nil {
		t.Fatal(err)
	}
	if weight != n+2 {
		t.Errorf("list: n %d weighs %d", n, weight)
	}
	if _, err := s.GetApplicationObjects(wideCaller("a@x"), "shop/web", []string{"shop"}, false); err != nil {
		t.Fatal(err)
	}
	if weight != n+40 {
		t.Errorf("screen: n %d weighs %d", n, weight)
	}
}

// One who holds large places and leaves the line of the views gives them back.
func TestAppSharedLeaverOfTheViewsLineGivesLargePlaces(t *testing.T) {
	large, huge := appLargeCut, appHugeCut
	defer func() { appLargeCut, appHugeCut = large, huge }()
	defer appReadsEnd(t)
	a := &appShare{c: appCluster{items: appShareItems("shop", "pay")}}
	s, b := a.service(t)
	var gives []func()
	for range appViewShare.all.Cap() {
		give, err := appViewShare.take(context.Background(), b.id)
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
	for _, c := range []struct{ large, huge, held, hugeHeld int }{{1, 1 << 30, 1, 0}, {1, 2, 2, 1}} {
		appLargeCut, appHugeCut = c.large, c.huge
		ctx, leave := context.WithCancel(wideCaller("a@x"))
		done := make(chan error, 1)
		go func() { _, err := s.GetApplications(ctx, nil, false); done <- err }()
		appWaiting(t, 1, []string{".(*appView).takeView", ".(*clusterShare).take"})
		if appLargeView.InUse() != c.held || appHugeView.InUse() != c.hugeHeld {
			t.Errorf("in line: %d large, %d huge", appLargeView.InUse(), appHugeView.InUse())
		}
		leave()
		if err := <-done; !errors.Is(err, context.Canceled) {
			t.Error(err)
		}
		if appLargeView.InUse() != 0 || appHugeView.InUse() != 0 {
			t.Errorf("left: %d large, %d huge", appLargeView.InUse(), appHugeView.InUse())
		}
	}
}
