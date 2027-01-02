package k8s

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// healthRows is the registry side of the checker: the clusters it lists and the statuses written.
type healthRows struct {
	mu      sync.Mutex
	metas   []cluster.Meta
	written map[cluster.ID]string
	listErr error
}

func (h *healthRows) ListMeta(context.Context) ([]cluster.Meta, error) { return h.metas, h.listErr }

func (h *healthRows) UpdateHealth(_ context.Context, id cluster.ID, status string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.written[id] = status
	return nil
}

type lockAnswer bool

func (l lockAnswer) HeldRejoining(context.Context) bool { return bool(l) }

// Every replica probes each cluster for its own breaker; only the one holding the writer's lock
// writes clusters.health_status, and a checker with no lock (one replica, as before) always writes.
func TestOnlyTheReplicaHoldingTheLockWritesTheHealthStatus(t *testing.T) {
	reg := &mockRegistry{clusters: map[cluster.ID]cluster.Info{}} // no cluster a: its probe fails
	for name, c := range map[string]struct {
		writer    statusWriter
		wantWrite bool
	}{
		"no lock":       {nil, true},
		"holds it":      {lockAnswer(true), true},
		"does not hold": {lockAnswer(false), false},
	} {
		svc := breakerService(t, reg, 5)
		rows := &healthRows{metas: []cluster.Meta{{ID: "a"}}, written: map[cluster.ID]string{}}
		hc := NewHealthChecker(svc, rows, 0)
		if c.writer != nil {
			hc.WriteStatusWhen(c.writer)
		}
		hc.sweep(context.Background())
		if !svc.ClusterDown("a") {
			t.Errorf("%s: the replica's own breaker did not open on a failed probe", name)
		}
		got, wrote := rows.written["a"]
		if wrote != c.wantWrite || (wrote && got != "disconnected") {
			t.Errorf("%s: written %q (%v), want a write %v", name, got, wrote, c.wantWrite)
		}
	}
}

// breakerService is newTestService with the breaker on, opening after fails live failures.
func breakerService(t *testing.T, reg cluster.Registry, fails int) *Service {
	t.Helper()
	s, err := NewService(context.Background(), reg, false, nil, ServiceOptions{MaxClusters: 20, BreakerFails: fails})
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	return s
}

// MC_BREAKER_CONSECUTIVE_FAILS 0 is the breaker off: neither live failures nor a failed health check fail requests fast.
func TestBreakerWithZeroFailsIsOff(t *testing.T) {
	reg := &mockRegistry{clusters: map[cluster.ID]cluster.Info{}} // no cluster a: its probe fails
	svc := breakerService(t, reg, 0)
	for range 10 {
		svc.MarkClusterDown("a")
	}
	if svc.ClusterDown("a") {
		t.Error("live failures opened a breaker that is off")
	}
	rows := &healthRows{metas: []cluster.Meta{{ID: "a"}}, written: map[cluster.ID]string{}}
	NewHealthChecker(svc, rows, 0).sweep(context.Background())
	if svc.ClusterDown("a") {
		t.Error("a failed health check opened a breaker that is off")
	}
	if rows.written["a"] != "disconnected" {
		t.Errorf("the status written %q, want the check's answer still written", rows.written["a"])
	}
}

// With the clusters not listed (the database down) a sweep keeps the verdicts it had and says so once, with the time,
// and once more when the list is back.
func TestASweepThatCannotListKeepsTheVerdictsAndSaysSoOnce(t *testing.T) {
	logs := captureLogs(t)
	svc := breakerService(t, &mockRegistry{clusters: map[cluster.ID]cluster.Info{}}, 5)
	svc.health.setOpen("down", true)
	svc.MarkClusterDown("up")
	rows := &healthRows{metas: []cluster.Meta{{ID: "down"}, {ID: "up"}}, written: map[cluster.ID]string{}, listErr: errors.New("database down")}
	hc := NewHealthChecker(svc, rows, 0)
	count := func(lines, msg string) (n int) {
		for _, l := range strings.Split(lines, "\n") {
			if strings.Contains(l, msg) {
				n++
			}
		}
		return n
	}
	for range 3 {
		hc.sweep(context.Background())
	}
	got := logs.take()
	if !svc.ClusterDown("down") || svc.ClusterDown("up") {
		t.Errorf("verdicts changed while the list failed: down %v, up %v", svc.ClusterDown("down"), svc.ClusterDown("up"))
	}
	if n := count(got, "cannot list the clusters"); n != 1 || !strings.Contains(got, "level=WARN") || !strings.Contains(got, "since=") {
		t.Errorf("%d lines over three failed sweeps, want one warning with its time:\n%s", n, got)
	}
	if len(rows.written) != 0 {
		t.Errorf("statuses written without a list: %v", rows.written)
	}
	rows.listErr, rows.metas = nil, nil
	hc.sweep(context.Background())
	hc.sweep(context.Background())
	if n := count(logs.take(), "listing the clusters again"); n != 1 {
		t.Errorf("%d lines once the list is back, want one", n)
	}
	rows.listErr = errors.New("database down")
	hc.sweep(context.Background())
	if n := count(logs.take(), "cannot list the clusters"); n != 1 {
		t.Errorf("%d lines for a second outage, want one", n)
	}
}

// listCounting fails its first fail lists (every one when fail is negative) and counts them all.
type listCounting struct {
	healthRows
	fail, lists int
}

func (l *listCounting) ListMeta(context.Context) ([]cluster.Meta, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.lists++
	if l.fail < 0 || l.lists <= l.fail {
		return nil, errors.New("database down")
	}
	return l.metas, nil
}

func (l *listCounting) counts() (lists, writes int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.lists, len(l.written)
}

// runChecker runs a checker over rows for d and returns once it has stopped.
func runChecker(t *testing.T, rows *listCounting, interval, d time.Duration) {
	t.Helper()
	svc := breakerService(t, &mockRegistry{clusters: map[cluster.ID]cluster.Info{}}, 5)
	ctx, cancel := context.WithTimeout(context.Background(), d)
	defer cancel()
	NewHealthChecker(svc, rows, interval).Run(ctx)
}

// A sweep that could not list the clusters runs again soon, not a whole interval later, and then no more often.
func TestASweepThatCouldNotListRunsAgainSoon(t *testing.T) {
	rows := &listCounting{healthRows: healthRows{metas: []cluster.Meta{{ID: "a"}}, written: map[cluster.ID]string{}}, fail: 1}
	runChecker(t, rows, time.Hour, 8*time.Second)
	if lists, writes := rows.counts(); lists != 2 || writes != 1 {
		t.Errorf("%d lists and %d statuses written in 8 s, want the failed list, one more and its write", lists, writes)
	}
}

// With the database staying down the short waits end after listRetries and the checker is back on its interval.
func TestTheShortWaitsAfterAFailedListAreBounded(t *testing.T) {
	defer func(d time.Duration) { listRetryWait = d }(listRetryWait)
	listRetryWait = 10 * time.Millisecond
	rows := &listCounting{healthRows: healthRows{written: map[cluster.ID]string{}}, fail: -1}
	runChecker(t, rows, time.Hour, 500*time.Millisecond)
	if lists, _ := rows.counts(); lists != 1+listRetries {
		t.Errorf("%d lists while the database stayed down, want the first and %d more", lists, listRetries)
	}
	rows.lists = 0
	runChecker(t, rows, 300*time.Millisecond, time.Second)
	// the first and its retries in 60 ms, then one a 300 ms
	if lists, _ := rows.counts(); lists <= 1+listRetries || lists > 1+listRetries+4 {
		t.Errorf("%d lists in 1 s at an interval of 300 ms", lists)
	}
}

// listTimes lists no clusters; it fails left times, then succeeds once and fails fails times before the next success.
// tried and listed are the times since start of every list and of those that succeeded.
type listTimes struct {
	healthRows
	start         time.Time
	fails, left   int
	tried, listed []time.Duration
}

func (l *listTimes) ListMeta(context.Context) ([]cluster.Meta, error) {
	l.tried = append(l.tried, time.Since(l.start))
	if l.left > 0 {
		l.left--
		return nil, errors.New("database down")
	}
	l.left = l.fails
	l.listed = append(l.listed, time.Since(l.start))
	return nil, nil
}

// timesOfLists runs a checker over rows for d of a fake clock.
func timesOfLists(t *testing.T, rows *listTimes, interval, d time.Duration) {
	svc := breakerService(t, &mockRegistry{clusters: map[cluster.ID]cluster.Info{}}, 5)
	synctest.Test(t, func(*testing.T) {
		rows.start = time.Now()
		ctx, cancel := context.WithTimeout(context.Background(), d)
		defer cancel()
		NewHealthChecker(svc, rows, interval).Run(ctx)
	})
}

// A list that succeeds gives the next outage its short waits again, and the interval is back after it: of the outages of
// four failed lists, each after a success, every one ends 20 s after its first.
func TestAListThatSucceedsRenewsTheShortWaits(t *testing.T) {
	rows := &listTimes{fails: 4}
	timesOfLists(t, rows, time.Minute, 250*time.Second)
	want := []time.Duration{0, 80 * time.Second, 160 * time.Second, 240 * time.Second}
	if !slices.Equal(rows.listed, want) {
		t.Errorf("listed at %v, want %v", rows.listed, want)
	}
}

// An interval below the short wait is not made longer by it.
func TestAShortIntervalKeepsItsOwnPaceAfterAFailedList(t *testing.T) {
	rows := &listTimes{left: 1}
	timesOfLists(t, rows, 3*time.Second, 7*time.Second)
	want := []time.Duration{0, 3 * time.Second, 6 * time.Second}
	if !slices.Equal(rows.tried, want) {
		t.Errorf("tried at %v, want %v", rows.tried, want)
	}
}
