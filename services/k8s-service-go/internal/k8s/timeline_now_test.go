package k8s

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"testing"
	"time"
)

// askClock is one Timeline asked while the clock is moved on: what a silent cluster's waits need to end.
func (l *followSetup) askClock(t *testing.T, ctx context.Context) (*TimelineResult, error) {
	t.Helper()
	type answer struct {
		res *TimelineResult
		err error
	}
	got := make(chan answer, 1)
	go func() {
		res, err := l.s.GetNamespaceTimeline(ctx, "", 24, 500, "")
		got <- answer{res, err}
	}()
	for end := time.Now().Add(20 * time.Second); time.Now().Before(end); {
		select {
		case a := <-got:
			return a.res, a.err
		case <-time.After(200 * time.Millisecond):
			l.clock.advance(500 * time.Millisecond)
		}
	}
	t.Fatal("no answer")
	return nil, nil
}

func (l *followSetup) silence(t *testing.T) (drop func()) {
	t.Helper()
	silent := make(chan struct{})
	l.api.mu.Lock()
	l.api.silent = silent
	l.api.mu.Unlock()
	drop = sync.OnceFunc(func() { close(silent) })
	// the reads made apart from a request end before the test's settings are put back
	t.Cleanup(func() {
		drop()
		keptAgains.Wait()
	})
	return drop
}

// followingAll is following with all four kinds in tables.
func followingAll(t *testing.T) *followSetup {
	t.Helper()
	l := following(t, 900)
	l.api.bigApps = true
	l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	f := &l.s.defaultBundle.Load().follows
	if !eventually(t, 10*time.Second, func() bool {
		f.mu.Lock()
		defer f.mu.Unlock()
		whole := 0
		for _, w := range f.kinds {
			if w.table != nil && w.open == w.table {
				whole++
			}
		}
		return whole == 4
	}) {
		t.Fatal("not four tables")
	}
	l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	return l
}

func TestASilentClusterIsNotAnsweredAsNow(t *testing.T) {
	l := followingAll(t)
	known := l.clock.read()
	l.clock.advance(3 * time.Second)
	l.silence(t)
	was := l.clock.read()
	res, err := l.askClock(t, WithLateReads(wideCaller("f@example.com")))
	if err != nil {
		t.Fatal(err)
	}
	if waited := l.clock.read().Sub(was); waited > 4*time.Second {
		t.Errorf("answered after %v", waited)
	}
	if res.Summary["read_at"] == nil || res.Summary["newer_not_ready"] != true {
		t.Fatalf("summary %v: a silent cluster answered as of now", res.Summary)
	}
	at, err := time.Parse(time.RFC3339, res.Summary["read_at"].(string))
	if err != nil || at.After(known) {
		t.Errorf("read_at %v after the last answer %v", at, known)
	}
	l.clock.advance(31 * time.Second)
	if _, err := l.askClock(t, wideCaller("f@example.com")); !errors.Is(err, ErrClusterUnreached) {
		t.Errorf("31 s without late reads: %v", err)
	}
	if res, err := l.askClock(t, WithLateReads(wideCaller("f@example.com"))); err != nil || res.Summary["read_at"] == nil {
		t.Errorf("31 s with late reads: %v %v", res, err)
	}
	l.clock.advance(2 * time.Minute)
	if res, err := l.askClock(t, WithLateReads(wideCaller("f@example.com"))); !errors.Is(err, ErrClusterUnreached) {
		if err != nil || res.Summary["read_at"] != nil {
			t.Errorf("past two minutes: %v %v", res, err)
		}
	}
}

func TestAnAnsweringClusterIsAskedOnceForAThousandAskers(t *testing.T) {
	l := followingAll(t)
	l.clock.advance(3 * time.Second)
	l.api.mu.Lock()
	was := l.api.checks
	l.api.mu.Unlock()
	var wg sync.WaitGroup
	errs := make(chan string, 1000)
	for range 1000 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res, err := l.s.GetNamespaceTimeline(wideCaller("f@example.com"), "", 24, 500, "")
			switch {
			case err != nil:
				errs <- err.Error()
			case res.Summary["read_at"] != nil:
				errs <- "read_at"
			}
		}()
	}
	wg.Wait()
	close(errs)
	for e := range errs {
		t.Fatal(e)
	}
	l.api.mu.Lock()
	defer l.api.mu.Unlock()
	if n := l.api.checks - was; n != 1 {
		t.Errorf("%d checks within 2 s", n)
	}
}

func TestAReadThatFailsUnansweredLeavesTheEventsDated(t *testing.T) {
	l := following(t, 900)
	l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	l.same(t)
	l.clock.advance(3 * time.Second)
	drop := l.silence(t)
	drop() // every request is now dropped unanswered, the watches open stay
	res, err := l.s.GetNamespaceTimeline(wideCaller("f@example.com"), "", 24, 500, "")
	if err != nil {
		t.Fatal(err)
	}
	if res.Summary["read_at"] == nil || res.Summary["rollouts_error"] == nil {
		t.Fatalf("summary %v", res.Summary)
	}
	l.clock.advance(31 * time.Second)
	if _, err := l.s.GetNamespaceTimeline(wideCaller("f@example.com"), "", 24, 500, ""); !errors.Is(err, ErrClusterUnreached) {
		t.Errorf("past 30 s: %v", err)
	}
}

// An error the API server itself wrote is an answer of the cluster; one from in front of it is not.
func TestAnErrorFromTheClusterIsAnAnswerOfIts(t *testing.T) {
	for _, c := range []struct {
		code  int
		front bool
	}{{http.StatusForbidden, false}, {http.StatusInternalServerError, false}, {http.StatusServiceUnavailable, true}} {
		t.Run(fmt.Sprint(c.code, c.front), func(t *testing.T) {
			l := following(t, 900)
			l.read(t, l.s, wideCaller("f@example.com"), "", 24)
			l.same(t)
			l.clock.advance(3 * time.Second)
			l.api.mu.Lock()
			l.api.appsCode, l.api.ownCode = c.code, c.front
			l.api.mu.Unlock()
			res := l.read(t, l.s, wideCaller("f@example.com"), "", 24)
			if (res.Summary["read_at"] != nil) != c.front || res.Summary["rollouts_error"] == nil {
				t.Errorf("%d from in front %v: summary %v", c.code, c.front, res.Summary)
			}
		})
	}
}

// A kept list given again is no answer of the cluster.
func TestAKeptReadIsNotTheClusterAnswering(t *testing.T) {
	age := &readAge{asked: time.Now()}
	age.fresh(age.asked.Add(-time.Second), nil)
	if age.wasReached() {
		t.Error("a list read before the asking counted")
	}
	age.fresh(age.asked, nil)
	if !age.wasReached() {
		t.Error("a list read now not counted")
	}
}

func TestAChangeJustHeardNeedsNoCheck(t *testing.T) {
	l := followingAll(t)
	l.clock.advance(3 * time.Second)
	l.change(1)
	f := &l.s.defaultBundle.Load().follows
	if !eventually(t, 10*time.Second, f.heardLately) {
		t.Fatal("not heard")
	}
	l.api.mu.Lock()
	was := l.api.checks
	l.api.mu.Unlock()
	if res := l.read(t, l.s, wideCaller("f@example.com"), "", 24); res.Summary["read_at"] != nil {
		t.Errorf("summary %v", res.Summary)
	}
	l.api.mu.Lock()
	defer l.api.mu.Unlock()
	if l.api.checks != was {
		t.Error("checked")
	}
}

// Without late reads there is no saying since when, so a slow answer of the check is waited for to its end.
func TestASlowClusterIsNotASilentOne(t *testing.T) {
	l := followingAll(t)
	l.clock.advance(time.Minute)
	l.api.mu.Lock()
	l.api.slow = 1500 * time.Millisecond
	l.api.mu.Unlock()
	res, err := l.askClock(t, wideCaller("f@example.com")) // the clock moves past targetCheckWait meanwhile
	if err != nil || res.Summary["read_at"] != nil {
		t.Errorf("%v %v", res, err)
	}
}

// A request whose reads already waited the cluster out waits no longer than the check wait for a silent cluster.
func TestARequestThatWaitedTheClusterOutWaitsNoLongerThanTheCheckWait(t *testing.T) {
	l := followingAll(t)
	l.clock.advance(31 * time.Second)
	l.silence(t)
	was := l.clock.read()
	ctx, calls := WithClusterCalls(wideCaller("f@example.com"), clusterOf(wideCaller("f@example.com")), func() {})
	calls.waitedOut.Store(true)
	if res, err := l.askClock(t, ctx); !errors.Is(err, ErrClusterUnreached) {
		t.Errorf("%v %v", res, err)
	}
	if d := l.clock.read().Sub(was); d > 10*time.Second {
		t.Errorf("%v on the clock", d)
	}
}

// One read that ran out its wait does not make a cluster that answers the check a silent one.
func TestARequestThatWaitedAReadOutIsAnsweredByAClusterThatAnswers(t *testing.T) {
	l := followingAll(t)
	l.clock.advance(31 * time.Second)
	ctx, calls := WithClusterCalls(wideCaller("f@example.com"), clusterOf(wideCaller("f@example.com")), func() {})
	calls.waitedOut.Store(true)
	res, err := l.askClock(t, ctx)
	if err != nil || res.Summary["read_at"] != nil {
		t.Errorf("%v %v", res, err)
	}
}

// With no wait for reads set (MC_CLUSTER_HEADER_WAIT_SEC=0) the check is not ended at once.
func TestTheCheckHasAnEndWithNoReadWait(t *testing.T) {
	l := followingAll(t)
	shortReadWait(t, 0)
	l.clock.advance(31 * time.Second)
	l.api.mu.Lock()
	l.api.slow = 1500 * time.Millisecond // the clock moves while the check is under way
	l.api.mu.Unlock()
	res, err := l.askClock(t, wideCaller("f@example.com"))
	if err != nil || res.Summary["read_at"] != nil {
		t.Errorf("%v %v", res, err)
	}
}

// The check is made for an answer: with no one asking, the cluster is asked nothing by it.
func TestNoCheckWhileNoOneOpensTheTimeline(t *testing.T) {
	l := followingAll(t)
	checks := func() int {
		l.api.mu.Lock()
		defer l.api.mu.Unlock()
		return l.api.checks
	}
	was := checks()
	for range 100 {
		l.clock.advance(6 * time.Second)
		time.Sleep(5 * time.Millisecond)
	}
	if n := checks() - was; n != 0 {
		t.Errorf("%d checks", n)
	}
}

// With no read wait set, a check that is never answered is ended at 20 s.
func TestTheCheckWithNoReadWaitEndsAt20Seconds(t *testing.T) {
	l := followingAll(t)
	shortReadWait(t, 0)
	f := &l.s.defaultBundle.Load().follows
	l.clock.advance(3 * time.Second)
	started, ended := make(chan struct{}), make(chan struct{})
	go f.checked(wideCaller("f@example.com"), true, func(ctx context.Context) error {
		close(started)
		<-ctx.Done()
		close(ended)
		return ctx.Err()
	})
	<-started
	l.clock.advance(19 * time.Second)
	select {
	case <-ended:
		t.Fatal("ended before 20 s")
	case <-time.After(100 * time.Millisecond):
	}
	l.clock.advance(time.Second)
	select {
	case <-ended:
	case <-time.After(5 * time.Second):
		t.Error("not ended at 20 s")
		l.clock.advance(48 * time.Hour)
	}
}
