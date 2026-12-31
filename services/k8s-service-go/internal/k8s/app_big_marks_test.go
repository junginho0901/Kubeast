package k8s

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"
)

// appTakes counts the big read places taken, with yieldPages set to pages.
func appTakes(t *testing.T, pages int) *atomic.Int64 {
	t.Helper()
	var n atomic.Int64
	was := yieldPages
	yieldPages, placeTaken = pages, func() { n.Add(1) }
	t.Cleanup(func() {
		appReadsEnd(t)
		yieldPages, placeTaken = was, nil
	})
	return &n
}

// The first read of everything for the Timeline keeps one place to its end; a read made again takes turns. Those of a
// namespace keep their place.
func TestAppBigTimelineReadsAreMarked(t *testing.T) {
	keptSettings(t, 32, 1<<30, time.Minute)
	keptLateAge = 2 * time.Minute
	clock := newKeptClock()
	events := keptEventsCluster(func(string, string) bool { return true })
	events.events = sixPageEvents() // several pages past the first of the cluster's
	s, _ := events.start(t)
	taken := appTakes(t, 1)
	timelineOf(t, s, wideCaller("a@x"), "")
	pages, reads := events.count(overviewCacheUser)
	if pages-reads < 2 || taken.Load() != 1 {
		t.Errorf("the cluster's events read first: %d places for %d pages of %d reads", taken.Load(), pages, reads)
	}
	taken.Store(0)
	clock.advance(61 * time.Second)
	timelineOf(t, s, lateCaller("a@x"), "")
	again, againReads := events.count(overviewCacheUser)
	if got := again - pages - (againReads - reads); got < 2 || taken.Load() != int64(got) {
		t.Errorf("the cluster's events read again: %d places for %d pages past the first", taken.Load(), got)
	}
	taken.Store(0)
	timelineOf(t, s, wideCaller("a@x"), "bulk")
	after, afterReads := events.count(overviewCacheUser)
	if after-again-(afterReads-againReads) < 2 || taken.Load() > int64(afterReads-againReads) {
		t.Errorf("a namespace's events: %d places for %d pages of %d reads", taken.Load(), after-again, afterReads-againReads)
	}

	rollouts := manyRollouts(time.Now().Truncate(time.Second))
	for i := range rollouts.deploys {
		rollouts.deploys[i].Namespace, rollouts.sets[i].Namespace, rollouts.revs[i].Namespace = "alpha", "alpha", "alpha"
	}
	rollouts.may = func(string, string, string) bool { return true }
	s, _ = rollouts.start(t)
	read := func(how string, ctx context.Context, namespace string, want int64) {
		t.Helper()
		taken.Store(0)
		ctx, _ = withReadAge(ctx)
		if _, err := s.rolloutDeployments(ctx, namespace); err != nil {
			t.Fatal(err)
		}
		if got := taken.Load(); got != want {
			t.Errorf("deployments of %q read %s: %d places, want %d", namespace, how, got, want)
		}
	}
	read("first", wideCaller("a@x"), "", 1)
	read("first", wideCaller("a@x"), "alpha", 1)
	clock.advance(61 * time.Second)
	read("again", lateCaller("a@x"), "", 2)
	read("again", lateCaller("a@x"), "alpha", 1)
}

// An application bundle takes one place for all its kinds; the cluster's takes turns.
func TestAppBigBundleReadsAreMarked(t *testing.T) {
	for _, tc := range []struct {
		name      string
		turn      int
		namespace []string
		want      int64
	}{
		{"the cluster, one turn", 20, nil, 1},
		{"the cluster, a turn a page", 1, nil, 2},
		{"a namespace", 1, []string{"shop"}, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := &appShare{c: appCluster{items: appShareItems("shop"), paged: map[string]bool{"jobs": true, "deployments": true}}}
			s, _ := a.service(t)
			taken := appTakes(t, tc.turn)
			appShareRead(t, s, wideCaller("a@x"), tc.namespace...)
			if got := taken.Load(); got != tc.want {
				t.Errorf("%d places, want %d", got, tc.want)
			}
		})
	}
}

// A read whose own time has passed stands in no line: its next page fails at once.
func TestAppBigLateReadStandsInNoLine(t *testing.T) {
	appBigPlace(t)
	wait := &placeWait{limit: time.Minute, start: time.Now().Add(-time.Hour), read: time.Minute}
	ctx, cancel := context.WithTimeout(context.WithValue(context.Background(), placeWaitKey{}, wait), 5*time.Second)
	defer cancel()
	var read pagedRead
	defer read.done()
	if err := read.nextPage(ctx); err != nil || ctx.Err() != nil {
		t.Errorf("err = %v, waited %v", err, ctx.Err())
	}

	// what it waited for places is not its own time: this one has some left and stands in line
	wait = &placeWait{limit: time.Minute, start: time.Now().Add(-90 * time.Second), read: time.Minute, spent: 45 * time.Second}
	ctx, cancel = context.WithTimeout(context.WithValue(context.Background(), placeWaitKey{}, wait), 200*time.Millisecond)
	defer cancel()
	if err := read.nextPage(ctx); err == nil {
		t.Error("a read with time left took no place and went on")
	}
}

// A table made of bundles waits for them past the time a read as one person has.
func TestAppBigTableOutlastsTheWait(t *testing.T) {
	a := &appShare{c: appCluster{items: appShareItems("shop"), paged: map[string]bool{"jobs": true}}}
	s, _ := a.service(t)
	s.appTables.wait = 30 * time.Second
	appOwnLimit(t, 200*time.Millisecond)
	appLimits(t, 2*time.Second, time.Minute)
	release := appBigPlace(t)
	done := make(chan error, 1)
	start := time.Now()
	go func() {
		_, _, err := s.appTableFor(wideCaller("a@x"), "", false)
		done <- err
	}()
	appWaiting(t, 1, appInPlaceLine)
	appUntil(t, "the time of a read as one person has passed", func() bool { return time.Since(start) > appTableReadLimit+100*time.Millisecond })
	release()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

// A table's read as the person ends at its own limit and fails the table: none is kept without the kind.
func TestAppBigTableOwnReadEnds(t *testing.T) {
	for _, kind := range []string{"jobs", "replicasets"} {
		t.Run(kind, func(t *testing.T) {
			_, a, pods := appSetsFixture()
			a.refuses = kind
			a.c.paged = map[string]bool{kind: true}
			s, _ := a.service(t, pods...)
			s.appTables.wait = 5 * time.Second
			appOwnLimit(t, 300*time.Millisecond)
			appLimits(t, 2*time.Second, time.Minute)
			release := appBigPlace(t)
			table, _, err := s.appTableFor(wideCaller("a@x"), "", false)
			if table != nil || !errors.Is(err, context.DeadlineExceeded) {
				t.Errorf("table %v, err = %v", table != nil, err)
			}
			release()
		})
	}
}

// appOwnLimit sets how long a table's read as one person may take, until the test ends.
func appOwnLimit(t *testing.T, d time.Duration) {
	t.Helper()
	was := appTableReadLimit
	appTableReadLimit = d
	t.Cleanup(func() {
		appReadsEnd(t)
		appTableReadLimit = was
	})
}
