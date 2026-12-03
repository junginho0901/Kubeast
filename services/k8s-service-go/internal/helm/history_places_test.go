package helm

import (
	"context"
	"errors"
	"testing"
	"time"
)

// holdEveryWholeHistoryPlace takes every place and makes the wait short until the test ends; it returns the places.
func holdEveryWholeHistoryPlace(t *testing.T) []func() {
	t.Helper()
	held := []func(){}
	for range wholeHistoryReads {
		give, ok := wholeHistoryPlaces.TryTake()
		if !ok {
			t.Fatal("a place was taken before the test")
		}
		held = append(held, give)
	}
	old := wholeHistoryWait
	wholeHistoryWait = 50 * time.Millisecond
	t.Cleanup(func() {
		wholeHistoryWait = old
		for _, give := range held {
			give()
		}
	})
	return held
}

// The actions that hold every revision of a release (an upgrade and its preview, a rollback, an uninstall) take one
// of wholeHistoryReads places first: one that finds them all taken waits wholeHistoryWait, is answered ErrBusy and
// changes nothing; once a place is free it runs and gives the place back.
func TestWholeHistoryActionsWaitForAPlaceThenAnswerBusy(t *testing.T) {
	f := newHistoryFixture(t, 10)
	held := holdEveryWholeHistoryPlace(t)
	ctx := identity("admin")

	start := time.Now()
	if _, err := f.svc.UpgradeValues(ctx, testNS, testRelease, "replicas: 2\n", true); !errors.Is(err, ErrBusy) {
		t.Errorf("an upgrade preview with every place taken: %v, want ErrBusy", err)
	}
	if waited := time.Since(start); waited < wholeHistoryWait {
		t.Errorf("answered busy after %v, before the wait of %v", waited, wholeHistoryWait)
	}
	if _, err := f.svc.UpgradeValues(ctx, testNS, testRelease, "replicas: 2\n", false); !errors.Is(err, ErrBusy) {
		t.Errorf("an upgrade: %v, want ErrBusy", err)
	}
	if _, err := f.svc.UpgradeValuesWithoutReveal(ctx, testNS, testRelease, "replicas: 2\n", false); !errors.Is(err, ErrBusy) {
		t.Errorf("an upgrade without reveal: %v, want ErrBusy", err)
	}
	if _, err := f.svc.Rollback(ctx, testNS, testRelease, 11, false); !errors.Is(err, ErrBusy) {
		t.Errorf("a rollback: %v, want ErrBusy", err)
	}
	if _, err := f.svc.Uninstall(ctx, testNS, testRelease, false, false); !errors.Is(err, ErrBusy) {
		t.Errorf("an uninstall: %v, want ErrBusy", err)
	}
	if got := f.revisions(t, testRelease); got != revisionRange(1, 12) {
		t.Errorf("the busy actions left %s, want every revision", got)
	}
	// A rollback preview reads the newest revision and the one asked for, not every one: it takes no place.
	if _, err := f.svc.Rollback(ctx, testNS, testRelease, 11, true); err != nil {
		t.Errorf("a rollback preview with every place taken: %v", err)
	}

	held[0]()
	held[0] = func() {}
	up, err := f.svc.UpgradeValues(ctx, testNS, testRelease, "replicas: 2\n", false)
	if err != nil || up.NewRevision != 13 {
		t.Fatalf("an upgrade with a place free: %+v, %v", up, err)
	}
	if n := wholeHistoryPlaces.InUse(); n != wholeHistoryReads-1 {
		t.Errorf("%d places taken after the upgrade, want the %d still held", n, wholeHistoryReads-1)
	}
}

// A caller that leaves while it waits gets its context's error, not ErrBusy.
func TestWholeHistoryWaitEndsWithItsCaller(t *testing.T) {
	f := newHistoryFixture(t, 10)
	holdEveryWholeHistoryPlace(t)
	wholeHistoryWait = time.Minute
	ctx, cancel := context.WithCancel(identity("admin"))
	time.AfterFunc(20*time.Millisecond, cancel)
	if _, err := f.svc.UpgradeValues(ctx, testNS, testRelease, "replicas: 2\n", false); !errors.Is(err, context.Canceled) {
		t.Errorf("an upgrade whose caller left: %v, want context.Canceled", err)
	}
}
