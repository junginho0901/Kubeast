package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func progressCaller(user string) context.Context { return WithProgressReads(wideCaller(user)) }

// parked is how many callers wait d for a first read.
func (c *keptClock) parked(d time.Duration) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	n := 0
	for t := range c.timers {
		if t.d == d {
			n++
		}
	}
	return n
}

func (l *lateSetup) park(t *testing.T, n int) {
	t.Helper()
	if !eventually(t, 5*time.Second, func() bool { return l.clock.parked(keptFirstWait) == n }) {
		t.Fatalf("%d wait for the first read, want %d", l.clock.parked(keptFirstWait), n)
	}
}

// progressReads is lateReads whose cluster says how many events follow a page, with its later pages held.
func progressReads(t *testing.T) *lateSetup {
	t.Helper()
	l := lateReads(t, bulkEvents(), nil)
	l.api.remaining = true
	l.gate.hold()
	return l
}

// later is what a caller is answered after waiting out its first wait: StillReading.
func (l *lateSetup) later(t *testing.T, ch <-chan timelineAnswer) *StillReading {
	t.Helper()
	l.gate.mu.Lock()
	held := l.gate.held != nil
	l.gate.mu.Unlock()
	if held && !eventually(t, 5*time.Second, func() bool { return l.gate.now.Load() == 1 }) {
		t.Fatal("no page held")
	}
	l.park(t, 1)
	l.clock.advance(keptFirstWait)
	return stillReading(t, ch)
}

func stillReading(t *testing.T, ch <-chan timelineAnswer) *StillReading {
	t.Helper()
	select {
	case a := <-ch:
		var reading *StillReading
		if !errors.As(a.err, &reading) || a.res != nil {
			t.Fatalf("answered %+v, %v, want StillReading alone", a.res, a.err)
		}
		return reading
	case <-time.After(5 * time.Second):
		t.Fatal("no answer")
		return nil
	}
}

func failedWith(t *testing.T, ch <-chan timelineAnswer) error {
	t.Helper()
	select {
	case a := <-ch:
		var reading *StillReading
		if a.err == nil || errors.As(a.err, &reading) {
			t.Fatalf("answered %+v, %v, want the read's error", a.res, a.err)
		}
		return a.err
	case <-time.After(5 * time.Second):
		t.Fatal("no answer")
		return nil
	}
}

func readingJSON(t *testing.T, r *StillReading) string {
	t.Helper()
	out, err := json.Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

// noPlace is true once no read holds a place among the big reads.
func noPlace(t *testing.T) {
	t.Helper()
	if !eventually(t, 5*time.Second, func() bool { return bigReadSlots.InUse() == 0 }) {
		t.Errorf("%d places of the big reads are still taken", bigReadSlots.InUse())
	}
}

func (l *lateSetup) reads() int { return cacheReadsOfEvents(l.api) }

func (l *lateSetup) pages() int {
	pages, _ := l.api.count(overviewCacheUser)
	return pages
}

func TestAFirstReadThatTakesLongIsAnsweredWithHowFarItIs(t *testing.T) {
	l := progressReads(t)
	one := ask(l.s, progressCaller("a@example.com"), "bulk")
	l.park(t, 1)
	l.clock.advance(keptFirstWait - time.Millisecond)
	unanswered(t, one, "before its wait ended")
	l.clock.advance(time.Millisecond)
	if got, want := readingJSON(t, stillReading(t, one)), `{"events_read":500,"events_of":1234}`; got != want {
		t.Errorf("reading %s, want %s", got, want)
	}
}

func TestAClusterThatDoesNotSayHowManyFollowGivesNoNumbers(t *testing.T) {
	l := progressReads(t)
	l.api.remaining = false
	if got := readingJSON(t, l.later(t, ask(l.s, progressCaller("a@example.com"), "bulk"))); got != `{}` {
		t.Errorf("reading %s, want {}", got)
	}
}

// Without progress_ok a caller waits for the read to its end, as before.
func TestACallerThatDoesNotAskAgainWaitsForTheWholeRead(t *testing.T) {
	l := progressReads(t)
	one := ask(l.s, wideCaller("a@example.com"), "bulk")
	if !eventually(t, 5*time.Second, func() bool { return l.gate.arrived.Load() == 1 }) {
		t.Fatal("no page held")
	}
	l.clock.advance(time.Hour)
	unanswered(t, one, "an hour on")
	l.gate.free()
	if res := answered(t, one); res.Summary["total_events"] != 1041 {
		t.Errorf("counted %v", res.Summary["total_events"])
	}
}

func TestAFirstReadGoesOnAfterItsAskerAndIsOneForEveryone(t *testing.T) {
	l := progressReads(t)
	ctx, leave := context.WithCancel(progressCaller("a@example.com"))
	one := ask(l.s, ctx, "bulk")
	l.park(t, 1)
	leave()
	failedWith(t, one)
	two, three := ask(l.s, progressCaller("b@example.com"), "bulk"), ask(l.s, progressCaller("c@example.com"), "bulk")
	l.park(t, 2)
	l.clock.advance(keptFirstWait)
	stillReading(t, two)
	stillReading(t, three)
	four := ask(l.s, progressCaller("b@example.com"), "bulk")
	l.park(t, 1)
	l.gate.free()
	if res := answered(t, four); res.Summary["total_events"] != 1041 {
		t.Errorf("counted %v", res.Summary["total_events"])
	}
	if l.reads() != 1 || l.pages() != 3 || l.gate.left.Load() != 0 {
		t.Errorf("%d reads of %d pages, %d given up, want one of 3", l.reads(), l.pages(), l.gate.left.Load())
	}
	noPlace(t)
}

func TestAFirstReadNoOneAsksForStops(t *testing.T) {
	l := progressReads(t)
	l.later(t, ask(l.s, progressCaller("a@example.com"), "bulk"))
	l.clock.advance(keptIdleLimit - time.Millisecond)
	if l.gate.left.Load() != 0 {
		t.Fatal("stopped before its time")
	}
	l.clock.advance(time.Millisecond)
	if !eventually(t, 5*time.Second, func() bool { return l.gate.left.Load() == 1 }) {
		t.Fatal("still read")
	}
	settle(t, l.s)
	noPlace(t)
	// the next to ask starts another, and is not told of the one stopped
	l.later(t, ask(l.s, progressCaller("a@example.com"), "bulk"))
	if l.reads() != 2 {
		t.Errorf("%d reads, want 2", l.reads())
	}
}

func TestAFirstReadAskedForEndsAfterFiveMinutes(t *testing.T) {
	l := progressReads(t)
	l.later(t, ask(l.s, progressCaller("a@example.com"), "bulk"))
	for range 5 { // to 4 min 10 s, asked every 50 s
		l.clock.advance(45 * time.Second)
		l.later(t, ask(l.s, progressCaller("a@example.com"), "bulk"))
	}
	l.clock.advance(44 * time.Second)
	one := ask(l.s, progressCaller("a@example.com"), "bulk")
	l.park(t, 1)
	if l.reads() != 1 || l.gate.left.Load() != 0 {
		t.Fatalf("%d reads, %d given up before 5 minutes", l.reads(), l.gate.left.Load())
	}
	l.clock.advance(time.Second)
	if err := failedWith(t, one); !errors.Is(err, errReadTooLong) {
		t.Errorf("%v", err)
	}
	noPlace(t)
}

func TestWhoMayNoLongerListIsNotToldHowFarTheReadIs(t *testing.T) {
	var revoked atomic.Bool
	l := lateReads(t, bulkEvents(), func(user, _ string) bool {
		return user != "none@example.com" && !(user == "a@example.com" && revoked.Load())
	})
	l.api.remaining = true
	l.gate.hold()
	l.later(t, ask(l.s, progressCaller("a@example.com"), "bulk"))
	if err := failedWith(t, ask(l.s, progressCaller("none@example.com"), "bulk")); !apierrors.IsForbidden(err) {
		t.Errorf("one who never could: %v", err)
	}
	revoked.Store(true)
	l.s.accessAnswers.clear() // as a minute on
	if err := failedWith(t, ask(l.s, progressCaller("a@example.com"), "bulk")); !apierrors.IsForbidden(err) {
		t.Errorf("one who no longer can: %v", err)
	}
}

func TestAFirstReadThatFailsFailsEveryoneWaitingAndIsNotStartedRightAgain(t *testing.T) {
	l := progressReads(t)
	one, two := ask(l.s, progressCaller("a@example.com"), "bulk"), ask(l.s, progressCaller("b@example.com"), "bulk")
	l.park(t, 2)
	if !eventually(t, 5*time.Second, func() bool { return l.gate.arrived.Load() == 1 }) {
		t.Fatal("no page held")
	}
	l.api.cacheFails.Store(http.StatusServiceUnavailable) // the third page
	l.gate.free()
	failedWith(t, one)
	failedWith(t, two)
	l.api.cacheFails.Store(0)
	failedWith(t, ask(l.s, progressCaller("a@example.com"), "bulk"))
	if l.reads() != 1 {
		t.Errorf("%d reads, want 1", l.reads())
	}
	noPlace(t)
	l.clock.advance(keptFirstWait)
	answered(t, ask(l.s, progressCaller("a@example.com"), "bulk"))
	if l.reads() != 2 {
		t.Errorf("%d reads, want 2", l.reads())
	}
}

func TestAReadThatCannotBeKeptIsWaitedForAndNotMadeAgainAndAgain(t *testing.T) {
	l := progressReads(t)
	keptRoom = newKeptBudget(32, 1) // no list fits
	l.later(t, ask(l.s, progressCaller("a@example.com"), "bulk"))
	l.gate.free()
	settle(t, l.s)
	l.gate.hold()
	one := ask(l.s, progressCaller("a@example.com"), "bulk")
	if !eventually(t, 5*time.Second, func() bool { return l.gate.arrived.Load() == 2 }) {
		t.Fatal("not read")
	}
	if n := l.clock.parked(keptFirstWait); n != 0 {
		t.Fatalf("%d wait a limited time", n)
	}
	l.clock.advance(time.Minute)
	unanswered(t, one, "a minute on")
	l.gate.free()
	if res := answered(t, one); res.Summary["total_events"] != 1041 {
		t.Errorf("counted %v", res.Summary["total_events"])
	}
	if l.reads() != 2 {
		t.Errorf("%d reads, want 2", l.reads())
	}
	noPlace(t)
	// two minutes on it asks again as before
	settle(t, l.s)
	l.clock.advance(keptOldWayFor)
	l.gate.hold()
	l.later(t, ask(l.s, progressCaller("a@example.com"), "bulk"))
}

// The rollouts still under way are not a list that could not be read, and asking again reads nothing else until they
// have ended: a list of one page is read at the first asking and the last.
func TestRolloutsStillReadAreStillReadingAndNothingElseIsReadAgain(t *testing.T) {
	l := lateReads(t, bulkEvents(), nil)
	held := make(chan struct{})
	var asked atomic.Int32
	l.api.appsAllowed = true
	l.api.onApps = func(r *http.Request) {
		asked.Add(1)
		select {
		case <-held:
		case <-r.Context().Done():
		}
	}
	release := func() {
		select {
		case <-held:
		default:
			close(held)
		}
	}
	t.Cleanup(release)
	first := ask(l.s, progressCaller("a@example.com"), "shop")
	if !eventually(t, 5*time.Second, func() bool { return asked.Load() == 3 && l.clock.parked(keptFirstWait) == 3 }) {
		t.Fatalf("%d asked, %d waited for", asked.Load(), l.clock.parked(keptFirstWait))
	}
	l.clock.advance(keptFirstWait)
	if got := readingJSON(t, stillReading(t, first)); got != `{}` {
		t.Errorf("reading %s, want {}", got)
	}
	for range 2 {
		if got := readingJSON(t, l.later(t, ask(l.s, progressCaller("a@example.com"), "shop"))); got != `{}` {
			t.Errorf("reading %s, want {}", got)
		}
	}
	if l.reads() != 1 || asked.Load() != 3 {
		t.Fatalf("%d reads of events and %d of rollouts while under way, want 1 and 3", l.reads(), asked.Load())
	}
	// a minute on the four reviews are made again, side by side
	l.s.accessAnswers.clear()
	l.api.mu.Lock()
	l.api.reviewsTogether, l.api.reviewsMost, l.api.together, l.api.allTogether = 4, 0, nil, false
	l.api.mu.Unlock()
	one := ask(l.s, progressCaller("a@example.com"), "shop")
	l.park(t, 1)
	if n := l.api.reviewsAtOnce(); n != 4 {
		t.Errorf("%d reviews at once before waiting, want 4", n)
	}
	release()
	res := answered(t, one)
	if res.Summary["rollouts_error"] != nil {
		t.Errorf("summary %v", res.Summary)
	}
	if l.reads() != 2 || asked.Load() != 6 {
		t.Errorf("%d reads of events and %d of rollouts, want 2 and 6", l.reads(), asked.Load())
	}
}

func TestAGrantOfSeveralNamespacesWaitsLongerAndStartsNoFurtherRead(t *testing.T) {
	l := progressReads(t)
	one := ask(l.s, WithProgressReads(grantCaller("g@example.com", "bulk", "shop")), "")
	if !eventually(t, 5*time.Second, func() bool { return l.clock.parked(keptFirstWaitScoped) >= 1 && l.gate.arrived.Load() == 1 }) {
		t.Fatal("no read waited for")
	}
	l.clock.advance(keptFirstWaitScoped - time.Second)
	unanswered(t, one, "before its wait ended")
	l.clock.advance(time.Second)
	if got := readingJSON(t, stillReading(t, one)); got != `{}` {
		t.Errorf("reading %s, want {}: the numbers are of one namespace", got)
	}
	if l.reads() != 1 {
		t.Errorf("%d namespaces read, want the first only", l.reads())
	}
}

// A first read keeps its one place to its end, as a read a request waits for: a namespace's read waits behind it.
func TestAFirstReadOfTheClusterKeepsItsPlace(t *testing.T) {
	turns(t, 8) // two later pages a turn, were it to take turns
	l := lateReads(t, sixPageEvents(), nil)
	var mu sync.Mutex
	var order []string
	l.api.onNextPage = func(r *http.Request) {
		name := "cluster"
		if strings.Contains(r.URL.Path, "/namespaces/bulk/") {
			name = "bulk"
		}
		mu.Lock()
		order = append(order, name)
		mu.Unlock()
		l.gate.page(r)
	}
	l.gate.hold()
	all := ask(l.s, progressCaller("a@example.com"), "")
	if !eventually(t, 5*time.Second, func() bool { return l.gate.arrived.Load() == 1 }) {
		t.Fatal("no page held")
	}
	bulk := ask(l.s, wideCaller("b@example.com"), "bulk")
	if !eventually(t, 5*time.Second, func() bool { return waitingForAPlace() == 1 }) {
		t.Fatal("the namespace's read does not wait for the place")
	}
	l.gate.free()
	answered(t, bulk)
	answered(t, all)
	mu.Lock()
	defer mu.Unlock()
	if want := []string{"cluster", "cluster", "cluster", "cluster", "cluster", "bulk", "bulk"}; !slices.Equal(order, want) {
		t.Errorf("pages past the first went out as %v, want %v", order, want)
	}
}

// A caller whose review the cluster does not answer is not told a read is under way: it would read as itself at every
// asking and throw that away.
func TestACallerWhoseReviewIsNotAnsweredWaitsForTheWholeAndReadsOnce(t *testing.T) {
	l := lateReads(t, bulkEvents(), nil)
	held := make(chan struct{})
	release := sync.OnceFunc(func() { close(held) })
	t.Cleanup(release)
	var asked atomic.Int32
	l.api.appsAllowed = true
	l.api.onApps = func(r *http.Request) {
		asked.Add(1)
		select {
		case <-held:
		case <-r.Context().Done():
		}
	}
	first := ask(l.s, progressCaller("a@example.com"), "shop")
	if !eventually(t, 5*time.Second, func() bool { return asked.Load() == 3 && l.clock.parked(keptFirstWait) == 3 }) {
		t.Fatalf("%d asked, %d waited for", asked.Load(), l.clock.parked(keptFirstWait))
	}
	l.clock.advance(keptFirstWait)
	stillReading(t, first)
	l.api.failReview = func(string) bool { return true }
	l.api.may = func(string, string) bool { return true }
	b := ask(l.s, progressCaller("b@example.com"), "shop")
	l.clock.advance(keptFirstWaitScoped)
	unanswered(t, b, "while the rollouts are read")
	release()
	answered(t, b)
	if pages, reads := l.api.count("b@example.com"); pages != 1 || reads != 1 {
		t.Errorf("b read %d pages in %d reads of the events, want 1 and 1", pages, reads)
	}
}

func TestNothingIsReviewedForACallerOfSeveralNamespacesPastItsTime(t *testing.T) {
	l := lateReads(t, bulkEvents(), nil)
	ctx := context.WithValue(WithProgressReads(grantCaller("g@example.com", "bulk", "shop")), readAgeKey{},
		&readAge{progress: true, scoped: true, asked: keptNow().Add(-time.Minute), wait: keptFirstWaitScoped})
	_, _, eventsErr := l.s.eventWindowFor(ctx, "shop", metav1.ListOptions{}, 500, "", true)
	_, rolloutsErr := l.s.rolloutReplicaSets(ctx, "shop", time.Time{})
	for _, err := range []error{eventsErr, rolloutsErr} {
		var reading *StillReading
		if !errors.As(err, &reading) {
			t.Errorf("%v, want StillReading", err)
		}
	}
	if n := l.api.reviewsSeen(); n != 0 || l.reads() != 0 {
		t.Errorf("%d reviews and %d reads, want none", n, l.reads())
	}
}
