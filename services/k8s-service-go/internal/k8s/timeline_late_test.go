package k8s

import (
	"context"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// keptClock is the time and the timers of the kept reads, moved by the test.
type keptClock struct {
	mu     sync.Mutex
	now    time.Time
	timers map[*clockTimer]bool
}

type clockTimer struct {
	at time.Time
	d  time.Duration
	f  func()
}

func newKeptClock() *keptClock {
	c := &keptClock{now: time.Now(), timers: map[*clockTimer]bool{}}
	keptNow = c.read
	keptAfter = c.after
	return c
}

func (c *keptClock) read() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *keptClock) after(d time.Duration, f func()) func() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	t := &clockTimer{at: c.now.Add(d), d: d, f: f}
	c.timers[t] = true
	return func() bool {
		c.mu.Lock()
		defer c.mu.Unlock()
		was := c.timers[t]
		delete(c.timers, t)
		return was
	}
}

// advance moves the time on and runs what came due, the earliest first.
func (c *keptClock) advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	var due []*clockTimer
	for t := range c.timers {
		if !t.at.After(c.now) {
			due = append(due, t)
			delete(c.timers, t)
		}
	}
	c.mu.Unlock()
	slices.SortFunc(due, func(a, b *clockTimer) int { return a.at.Compare(b.at) })
	for _, t := range due {
		t.f()
	}
}

// waiting is how many late readers wait for a read made again.
func (c *keptClock) waiting() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	n := 0
	for t := range c.timers {
		if t.d <= keptLateWait {
			n++
		}
	}
	return n
}

// pageGate holds kubeast:cache's pages after a first while it is closed.
type pageGate struct {
	mu        sync.Mutex
	held      chan struct{}
	arrived   atomic.Int32
	left      atomic.Int32 // held pages whose caller gave up
	now, most atomic.Int32
}

func (g *pageGate) page(r *http.Request) {
	n := g.now.Add(1)
	defer g.now.Add(-1)
	for m := g.most.Load(); n > m && !g.most.CompareAndSwap(m, n); m = g.most.Load() {
	}
	g.mu.Lock()
	held := g.held
	g.mu.Unlock()
	if held == nil {
		return
	}
	g.arrived.Add(1)
	select {
	case <-held:
	case <-r.Context().Done():
		g.left.Add(1)
	}
}

func (g *pageGate) hold() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.held = make(chan struct{})
}

func (g *pageGate) free() {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.held != nil {
		close(g.held)
		g.held = nil
	}
}

type lateSetup struct {
	s, own *Service
	api    *windowCluster
	clock  *keptClock
	gate   *pageGate
	room   *keptBudget
}

// lateReads is a cluster whose kept reads the test's clock ages and whose later pages its gate holds.
func lateReads(t *testing.T, events []corev1.Event, may func(user, namespace string) bool) *lateSetup {
	t.Helper()
	l := &lateSetup{room: keptSettings(t, 32, 1<<30, 30*time.Second), gate: &pageGate{}}
	keptLateAge = 2 * time.Minute
	l.clock = newKeptClock()
	if may == nil {
		may = func(string, string) bool { return true }
	}
	l.api = &windowCluster{may: may, events: events, onNextPage: l.gate.page}
	l.s, l.own = l.api.start(t)
	// before the server closes and the clock goes back: no held page and no read made again is left
	t.Cleanup(func() {
		l.gate.free()
		settle(t, l.s)
	})
	return l
}

func bulkEvents() []corev1.Event { return windowEvents(time.Now().Truncate(time.Second)) }

func settle(t *testing.T, s *Service) {
	t.Helper()
	b := s.defaultBundle.Load()
	if b == nil {
		return
	}
	if !eventually(t, 10*time.Second, func() bool {
		return b.keptEvents.idle() && b.keptDeployments.idle() && b.keptReplicaSets.idle() && b.keptRevisions.idle()
	}) {
		t.Error("a read is still under way")
	}
}

// idle is true with no read under way and no goroutine reading again.
func (k *keptWindows[T]) idle() bool {
	k.mu.Lock()
	defer k.mu.Unlock()
	return k.reads.Keys() == 0 && len(k.again) == 0
}

func lateCaller(user string) context.Context { return WithLateReads(wideCaller(user)) }

type timelineAnswer struct {
	res *TimelineResult
	err error
}

func ask(s *Service, ctx context.Context, namespace string) <-chan timelineAnswer {
	ch := make(chan timelineAnswer, 1)
	go func() {
		res, err := s.GetNamespaceTimeline(ctx, namespace, 24, 500, "")
		ch <- timelineAnswer{res, err}
	}()
	return ch
}

// answered is what comes within a few seconds of real time: the clock the reads go by is the test's.
func answered(t *testing.T, ch <-chan timelineAnswer) *TimelineResult {
	t.Helper()
	select {
	case a := <-ch:
		if a.err != nil {
			t.Fatal(a.err)
		}
		return a.res
	case <-time.After(5 * time.Second):
		t.Fatal("no answer")
		return nil
	}
}

func unanswered(t *testing.T, ch <-chan timelineAnswer, why string) {
	t.Helper()
	select {
	case a := <-ch:
		if a.err != nil {
			t.Fatalf("%s: %v", why, a.err)
		}
		t.Fatalf("%s: answered with read_at %v, newer_not_ready %v", why, a.res.Summary["read_at"], a.res.Summary["newer_not_ready"])
	case <-time.After(200 * time.Millisecond):
	}
}

func readAtOf(at time.Time) string { return at.UTC().Format(time.RFC3339) }

func saidRead(t *testing.T, res *TimelineResult, at time.Time, older bool) {
	t.Helper()
	if res.Summary["read_at"] != readAtOf(at) {
		t.Errorf("read_at %v, want %s", res.Summary["read_at"], readAtOf(at))
	}
	want := any(nil)
	if older {
		want = true
	}
	if res.Summary["newer_not_ready"] != want {
		t.Errorf("newer_not_ready %v, want %v", res.Summary["newer_not_ready"], want)
	}
}

// aged keeps namespace's timeline and lets its time pass, with the reads after it held at their second page.
func (l *lateSetup) aged(t *testing.T, namespace string) (firstAt time.Time) {
	t.Helper()
	firstAt = l.clock.read()
	timelineOf(t, l.s, wideCaller("first@example.com"), namespace)
	l.clock.advance(31 * time.Second)
	l.gate.hold()
	return firstAt
}

// waitFor is true once n late readers wait.
func (l *lateSetup) waitFor(t *testing.T, n int) {
	t.Helper()
	if !eventually(t, 5*time.Second, func() bool { return l.clock.waiting() == n }) {
		t.Fatalf("%d wait, want %d", l.clock.waiting(), n)
	}
}

// K1
func TestALateReaderIsGivenTheReadBeforeWhileTheNextTakesLong(t *testing.T) {
	l := lateReads(t, bulkEvents(), nil)
	first := l.aged(t, "bulk")
	one := ask(l.s, lateCaller("a@example.com"), "bulk")
	l.waitFor(t, 1)
	unanswered(t, one, "before its wait ended")
	l.clock.advance(1900 * time.Millisecond)
	unanswered(t, one, "at 1.9 s")
	l.clock.advance(100 * time.Millisecond)
	res := answered(t, one)
	saidRead(t, res, first, true)
	if want := first.Add(2 * time.Minute); !res.FreshUntil.Equal(want) {
		t.Errorf("fresh until %v, want %v", res.FreshUntil, want)
	}
	// those who come later wait no more
	saidRead(t, answered(t, ask(l.s, lateCaller("b@example.com"), "bulk")), first, true)
}

// K2
func TestALateReaderGetsTheNewReadThatEndsInTime(t *testing.T) {
	l := lateReads(t, bulkEvents(), nil)
	l.aged(t, "bulk")
	l.gate.free()
	again := l.clock.read()
	saidRead(t, answered(t, ask(l.s, lateCaller("a@example.com"), "bulk")), again, false)
}

// A read that ends just before the wait does is the answer.
func TestALateReaderGetsTheNewReadThatEndsBeforeTwoSeconds(t *testing.T) {
	l := lateReads(t, bulkEvents(), nil)
	l.aged(t, "bulk")
	again := l.clock.read()
	one := ask(l.s, lateCaller("a@example.com"), "bulk")
	l.waitFor(t, 1)
	l.clock.advance(1900 * time.Millisecond)
	l.gate.free()
	saidRead(t, answered(t, one), again, false)
}

// The log line of a long read made again has its own time, not the late reader's wait.
func TestOnlyAReadMadeAgainPastFifteenSecondsIsLoggedAsLong(t *testing.T) {
	for took, want := range map[time.Duration]bool{3 * time.Second: false, 16 * time.Second: true} {
		t.Run(took.String(), func(t *testing.T) {
			var log lockedLog
			was := slog.Default()
			slog.SetDefault(slog.New(slog.NewTextHandler(&log, nil)))
			t.Cleanup(func() { slog.SetDefault(was) })
			l := lateReads(t, bulkEvents(), nil)
			l.aged(t, "bulk")
			one := ask(l.s, lateCaller("a@example.com"), "bulk")
			l.waitFor(t, 1)
			l.clock.advance(took)
			answered(t, one)
			l.gate.free()
			keptAgains.Wait()
			if got := strings.Contains(log.String(), "timeline read again took long"); got != want {
				t.Errorf("logged %v, want %v: %s", got, want, log.String())
			}
		})
	}
}

type lockedLog struct {
	mu sync.Mutex
	b  strings.Builder
}

func (l *lockedLog) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedLog) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

// K3
func TestAReadMadeAgainGoesOnAfterTheRequestThatStartedIt(t *testing.T) {
	l := lateReads(t, bulkEvents(), nil)
	first := l.aged(t, "bulk")
	again := l.clock.read()
	ctx, leave := context.WithCancel(lateCaller("a@example.com"))
	defer leave()
	one := ask(l.s, ctx, "bulk")
	l.waitFor(t, 1)
	l.clock.advance(2 * time.Second)
	saidRead(t, answered(t, one), first, true)
	leave()
	if eventually(t, 300*time.Millisecond, func() bool { return l.gate.left.Load() > 0 }) {
		t.Fatal("the read ended with the request that started it")
	}
	l.gate.free()
	settle(t, l.s)
	saidRead(t, timelineOf(t, l.s, wideCaller("b@example.com"), "bulk"), again, false)
	if n := cacheReadsOfEvents(l.api); n != 2 {
		t.Errorf("%d reads, want 2", n)
	}
}

// K4
func TestACrowdOfLateAndOtherReadersTakesOneReadAgain(t *testing.T) {
	l := lateReads(t, bulkEvents(), nil)
	first := l.aged(t, "bulk")
	again := l.clock.read()
	var late, others []<-chan timelineAnswer
	for i := range 50 {
		late = append(late, ask(l.s, lateCaller(fmt.Sprintf("l%d@example.com", i)), "bulk"))
	}
	l.waitFor(t, 50)
	for i := range 5 {
		others = append(others, ask(l.s, wideCaller(fmt.Sprintf("o%d@example.com", i)), "bulk"))
	}
	b, key := l.s.defaultBundle.Load(), eventWindowKey("bulk", metav1.ListOptions{}, 500, "")
	if !eventually(t, 5*time.Second, func() bool { return b.keptEvents.reads.Waiting(key) == 5 }) {
		t.Fatalf("%d wait for the next read, want 5", b.keptEvents.reads.Waiting(key))
	}
	l.clock.advance(2 * time.Second)
	for _, ch := range late {
		saidRead(t, answered(t, ch), first, true)
	}
	l.gate.free()
	for _, ch := range others {
		saidRead(t, answered(t, ch), again, false)
	}
	settle(t, l.s)
	pages, reads := l.api.count(overviewCacheUser)
	if reads != 2 || pages != 6 || l.gate.most.Load() != 1 {
		t.Errorf("%d reads of %d pages, %d at once, want 2, 6 and 1", reads, pages, l.gate.most.Load())
	}
}

// K5
func TestAReadTwoMinutesOldIsGivenToNoOne(t *testing.T) {
	for name, c := range map[string]struct{ askAfter, then time.Duration }{
		"asked at two minutes":           {89 * time.Second, 0},
		"two minutes pass while waiting": {88 * time.Second, 2 * time.Second},
	} {
		t.Run(name, func(t *testing.T) {
			l := lateReads(t, bulkEvents(), nil)
			l.aged(t, "bulk")
			l.clock.advance(c.askAfter)
			again := l.clock.read()
			one := ask(l.s, lateCaller("a@example.com"), "bulk")
			if c.then > 0 {
				l.waitFor(t, 1)
				l.clock.advance(c.then)
			}
			unanswered(t, one, "a read two minutes old")
			l.gate.free()
			saidRead(t, answered(t, one), again, false)
		})
	}
}

// K6
func TestAFailedReadAgainIsNotRepeatedForThirtySeconds(t *testing.T) {
	l := lateReads(t, bulkEvents(), nil)
	first := l.clock.read()
	timelineOf(t, l.s, wideCaller("first@example.com"), "bulk")
	l.api.cacheFails.Store(http.StatusServiceUnavailable)
	l.clock.advance(31 * time.Second)
	for i := range 50 {
		saidRead(t, answered(t, ask(l.s, lateCaller(fmt.Sprintf("u%d@example.com", i)), "bulk")), first, true)
	}
	settle(t, l.s)
	if n := cacheReadsOfEvents(l.api); n != 2 {
		t.Errorf("%d reads, want 2: the first and one that failed", n)
	}
	l.clock.advance(30 * time.Second)
	saidRead(t, answered(t, ask(l.s, lateCaller("a@example.com"), "bulk")), first, true)
	settle(t, l.s)
	if n := cacheReadsOfEvents(l.api); n != 3 {
		t.Errorf("%d reads after 30 s, want 3", n)
	}
	l.clock.advance(time.Minute)
	select {
	case a := <-ask(l.s, lateCaller("a@example.com"), "bulk"):
		if a.err == nil {
			t.Errorf("past two minutes: read_at %v, want the error", a.res.Summary["read_at"])
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no answer")
	}
}

// K7
func TestARefusalOfTheReadAgainForgetsWhatWasKept(t *testing.T) {
	l := lateReads(t, bulkEvents(), nil)
	timelineOf(t, l.s, wideCaller("first@example.com"), "bulk")
	l.api.cacheFails.Store(http.StatusForbidden)
	l.clock.advance(31 * time.Second)
	res := answered(t, ask(l.s, lateCaller("a@example.com"), "bulk"))
	want, err := l.own.GetNamespaceTimeline(wideCaller("a@example.com"), "bulk", 24, 500, "")
	if got := timelineSaid(t, res, nil); got != timelineSaid(t, want, err) {
		t.Errorf("not the caller's own list: %.300s", got)
	}
	if res.Summary["read_at"] != nil || res.Summary["newer_not_ready"] != nil || l.api.pagesByCallers() == 0 {
		t.Errorf("read_at %v, newer_not_ready %v, %d pages as callers", res.Summary["read_at"], res.Summary["newer_not_ready"], l.api.pagesByCallers())
	}
	if n := l.room.places.InUse(); n != 0 {
		t.Errorf("%d places taken after the refusal", n)
	}
}

// A 401 of kubeast:cache on the read made again is the caller's answer, and what was kept is forgotten.
func TestAnUnauthorizedReadAgainIsReturnedAndEndsWhatWasKept(t *testing.T) {
	l := lateReads(t, bulkEvents(), nil)
	timelineOf(t, l.s, wideCaller("first@example.com"), "bulk")
	l.api.cacheFails.Store(http.StatusUnauthorized)
	l.clock.advance(31 * time.Second)
	a := <-ask(l.s, lateCaller("a@example.com"), "bulk")
	if !apierrors.IsUnauthorized(a.err) || l.room.places.InUse() != 0 {
		t.Errorf("err %v, %d places", a.err, l.room.places.InUse())
	}
}

// A read made again ends at three minutes with no one waiting for it, and goes on for one who waits.
func TestAReadMadeAgainEndsAtThreeMinutesWithNoOneWaiting(t *testing.T) {
	for name, waits := range map[string]bool{"no one waits": false, "one waits": true} {
		t.Run(name, func(t *testing.T) {
			l := lateReads(t, bulkEvents(), nil)
			first := l.aged(t, "bulk")
			again := l.clock.read()
			one := ask(l.s, lateCaller("a@example.com"), "bulk")
			l.waitFor(t, 1)
			if !eventually(t, 5*time.Second, func() bool { return l.gate.arrived.Load() == 1 }) {
				t.Fatal("no second page asked")
			}
			l.clock.advance(2 * time.Second)
			saidRead(t, answered(t, one), first, true)
			var other <-chan timelineAnswer
			if waits {
				other = ask(l.s, wideCaller("b@example.com"), "bulk")
				unanswered(t, other, "one who takes no late read")
			}
			l.clock.advance(177 * time.Second)
			if n := l.gate.left.Load(); n != 0 {
				t.Fatalf("cut before three minutes: %d", n)
			}
			l.clock.advance(2 * time.Second)
			if cut := eventually(t, 2*time.Second, func() bool { return l.gate.left.Load() == 1 }); cut == waits {
				t.Fatalf("cut %v with one waiting %v", cut, waits)
			}
			l.gate.free()
			if waits {
				saidRead(t, answered(t, other), again, false)
			}
			settle(t, l.s)
			if n := bigReadShare.all.InUse(); n != 0 {
				t.Errorf("%d big read places left", n)
			}
		})
	}
}

// K8
func TestANewReadOfOnePageEndsTheKeptOne(t *testing.T) {
	for name, late := range map[string]bool{"read again": true, "read by one who is not late": false} {
		t.Run(name, func(t *testing.T) {
			l := lateReads(t, bulkEvents(), nil)
			timelineOf(t, l.s, wideCaller("first@example.com"), "bulk")
			l.clock.advance(31 * time.Second)
			l.api.events = l.api.events[:100]
			ctx := wideCaller("a@example.com")
			if late {
				ctx = lateCaller("a@example.com")
			}
			for _, ctx := range []context.Context{ctx, lateCaller("b@example.com")} {
				res := answered(t, ask(l.s, ctx, "bulk"))
				if len(res.Events) != 100 || res.Summary["read_at"] != nil || res.Summary["newer_not_ready"] != nil {
					t.Errorf("%d events, read_at %v, newer_not_ready %v", len(res.Events), res.Summary["read_at"], res.Summary["newer_not_ready"])
				}
			}
			settle(t, l.s)
			if n := l.room.places.InUse(); n != 0 {
				t.Errorf("%d places taken by a read no longer kept", n)
			}
		})
	}
}

// K9
func TestWhileAReadIsMadeAgainTheKeptOneGoesOnlyToWhoMayListIt(t *testing.T) {
	var gone atomic.Bool
	l := lateReads(t, bulkEvents(), func(user, namespace string) bool {
		if user == "wide@example.com" {
			return true
		}
		if user == "gone@example.com" {
			return !gone.Load()
		}
		return namespace == "bulk"
	})
	wide := lateCaller("wide@example.com")
	timelineOf(t, l.s, wide, "")
	timelineOf(t, l.s, wide, "bulk")
	gonesKey := wideCaller("gone@example.com")
	timelineOf(t, l.s, gonesKey, "bulk")
	l.clock.advance(31 * time.Second)
	l.gate.hold()
	again := []<-chan timelineAnswer{ask(l.s, wide, ""), ask(l.s, wide, "bulk")}
	l.waitFor(t, 2)

	for _, ns := range []string{"", "shop"} {
		if res, err := l.s.GetNamespaceTimeline(lateCaller("one@example.com"), ns, 24, 500, ""); err == nil || !strings.Contains(err.Error(), "forbidden") {
			t.Errorf("%q: %s to one who may not list the events there", ns, timelineSaid(t, res, err))
		}
	}
	gone.Store(true)
	what, _ := listCheck("", "events", "bulk")
	l.s.accessAnswers.set(l.s.clusterCacheKey(gonesKey, what), false, time.Now().Add(time.Minute), answerWho{})
	if res, err := l.s.GetNamespaceTimeline(WithLateReads(gonesKey), "bulk", 24, 500, ""); err == nil {
		t.Errorf("%d events after the right was taken back", len(res.Events))
	}
	l.clock.advance(2 * time.Second)
	for _, ch := range again {
		answered(t, ch)
	}
	// a grant of bulk gets what its own read gives
	grant := grantCaller("grant@example.com", "bulk")
	got := timelineSaid(t, answered(t, ask(l.s, WithLateReads(grant), "")), nil)
	l.gate.free()
	res, err := l.own.GetNamespaceTimeline(grant, "", 24, 500, "")
	want := timelineSaid(t, res, err)
	got = strings.Replace(got, `"newer_not_ready":true,`, "", 1)
	if got != want {
		t.Errorf("the grant's timeline:\n got %.300s\nwant %.300s", got, want)
	}
}

// K9, the rollouts
func TestALateReaderWhoMayNotListARolloutKindGetsNoneKept(t *testing.T) {
	keptSettings(t, 32, 1<<30, 30*time.Second)
	keptLateAge = 2 * time.Minute
	clock := newKeptClock()
	api := manyRollouts(time.Now().Truncate(time.Second))
	api.may = func(user, resource, _ string) bool { return user != "one@example.com" || resource == "events" }
	s, _ := api.start(t)
	t.Cleanup(func() { settle(t, s) })
	timelineOf(t, s, wideCaller("wide@example.com"), "")
	clock.advance(31 * time.Second)
	res := answered(t, ask(s, lateCaller("one@example.com"), ""))
	if res.Summary["rollouts_error"] == nil || len(res.RolloutHistory) != 0 || res.Summary["read_at"] != nil {
		t.Errorf("%d rollouts, error %v, read_at %v", len(res.RolloutHistory), res.Summary["rollouts_error"], res.Summary["read_at"])
	}
}

// K10
func TestOnlyALateReadersTimelineIsGivenAnOldRead(t *testing.T) {
	l := lateReads(t, bulkEvents(), nil)
	ctx := lateCaller("a@example.com")
	timelineOf(t, l.s, ctx, "bulk")
	// within its time too, /events and one object's timeline read
	if _, _, err := l.s.newestEventsSince(ctx, "bulk", metav1.ListOptions{}, time.Time{}, 500, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := l.s.GetResourceTimeline(ctx, "bulk", "Pod", "pod-1", 24, 500, ""); err != nil {
		t.Fatal(err)
	}
	if n := cacheReadsOfEvents(l.api); n != 3 {
		t.Errorf("%d reads, want 3", n)
	}
	l.clock.advance(31 * time.Second)
	l.gate.hold()
	again := l.clock.read()
	events := make(chan error, 1)
	go func() {
		_, _, err := l.s.newestEventsSince(ctx, "bulk", metav1.ListOptions{}, time.Time{}, 500, "")
		events <- err
	}()
	plain := ask(l.s, wideCaller("b@example.com"), "bulk")
	unanswered(t, plain, "a timeline that takes no late read")
	select {
	case <-events:
		t.Error("/events was answered while its read was held")
	default:
	}
	l.gate.free()
	saidRead(t, answered(t, plain), again, false)
	if err := <-events; err != nil {
		t.Fatal(err)
	}
	res, err := l.s.GetResourceTimeline(ctx, "bulk", "Pod", "pod-1", 24, 500, "")
	if err != nil || res.Summary["newer_not_ready"] != nil || res.Summary["read_at"] != nil {
		t.Errorf("one object's timeline: %v, %v", err, res.Summary)
	}
}

// K13
func TestAnAnswerOfAnOldAndANewReadSaysTheEarliestTimeAndThatOneIsOld(t *testing.T) {
	keptSettings(t, 32, 1<<30, 30*time.Second)
	keptLateAge = 2 * time.Minute
	clock := newKeptClock()
	var old, recent keptWindows[int]
	block := make(chan struct{})
	one := func(ctx context.Context) (int, error) { markPaged(ctx); return 1, nil }
	size := func(int) int64 { return 1 }
	first := clock.read()
	ctx, _ := withReadAge(context.Background())
	if _, err := old.do(ctx, "k", size, one); err != nil {
		t.Fatal(err)
	}
	clock.advance(31 * time.Second)
	second := clock.read()
	ctx, age := withReadAge(WithLateReads(context.Background()))
	done := make(chan error, 1)
	go func() {
		_, err := old.do(ctx, "k", size, func(ctx context.Context) (int, error) { <-block; return one(ctx) })
		done <- err
	}()
	if !eventually(t, 5*time.Second, func() bool { return clock.waiting() == 1 }) {
		t.Fatal("no one waits")
	}
	clock.advance(2 * time.Second)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if _, err := recent.do(ctx, "k", size, one); err != nil {
		t.Fatal(err)
	}
	readAt, until, _ := age.when()
	if !readAt.Equal(first) || !age.usedOlder() || !until.Equal(second.Add(2*time.Second).Add(30*time.Second)) {
		t.Errorf("read at %v (want %v), older %v, until %v", readAt, first, age.usedOlder(), until)
	}
	close(block)
	if !eventually(t, 5*time.Second, old.idle) {
		t.Error("the read again is still under way")
	}
}

// K14
func TestAReadAgainThatPanicsLeavesTheProcessAndTheOldAnswer(t *testing.T) {
	keptSettings(t, 32, 1<<30, 30*time.Second)
	keptLateAge = 2 * time.Minute
	clock := newKeptClock()
	var k keptWindows[int]
	size := func(int) int64 { return 1 }
	ctx, _ := withReadAge(context.Background())
	if _, err := k.do(ctx, "k", size, func(ctx context.Context) (int, error) { markPaged(ctx); return 7, nil }); err != nil {
		t.Fatal(err)
	}
	clock.advance(31 * time.Second)
	ctx, age := withReadAge(WithLateReads(context.Background()))
	v, err := k.do(ctx, "k", size, func(context.Context) (int, error) { panic("no list") })
	if err != nil || v != 7 || !age.usedOlder() {
		t.Errorf("%d, older %v, %v", v, age.usedOlder(), err)
	}
	if !eventually(t, 5*time.Second, k.idle) {
		t.Errorf("%d keys with a read under way", k.reads.Keys())
	}
}

// K15
func TestALimitedGrantWaitsTwoSecondsInAll(t *testing.T) {
	var events []corev1.Event
	at := time.Now().Truncate(time.Second).Add(-time.Hour)
	for _, ns := range []string{"a", "b", "c"} {
		for i := range 600 {
			events = append(events, corev1.Event{ObjectMeta: metav1.ObjectMeta{Name: fmt.Sprintf("%s-%d", ns, i), Namespace: ns}, LastTimestamp: metav1.NewTime(at)})
		}
	}
	l := lateReads(t, events, nil)
	grant := WithLateReads(grantCaller("grant@example.com", "a", "b", "c"))
	first := l.clock.read()
	timelineOf(t, l.s, grant, "")
	l.clock.advance(31 * time.Second)
	l.gate.hold()
	one := ask(l.s, grant, "")
	l.waitFor(t, 1)
	l.clock.advance(1900 * time.Millisecond)
	unanswered(t, one, "at 1.9 s")
	l.clock.advance(100 * time.Millisecond)
	saidRead(t, answered(t, one), first, true)
}

// K16
func TestAReadMadeAgainTakesAPlaceOfItsOwnCluster(t *testing.T) {
	severalClusters(t)
	l := lateReads(t, bulkEvents(), nil)
	first := l.aged(t, "bulk")
	ctx, calls := WithClusterCalls(lateCaller("a@example.com"), cluster.ID("read-of"), func() {})
	one := ask(l.s, ctx, "bulk")
	l.waitFor(t, 1)
	if !eventually(t, 5*time.Second, func() bool { return l.gate.arrived.Load() == 1 }) {
		t.Fatal("no second page asked for")
	}
	own, other := bigReadShare.own.on("read-of").InUse(), bigReadShare.own.on("default").InUse()
	if own != 1 || other != 0 {
		t.Errorf("%d places of the cluster and %d of the default cluster, want 1 and 0", own, other)
	}
	l.clock.advance(2 * time.Second)
	saidRead(t, answered(t, one), first, true)
	if calls.WaitedOut() {
		t.Error("the request's record says a read waited out")
	}
}

// K17
func TestAKeptReadOfADroppedClusterIsNotGiven(t *testing.T) {
	l := lateReads(t, bulkEvents(), nil)
	timelineOf(t, l.s, wideCaller("first@example.com"), "bulk")
	old := l.s.defaultBundle.Load()
	l.s.dropBundle("default")
	if l.s.defaultBundle.Load() != nil {
		t.Fatal("the dropped bundle still answers")
	}
	other := &windowCluster{may: func(string, string) bool { return true }, events: bulkEvents()[:100]}
	next, _ := other.start(t)
	l.s.defaultBundle.Store(next.defaultBundle.Load())
	l.clock.advance(31 * time.Second)
	res := answered(t, ask(l.s, lateCaller("a@example.com"), "bulk"))
	if len(res.Events) != 100 || res.Summary["newer_not_ready"] != nil {
		t.Errorf("%d events, newer_not_ready %v", len(res.Events), res.Summary["newer_not_ready"])
	}
	l.clock.advance(90 * time.Second)
	old.keptEvents.mu.Lock()
	held := len(old.keptEvents.held)
	old.keptEvents.mu.Unlock()
	if held != 0 || l.room.places.InUse() != 0 {
		t.Errorf("%d kept reads of the old cluster, %d places taken", held, l.room.places.InUse())
	}
}

// K18
func TestKeptReadsUnderManyLateAndLeavingReaders(t *testing.T) {
	room := keptSettings(t, 3, 1<<30, 30*time.Second)
	keptLateAge = 2 * time.Minute
	clock := newKeptClock()
	var windows [3]keptWindows[int]
	size := func(int) int64 { return 10 }
	read := func(ctx context.Context) (int, error) {
		markPaged(ctx)
		if rand.IntN(8) == 0 {
			return 0, fmt.Errorf("no list")
		}
		return 1, nil
	}
	var wg sync.WaitGroup
	stop := make(chan struct{})
	ticked := make(chan struct{})
	go func() {
		defer close(ticked)
		for {
			select {
			case <-stop:
				return
			case <-time.After(time.Millisecond):
				clock.advance(7 * time.Second)
			}
		}
	}()
	for range 24 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var last [3][3]time.Time
			for range 60 {
				w, key := rand.IntN(3), rand.IntN(3)
				ctx, leave := context.WithCancel(WithLateReads(context.Background()))
				if rand.IntN(6) == 0 {
					time.AfterFunc(time.Millisecond, leave)
				}
				ctx, age := withReadAge(ctx)
				_, err := windows[w].do(ctx, fmt.Sprint(key), size, read)
				leave()
				if err != nil {
					continue
				}
				readAt, _, _ := age.when()
				if readAt.IsZero() {
					continue
				}
				if readAt.Before(last[w][key]) {
					t.Errorf("read_at went back from %v to %v", last[w][key], readAt)
				}
				last[w][key] = readAt
				if n := room.places.InUse(); n > 3 {
					t.Errorf("%d places of 3", n)
				}
			}
		}()
	}
	wg.Wait()
	close(stop)
	<-ticked
	idle := func() bool {
		n := 0
		for i := range windows {
			if !windows[i].idle() {
				n++
			}
		}
		return n == 0
	}
	if !eventually(t, 10*time.Second, idle) {
		t.Fatal("reads are still under way")
	}
	clock.advance(10 * time.Minute)
	if n, b := room.places.InUse(), room.bytes.Load(); n != 0 || b != 0 {
		t.Errorf("%d places and %d bytes taken at the end", n, b)
	}
}
