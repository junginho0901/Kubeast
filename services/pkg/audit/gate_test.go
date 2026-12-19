package audit

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
)

type fakePinger struct {
	mu    sync.Mutex
	err   error
	calls int
}

func (p *fakePinger) Ping(ctx context.Context) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.calls++
	return p.err
}

func (p *fakePinger) set(err error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.err = err
}

func (p *fakePinger) count() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.calls
}

// settle waits for the check under way, if any, to end.
func settle(t *testing.T, g *Guarded) {
	t.Helper()
	g.mu.Lock()
	c := g.check
	g.mu.Unlock()
	if c == nil {
		return
	}
	select {
	case <-c.done:
	case <-time.After(5 * time.Second):
		t.Fatal("the check did not end")
	}
}

// fakeStore (stdout_test.go) stands in for the Postgres store.

func TestGuardedReadyCachesThePing(t *testing.T) {
	p := &fakePinger{}
	g := Guard(&fakeStore{id: 1}, p, true)
	for i := 0; i < 3; i++ {
		if err := g.Ready(context.Background()); err != nil {
			t.Fatalf("ready: %v", err)
		}
	}
	if p.count() != 1 {
		t.Fatalf("ping calls = %d, want 1 (cached)", p.count())
	}
	g.ttl = 0
	p.set(errors.New("dial tcp: connection refused"))
	err := g.Ready(context.Background())
	if !errors.Is(err, ErrUnavailable) {
		t.Fatalf("err = %v, want ErrUnavailable", err)
	}
	if !strings.Contains(err.Error(), "connection refused") {
		t.Fatalf("err should carry the ping error: %v", err)
	}
}

func TestGuardedFailClosedOffAlwaysReady(t *testing.T) {
	p := &fakePinger{err: errors.New("down")}
	g := Guard(&fakeStore{id: 1}, p, false)
	if err := g.Ready(context.Background()); err != nil {
		t.Fatalf("fail-closed off must not refuse: %v", err)
	}
	if p.count() != 0 {
		t.Fatalf("fail-closed off must not ping, got %d calls", p.count())
	}
}

func TestGuardedWriteCountsFailuresAndDropsTheCache(t *testing.T) {
	p := &fakePinger{}
	st := &fakeStore{id: 1}
	g := Guard(st, p, true)
	if err := g.Ready(context.Background()); err != nil {
		t.Fatal(err)
	}
	st.err = errors.New("insert: server closed the connection")
	if _, err := g.Write(context.Background(), Record{Action: "k8s.pod.delete"}); err == nil {
		t.Fatal("write should fail")
	}
	s := g.Status(context.Background())
	if s.WriteFailures != 1 || !strings.Contains(g.LastFailure(), "server closed") || s.LastErrorAt == nil {
		t.Fatalf("status = %+v", s)
	}
	// fakePinger probes no write, so the failure invalidated the cached ping:
	// the next Ready pings again (Status above pinged once itself, so three in
	// total).
	p.set(errors.New("down"))
	if err := g.Ready(context.Background()); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("after a write failure Ready must re-ping: %v", err)
	}
	if p.count() != 3 {
		t.Fatalf("ping calls = %d, want 3", p.count())
	}
}

func TestRequireWritableRefusesMutationsOnly(t *testing.T) {
	p := &fakePinger{err: errors.New("down")}
	g := Guard(&fakeStore{id: 1}, p, true)
	g.ttl = 0
	ok := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) })
	h := RequireWritable(g, "/api/v1/search")(ok)

	cases := []struct {
		method, path string
		want         int
	}{
		{http.MethodGet, "/api/v1/namespaces", http.StatusOK},
		{http.MethodPost, "/api/v1/search", http.StatusOK},
		{http.MethodPost, "/api/v1/resources/yaml/create", http.StatusServiceUnavailable},
		{http.MethodDelete, "/api/v1/namespaces/default/pods/x", http.StatusServiceUnavailable},
	}
	for _, c := range cases {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(c.method, c.path, nil))
		if rec.Code != c.want {
			t.Errorf("%s %s = %d, want %d", c.method, c.path, rec.Code, c.want)
		}
		if c.want == http.StatusServiceUnavailable && !strings.Contains(rec.Body.String(), "audit unavailable") {
			t.Errorf("%s %s body = %s", c.method, c.path, rec.Body.String())
		}
	}

	// The store is back: the failure stands until a check passes, which the
	// next refusal starts in the background.
	settle(t, g)
	p.set(nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/api/v1/namespaces/default/pods/x", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("store back, before a check passed: %d, want 503", rec.Code)
	}
	settle(t, g)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/api/v1/namespaces/default/pods/x", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("store back: %d, want 200", rec.Code)
	}
}

func TestWaitReadyRetriesThenGivesUp(t *testing.T) {
	p := &fakePinger{err: errors.New("down")}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Millisecond)
	defer cancel()
	err := WaitReady(ctx, p, 10*time.Millisecond)
	if err == nil || !errors.Is(err, context.DeadlineExceeded) || !strings.Contains(err.Error(), "down") {
		t.Fatalf("err = %v", err)
	}
	if p.count() < 2 {
		t.Fatalf("expected retries, got %d calls", p.count())
	}

	p = &fakePinger{}
	if err := WaitReady(context.Background(), p, time.Millisecond); err != nil || p.count() != 1 {
		t.Fatalf("ready store: err=%v calls=%d", err, p.count())
	}
}

func TestEnvSwitches(t *testing.T) {
	t.Setenv("AUDIT_FAIL_CLOSED", "")
	if !FailClosedEnabled() {
		t.Fatal("default must be fail-closed")
	}
	t.Setenv("AUDIT_FAIL_CLOSED", "false")
	if FailClosedEnabled() {
		t.Fatal("false must switch it off")
	}
	t.Setenv("AUDIT_DB_WAIT_SEC", "")
	if BootWait() != 90*time.Second {
		t.Fatalf("default wait = %v", BootWait())
	}
	t.Setenv("AUDIT_DB_WAIT_SEC", "15")
	if BootWait() != 15*time.Second {
		t.Fatalf("wait = %v", BootWait())
	}
}

// probingPinger answers pings and probes a write.
type probingPinger struct {
	fakePinger
	probeErr error
	probes   int
}

func (p *probingPinger) ProbeWrite(context.Context) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.probes++
	return p.probeErr
}

func (p *probingPinger) setProbe(err error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.probeErr = err
}

func (p *probingPinger) probeCount() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.probes
}

// A store that answers pings but takes no row: a failed write makes Ready
// refuse at once and starts a check that probes a write; Ready refuses until
// a probe lands or a write started after the failure does, and again after a
// failed probe; with fail-closed off nothing is refused.
func TestGuardedProbesAWriteAfterAFailedWrite(t *testing.T) {
	ctx := context.Background()
	p := &probingPinger{}
	store := &fakeStore{id: 1}
	g := Guard(store, p, true)
	if err := g.Ready(ctx); err != nil || p.probeCount() != 0 {
		t.Fatalf("healthy: %v probes %d (no probe before a failure)", err, p.probeCount())
	}

	p.setProbe(errors.New("disk full"))
	store.err = errors.New("disk full")
	_, _ = g.Write(ctx, Record{Action: "x"})
	if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("after a failed write: %v", err)
	}
	settle(t, g)
	if p.probeCount() != 1 {
		t.Fatalf("the failed write starts one check, which probes: probes %d", p.probeCount())
	}
	if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) || p.probeCount() != 1 {
		t.Fatalf("within the window: refused at once, %v probes %d", err, p.probeCount())
	}

	g.ttl = 0
	p.setProbe(nil)
	if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("the failure stands until a check passes: %v", err)
	}
	settle(t, g)
	if p.probeCount() != 2 {
		t.Fatalf("probes %d, want 2", p.probeCount())
	}
	if err := g.Ready(ctx); err != nil || p.probeCount() != 2 {
		t.Fatalf("probe lands: ready again, %v probes %d", err, p.probeCount())
	}
	if err := g.Ready(ctx); err != nil || p.probeCount() != 2 {
		t.Fatalf("no more probes once healthy: %v probes %d", err, p.probeCount())
	}

	// A failed probe stands, and a write that lands after it clears it.
	p.setProbe(errors.New("disk full"))
	_, _ = g.Write(ctx, Record{Action: "x"}) // fails again
	settle(t, g)
	if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("the probe the failed write started failed: %v", err)
	}
	settle(t, g)
	store.err = nil
	_, _ = g.Write(ctx, Record{Action: "y"}) // lands
	if err := g.Ready(ctx); err != nil {
		t.Fatalf("a write that lands after the failed probe clears it: %v", err)
	}

	off := Guard(&fakeStore{id: 1, err: errors.New("x")}, &probingPinger{probeErr: errors.New("x")}, false)
	_, _ = off.Write(ctx, Record{Action: "x"})
	if err := off.Ready(ctx); err != nil {
		t.Fatalf("fail-closed off: %v", err)
	}
}

type requestKey struct{}

// ctxStore refuses a write on an ended context, as the Postgres store does
// (pgxpool's Acquire answers ctx.Err() before it takes a connection), and keeps
// what the write's context carried. With block set it waits for the context to
// end and fails if it has not in 3 s, with hold for that long or until the
// context ends; started, when set, is closed as the write begins.
type ctxStore struct {
	fakeStore
	block       bool
	hold        time.Duration
	started     chan struct{}
	rows        []Record
	deadline    time.Time
	hasDeadline bool
	value       any
}

func (s *ctxStore) Write(ctx context.Context, rec Record) (int64, error) {
	if s.started != nil {
		close(s.started)
	}
	if s.block {
		select {
		case <-ctx.Done():
		case <-time.After(3 * time.Second):
			return 0, errors.New("ctxStore: the write's context did not end in 3 s")
		}
	} else if s.hold > 0 {
		select {
		case <-ctx.Done():
		case <-time.After(s.hold):
		}
	}
	if err := ctx.Err(); err != nil {
		return 0, fmt.Errorf("audit insert: %w", err)
	}
	s.deadline, s.hasDeadline = ctx.Deadline()
	s.value = ctx.Value(requestKey{})
	s.rows = append(s.rows, rec)
	return int64(len(s.rows)), nil
}

// A request whose client went away after its change ran: the row is stored
// with the request's values, with no deadline since the request had none, and
// the store is not counted as failing or marked broken.
func TestGuardedWriteOutlivesItsCallersCancellation(t *testing.T) {
	store := &ctxStore{}
	p := &probingPinger{probeErr: errors.New("probe refused")}
	g := Guard(store, p, true)
	ctx, cancel := context.WithCancel(context.WithValue(context.Background(), requestKey{}, "req-1"))
	cancel()

	id, err := g.Write(ctx, Record{Action: "k8s.pod.delete"})
	if err != nil || id != 1 || len(store.rows) != 1 || store.rows[0].Action != "k8s.pod.delete" {
		t.Fatalf("write after the caller left: id %d err %v rows %+v", id, err, store.rows)
	}
	if store.value != "req-1" {
		t.Fatalf("the write lost the request's values: %v", store.value)
	}
	if store.hasDeadline {
		t.Fatalf("write deadline = %v, want none: the caller had none", store.deadline)
	}
	if st := g.Status(context.Background()); st.WriteFailures != 0 || g.LastFailure() != "" {
		t.Fatalf("status = %+v", st)
	}
	if err := g.Ready(context.Background()); err != nil || p.probes != 0 {
		t.Fatalf("store marked broken: %v probes %d", err, p.probes)
	}
}

// While its caller's context stands, the grace does not apply: a write that
// takes longer than it is not cut (the store's own limits end it, as before).
func TestGuardedWriteWhileItsCallerStaysTakesNoGrace(t *testing.T) {
	store := &ctxStore{hold: 200 * time.Millisecond}
	g := Guard(store, &fakePinger{}, true)
	g.writeGrace = 10 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	if _, err := g.Write(ctx, Record{Action: "helm.release.upgrade"}); err != nil {
		t.Fatalf("a write longer than the grace, its caller there: %v", err)
	}
	if len(store.rows) != 1 || store.hasDeadline {
		t.Fatalf("rows %d deadline %v (set %v), want one row and no deadline", len(store.rows), store.deadline, store.hasDeadline)
	}
	if st := g.Status(context.Background()); st.WriteFailures != 0 {
		t.Fatalf("status = %+v", st)
	}
}

// A caller that leaves while its write runs, its context with no deadline (as a
// request's) or one a minute off: the write ends writeGrace after the caller's
// context was cancelled, counted as a failure that names the grace.
func TestGuardedWriteEndsItsGraceAfterItsCallerLeft(t *testing.T) {
	for _, deadline := range []time.Duration{0, time.Minute} {
		t.Run(fmt.Sprintf("deadline %v", deadline), func(t *testing.T) {
			parent := context.Background()
			if deadline > 0 {
				var stop context.CancelFunc
				parent, stop = context.WithTimeout(parent, deadline)
				defer stop()
			}
			store := &ctxStore{block: true, started: make(chan struct{})}
			g := Guard(store, &fakePinger{}, true)
			g.writeGrace = 50 * time.Millisecond
			ctx, cancel := context.WithCancel(parent)
			defer cancel()
			left := make(chan time.Time, 1)
			go func() {
				<-store.started
				at := time.Now()
				cancel()
				left <- at
			}()

			_, err := g.Write(ctx, Record{Action: "helm.release.upgrade"})
			took := time.Since(<-left)
			if !errors.Is(err, errWriteGraceOver) || !errors.Is(err, context.Canceled) {
				t.Fatalf("err = %v, want the grace's end", err)
			}
			if took < 50*time.Millisecond {
				t.Fatalf("write ended %v after the caller left, want 50ms or more", took)
			}
			if st := g.Status(context.Background()); st.WriteFailures != 1 || !strings.Contains(g.LastFailure(), "past its grace") {
				t.Fatalf("status = %+v", st)
			}
		})
	}
}

// A caller that left 600 ms before its write: the grace (500 ms, far above the
// store's 20 ms on a slow runner) runs from the write's start and the row is stored.
func TestGuardedWriteBegunAfterItsCallerLeftHasTheGraceFromItsStart(t *testing.T) {
	store := &ctxStore{hold: 20 * time.Millisecond}
	g := Guard(store, &fakePinger{}, true)
	g.writeGrace = 500 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	time.Sleep(600 * time.Millisecond)

	if _, err := g.Write(ctx, Record{Action: "helm.release.upgrade"}); err != nil {
		t.Fatalf("a write begun more than the grace after its caller left: %v", err)
	}
	if len(store.rows) != 1 || g.failures.Load() != 0 {
		t.Fatalf("rows %d failures %d", len(store.rows), g.failures.Load())
	}
}

// A caller's deadline is the write's: one not reached stays as it is, one that
// comes before the grace ends ends the write (a step of a shutdown keeps its
// budget), and one already past ends it as before.
func TestGuardedWriteKeepsItsCallersDeadline(t *testing.T) {
	store := &ctxStore{}
	g := Guard(store, &fakePinger{}, true)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	want, _ := ctx.Deadline()
	if _, err := g.Write(ctx, Record{Action: "k8s.node.drain"}); err != nil {
		t.Fatal(err)
	}
	if !store.hasDeadline || !store.deadline.Equal(want) {
		t.Fatalf("write deadline = %v (set %v), want the caller's %v", store.deadline, store.hasDeadline, want)
	}

	blocked := &ctxStore{block: true}
	gb := Guard(blocked, &fakePinger{}, true)
	gb.writeGrace = 10 * time.Second
	early, cancelEarly := context.WithTimeout(context.Background(), 50*time.Millisecond)
	cancelEarly() // cancelled, its deadline still 50ms off and before the grace's end
	if _, err := gb.Write(early, Record{Action: "k8s.node.drain"}); !errors.Is(err, context.DeadlineExceeded) || errors.Is(err, errWriteGraceOver) {
		t.Fatalf("err = %v, want the caller's deadline", err)
	}

	past, cancelPast := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
	defer cancelPast()
	if _, err := g.Write(past, Record{Action: "k8s.node.drain"}); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("err = %v, want the caller's deadline", err)
	}
	if len(store.rows) != 1 || g.Status(context.Background()).WriteFailures != 1 {
		t.Fatalf("rows %d failures %d", len(store.rows), g.Status(context.Background()).WriteFailures)
	}
}

// Guard sets WriteGrace, 5 s, and a Guarded made without Guard (write grace 0)
// writes as one made with it, also after its caller left.
func TestAGuardedMadeWithoutGuardTakesWriteGrace(t *testing.T) {
	if g := Guard(&fakeStore{}, nil, true); g.writeGrace != WriteGrace || WriteGrace != 5*time.Second {
		t.Fatalf("write grace = %v (WriteGrace %v), want 5s", g.writeGrace, WriteGrace)
	}
	store := &ctxStore{hold: 50 * time.Millisecond}
	g := &Guarded{Store: store}
	if _, err := g.Write(context.Background(), Record{Action: "k8s.pod.delete"}); err != nil {
		t.Fatalf("zero Guarded: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := g.Write(ctx, Record{Action: "k8s.pod.delete"}); err != nil {
		t.Fatalf("zero Guarded, its caller gone: %v", err)
	}
	if len(store.rows) != 2 || g.failures.Load() != 0 {
		t.Fatalf("rows %d failures %d", len(store.rows), g.failures.Load())
	}
}

// brokenOf reads broken once the check under way, if any, has ended.
func brokenOf(t *testing.T, g *Guarded) bool {
	t.Helper()
	settle(t, g)
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.broken
}

// forgetCheck makes the next Ready wait for a check whatever the last answer was.
func forgetCheck(t *testing.T, g *Guarded) {
	t.Helper()
	settle(t, g)
	g.mu.Lock()
	defer g.mu.Unlock()
	g.checkedAt = time.Time{}
}

// refusing is a store whose writes answer err, and whose probe answers probeErr.
type refusing struct {
	fakeStore
	err, probeErr error
	pings, probes int
}

func (s *refusing) Write(ctx context.Context, rec Record) (int64, error) { return 1, s.err }
func (s *refusing) Ping(ctx context.Context) error                       { s.pings++; return nil }
func (s *refusing) ProbeWrite(ctx context.Context) error                 { s.probes++; return s.probeErr }

func pgRefusal(code string) error {
	return fmt.Errorf("audit insert: %w", &pgconn.PgError{Severity: "ERROR", Code: code, Message: "refused"})
}

// A row refused for its text says nothing about the next one: nobody is refused for it, and it is counted and logged
// with its action. The next Ready probes a write, so a table that refuses every row that way is still seen.
func TestGuardedARowRefusedForItsTextRefusesNobody(t *testing.T) {
	for _, code := range []string{"22021", "22P02", "22P05", "22001", "22000", "54000", "54001"} {
		t.Run(code, func(t *testing.T) {
			var logged bytes.Buffer
			was := slog.Default()
			slog.SetDefault(slog.New(slog.NewJSONHandler(&logged, nil)))
			defer slog.SetDefault(was)
			s := &refusing{}
			g := Guard(s, s, true)
			ctx := context.Background()
			if err := g.Ready(ctx); err != nil {
				t.Fatal(err)
			}
			s.err = pgRefusal(code)
			for i := 0; i < 3; i++ {
				if _, err := g.Write(ctx, Record{Action: "user.login.failed"}); !errors.Is(err, s.err) {
					t.Fatalf("err = %v", err)
				}
				if brokenOf(t, g) {
					t.Fatal("the store counts as broken")
				}
				for n := 0; n < 2; n++ {
					if err := g.Ready(ctx); err != nil {
						t.Fatalf("refused: %v", err)
					}
				}
			}
			if s.pings != 4 || s.probes != 3 || brokenOf(t, g) {
				t.Fatalf("pings %d, probes %d, broken %v: want one check a row after the first, each probing", s.pings, s.probes, brokenOf(t, g))
			}
			if st := g.Status(ctx); st.WriteFailures != 3 || !strings.Contains(g.LastFailure(), code) {
				t.Errorf("status = %+v", st)
			}
			if line := logged.String(); strings.Count(line, `"msg":"audit: row refused for its text","action":"user.login.failed"`) != 3 || !strings.Contains(line, code) {
				t.Errorf("logged %s", line)
			}

			s.probeErr = s.err
			if _, err := g.Write(ctx, Record{Action: "user.login.failed"}); err == nil {
				t.Fatal("stored")
			}
			for n := 0; n < 2; n++ {
				if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) {
					t.Fatalf("every row is refused, and an action may run: %v", err)
				}
			}
			s.probeErr = nil
			forgetCheck(t, g)
			if err := g.Ready(ctx); err != nil {
				t.Fatalf("rows land again: %v", err)
			}
		})
	}
}

// Without a probe to ask, the next Ready is answered as it was.
func TestGuardedARowRefusedForItsTextWithoutAProbe(t *testing.T) {
	p := &fakePinger{}
	g := Guard(&fakeStore{err: pgRefusal("22021")}, p, true)
	ctx := context.Background()
	for i := 0; i < 2; i++ {
		if _, err := g.Write(ctx, Record{Action: "a"}); err == nil {
			t.Fatal("stored")
		}
		if err := g.Ready(ctx); err != nil {
			t.Fatalf("refused: %v", err)
		}
	}
	if p.count() != 1 {
		t.Errorf("pings %d", p.count())
	}
}

// A row that lands after one refused for its text leaves nothing to probe.
func TestGuardedALandedRowEndsTheDoubtOfARefusedOne(t *testing.T) {
	s := &refusing{err: pgRefusal("22021")}
	g := Guard(s, s, true)
	ctx := context.Background()
	if _, err := g.Write(ctx, Record{Action: "a"}); err == nil {
		t.Fatal("stored")
	}
	s.err = nil
	if _, err := g.Write(ctx, Record{Action: "b"}); err != nil {
		t.Fatal(err)
	}
	if err := g.Ready(ctx); err != nil || s.probes != 0 {
		t.Fatalf("ready %v, probes %d", err, s.probes)
	}
}

// A row that is missing for any other reason refuses the next action until a write lands, also one that a row refused
// for its text follows.
func TestGuardedAnyOtherFailureRefusesTheNextAction(t *testing.T) {
	failures := map[string]error{
		"no connection":           errors.New("dial tcp: connection refused"),
		"the ids ran out":         pgRefusal("2200H"),
		"the id column ran out":   pgRefusal("22003"),
		"a full disk":             pgRefusal("53100"),
		"a lock":                  pgRefusal("55P03"),
		"a constraint":            pgRefusal("23514"),
		"a trigger":               pgRefusal("P0001"),
		"read only":               pgRefusal("25006"),
		"the server stopping":     pgRefusal("57P01"),
		"a statement cut":         pgRefusal("57014"),
		"a table that is not it":  pgRefusal("42P01"),
		"a broken database":       pgRefusal("XX001"),
		"the caller's deadline":   context.DeadlineExceeded,
		"a code that starts like": errors.New("22021"),
	}
	for name, failure := range failures {
		t.Run(name, func(t *testing.T) {
			s := &refusing{}
			g := Guard(s, s, true)
			ctx := context.Background()
			if err := g.Ready(ctx); err != nil {
				t.Fatal(err)
			}
			s.err, s.probeErr = failure, failure
			if _, err := g.Write(ctx, Record{Action: "k8s.pod.delete"}); err == nil || !brokenOf(t, g) {
				t.Fatalf("err = %v, broken %v: not a broken store", err, brokenOf(t, g))
			}
			if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) {
				t.Fatalf("ready = %v", err)
			}
			s.err = pgRefusal("22021")
			if _, err := g.Write(ctx, Record{Action: "k8s.pod.delete"}); err == nil || !brokenOf(t, g) {
				t.Fatalf("err = %v, broken %v: a row refused for its text ended it", err, brokenOf(t, g))
			}
			if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) {
				t.Fatalf("a row refused for its text let the next action run: %v", err)
			}
			settle(t, g)
			s.err, s.probeErr = nil, nil
			forgetCheck(t, g)
			if err := g.Ready(ctx); err != nil {
				t.Fatalf("rows land again: %v", err)
			}
		})
	}
}

// One row with any text, written while others ask: the store holds every row and refuses nobody.
func TestGuardedOneCallersTextRefusesNobodyElse(t *testing.T) {
	pg, pool := startFakePG(t)
	store := NewPostgresStore(pool, ServiceAuth)
	g := Guard(store, store, true)
	ctx := context.Background()
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for n := 0; n < 25; n++ {
				if _, err := g.Write(ctx, Record{Action: "user.login.failed", UserAgent: "curl\xff", Path: "/\x00", TargetID: strings.Repeat("x", 5000)}); err != nil {
					t.Errorf("not stored: %v", err)
				}
				if err := g.Ready(ctx); err != nil {
					t.Errorf("refused: %v", err)
				}
			}
		}()
	}
	wg.Wait()
	if rows, probes := pg.count(); rows != 100 || probes != 0 {
		t.Fatalf("rows %d, probes %d", rows, probes)
	}
}

// A table that takes no row refuses the next action, whatever its answer's code says of the row.
func TestGuardedATableThatRefusesEveryRowRefusesTheNextAction(t *testing.T) {
	pg, pool := startFakePG(t)
	store := NewPostgresStore(pool, ServiceK8s)
	g := Guard(store, store, true)
	ctx := context.Background()
	if err := g.Ready(ctx); err != nil {
		t.Fatal(err)
	}
	for _, code := range []string{"22P02", "53100", "2200H"} {
		pg.refuseEveryRow(code)
		if _, err := g.Write(ctx, Record{Action: "k8s.pod.delete"}); err == nil {
			t.Fatal("stored")
		}
		if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) {
			t.Fatalf("%s: ready = %v", code, err)
		}
		settle(t, g)
		pg.refuseEveryRow("")
		forgetCheck(t, g)
		if err := g.Ready(ctx); err != nil {
			t.Fatalf("%s: rows land again: %v", code, err)
		}
	}
}

// CheckReady answers from a check of its own, whatever answer Ready keeps, and Ready keeps what it found.
func TestGuardedCheckReadyAsksTheStoreWhateverAnswerIsKept(t *testing.T) {
	ctx := context.Background()
	p := &fakePinger{err: errors.New("down")}
	g := Guard(&fakeStore{id: 1}, p, true)
	if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("down: %v", err)
	}
	p.set(nil)
	if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("the refusal is kept: %v", err)
	}
	if err := g.CheckReady(ctx); err != nil {
		t.Fatalf("the store is back: %v", err)
	}
	if err := g.Ready(ctx); err != nil || p.count() != 2 {
		t.Fatalf("after the check: %v, %d pings, want none and 2", err, p.count())
	}
	p.set(errors.New("down again"))
	if err := g.Ready(ctx); err != nil {
		t.Fatalf("the pass is kept: %v", err)
	}
	if err := g.CheckReady(ctx); !errors.Is(err, ErrUnavailable) || !strings.Contains(err.Error(), "down again") {
		t.Fatalf("down again: %v", err)
	}
	if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("after the check: %v", err)
	}

	calls := p.count()
	for _, off := range []*Guarded{Guard(&fakeStore{id: 1}, p, false), Guard(&fakeStore{id: 1}, nil, true)} {
		if err := off.CheckReady(ctx); err != nil || p.count() != calls {
			t.Fatalf("with nothing to ask: %v, %d pings more", err, p.count()-calls)
		}
	}
}

// A probe write is part of CheckReady's own check too: after a failed write the one kept from before is not its answer.
func TestGuardedCheckReadyProbesAgain(t *testing.T) {
	ctx := context.Background()
	p := &probingPinger{probeErr: errors.New("disk full")}
	st := &fakeStore{id: 1, err: errors.New("disk full")}
	g := Guard(st, p, true)
	if _, err := g.Write(ctx, Record{Action: "k8s.pod.delete"}); err == nil {
		t.Fatal("the write should fail")
	}
	settle(t, g) // the check the failed write started, whose probe fails too
	if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("the probe fails: %v", err)
	}
	p.setProbe(nil)
	if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("the probe's refusal is kept: %v", err)
	}
	if err := g.CheckReady(ctx); err != nil {
		t.Fatalf("a probe lands: %v", err)
	}
}

// heldPinger's ping waits until release is closed, then passes, or until its
// context ends, as a ping to a database whose packets go unanswered does.
type heldPinger struct {
	release chan struct{}
	started chan struct{} // a ping sends on it as it starts, when there is room
	calls   atomic.Int32
}

func newHeldPinger() *heldPinger {
	return &heldPinger{release: make(chan struct{}), started: make(chan struct{}, 1)}
}

func (p *heldPinger) Ping(ctx context.Context) error {
	p.calls.Add(1)
	select {
	case p.started <- struct{}{}:
	default:
	}
	select {
	case <-p.release:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// While the store does not answer, only the first Ready waits for the check's
// deadline: the failure is kept, the next calls are refused at once, past ttl
// one check runs in the background, and Ready passes again only once a check
// has passed.
func TestGuardedRefusesAtOnceWhileTheStoreIsDown(t *testing.T) {
	ctx := context.Background()
	p := newHeldPinger()
	g := Guard(&fakeStore{id: 1}, p, true)
	g.ttl, g.checkWait = time.Second, 250*time.Millisecond

	start := time.Now()
	err := g.Ready(ctx)
	if !errors.Is(err, ErrUnavailable) || !strings.Contains(err.Error(), context.DeadlineExceeded.Error()) {
		t.Fatalf("first check: %v", err)
	}
	if waited := time.Since(start); waited < g.checkWait {
		t.Fatalf("the first check answered in %v, before its deadline", waited)
	}

	start = time.Now()
	for i := 0; i < 10; i++ {
		if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) {
			t.Fatalf("within ttl: %v", err)
		}
	}
	if waited := time.Since(start); waited >= g.checkWait || p.calls.Load() != 1 {
		t.Fatalf("within ttl: waited %v, pings %d; want at once and no ping", waited, p.calls.Load())
	}

	time.Sleep(g.ttl)
	start = time.Now()
	for i := 0; i < 10; i++ {
		if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) {
			t.Fatalf("past ttl: %v", err)
		}
	}
	if waited := time.Since(start); waited >= g.checkWait {
		t.Fatalf("past ttl: waited %v for the check", waited)
	}
	settle(t, g)
	if n := p.calls.Load(); n != 2 {
		t.Fatalf("pings = %d, want one more, in the background", n)
	}

	close(p.release) // the store answers again
	time.Sleep(g.ttl)
	if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("before a check passed: %v", err)
	}
	settle(t, g)
	if err := g.Ready(ctx); err != nil {
		t.Fatalf("after a check passed: %v", err)
	}
	if n := p.calls.Load(); n != 3 {
		t.Fatalf("pings = %d, want 3", n)
	}
}

// Ready calls that come together share one check, and a write does not wait
// for it: the lock is not held while the store is asked.
func TestGuardedSharesOneCheckAndWritesDoNotWaitForIt(t *testing.T) {
	p := newHeldPinger()
	g := Guard(&fakeStore{id: 1}, p, true)
	g.ttl, g.checkWait = time.Minute, time.Minute

	errs := make(chan error, 100)
	for i := 0; i < 100; i++ {
		go func() { errs <- g.Ready(context.Background()) }()
	}
	select {
	case <-p.started:
	case <-time.After(5 * time.Second):
		t.Fatal("no check started")
	}

	wrote := make(chan error, 1)
	go func() {
		_, err := g.Write(context.Background(), Record{Action: "k8s.pod.delete"})
		wrote <- err
	}()
	select {
	case err := <-wrote:
		if err != nil {
			t.Fatalf("write: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the write waited for the check")
	}

	close(p.release)
	for i := 0; i < 100; i++ {
		if err := <-errs; err != nil {
			t.Fatalf("ready: %v", err)
		}
	}
	if n := p.calls.Load(); n != 1 {
		t.Fatalf("pings = %d, want 1 for 100 Ready calls", n)
	}
}

// A pass still stands for ttl, as before: an action right after the database
// went down passes on it. Its failed row ends that at once, and a database
// that answers pings again while the table takes no row stays refused until a
// probe lands.
func TestGuardedKeepsAPassForTtlAndAFailedWriteEndsIt(t *testing.T) {
	ctx := context.Background()
	p := &probingPinger{}
	store := &fakeStore{id: 1}
	g := Guard(store, p, true)
	g.ttl = time.Second

	if err := g.Ready(ctx); err != nil {
		t.Fatalf("healthy: %v", err)
	}
	down := errors.New("connection refused")
	p.set(down)
	p.setProbe(down)
	if err := g.Ready(ctx); err != nil || p.count() != 1 {
		t.Fatalf("within ttl of a pass: %v, pings %d", err, p.count())
	}

	store.err = errors.New("insert: connection refused")
	if _, err := g.Write(ctx, Record{Action: "k8s.pod.delete"}); err == nil {
		t.Fatal("the write should fail")
	}
	if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("after the failed row, within the pass's ttl: %v", err)
	}
	settle(t, g)
	if p.count() != 2 || p.probeCount() != 0 {
		t.Fatalf("pings %d probes %d, want the failed write's one check and no probe while pings fail", p.count(), p.probeCount())
	}

	p.set(nil) // the database answers; the table still takes no row
	time.Sleep(g.ttl)
	if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("past ttl, before the check: %v", err)
	}
	settle(t, g)
	if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) || !strings.Contains(err.Error(), "connection refused") {
		t.Fatalf("ping passes, probe fails: %v", err)
	}
	if p.count() != 3 || p.probeCount() != 1 {
		t.Fatalf("pings %d probes %d, want 3 and 1", p.count(), p.probeCount())
	}

	p.setProbe(nil)
	time.Sleep(g.ttl)
	if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("before the probe landed: %v", err)
	}
	settle(t, g)
	if err := g.Ready(ctx); err != nil || p.probeCount() != 2 {
		t.Fatalf("after the probe landed: %v probes %d", err, p.probeCount())
	}
}

// A failure no request has had checked for longer than hold is not answered
// from memory: Ready checks and waits, so a pod quiet since an old failure
// does not refuse its first request once the store is back.
func TestGuardedChecksAnOldFailureBeforeAnswering(t *testing.T) {
	ctx := context.Background()
	p := &fakePinger{err: errors.New("down")}
	g := Guard(&fakeStore{id: 1}, p, true)
	g.ttl, g.hold = 10*time.Millisecond, 50*time.Millisecond
	if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("down: %v", err)
	}
	p.set(nil)
	time.Sleep(g.hold)
	if err := g.Ready(ctx); err != nil {
		t.Fatalf("past hold: %v, want the check's pass", err)
	}
	if n := p.count(); n != 2 {
		t.Fatalf("pings = %d, want 2", n)
	}
}

// heldProber answers pings and holds each probe until release is closed.
type heldProber struct {
	release chan struct{}
	probing chan struct{} // a probe sends on it as it starts, when there is room
	err     error         // what a probe returns once release is closed
}

func (p *heldProber) Ping(context.Context) error { return nil }

func (p *heldProber) ProbeWrite(ctx context.Context) error {
	select {
	case p.probing <- struct{}{}:
	default:
	}
	select {
	case <-p.release:
		return p.err
	case <-ctx.Done():
		return ctx.Err()
	}
}

// A probe that lands does not clear a write that failed while it ran: the
// failed row is newer than the probe.
func TestGuardedAProbeDoesNotClearAWriteThatFailedWhileItRan(t *testing.T) {
	ctx := context.Background()
	p := &heldProber{release: make(chan struct{}), probing: make(chan struct{}, 1)}
	store := &fakeStore{id: 1, err: errors.New("disk full")}
	g := Guard(store, p, true)
	g.checkWait = time.Minute

	// The failed write starts a check, whose probe waits.
	_, _ = g.Write(ctx, Record{Action: "x"})
	select {
	case <-p.probing:
	case <-time.After(5 * time.Second):
		t.Fatal("no probe started")
	}
	// Another write fails while the probe runs, then the probe lands.
	_, _ = g.Write(ctx, Record{Action: "y"})
	close(p.release)
	settle(t, g)
	if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) || !strings.Contains(err.Error(), "disk full") {
		t.Fatalf("a probe that started before the failed write cleared it: %v", err)
	}
}

// heldStore holds a write of the action "held" until release is closed, then
// stores it; every other write fails with err.
type heldStore struct {
	fakeStore
	release chan struct{}
	writing chan struct{} // the held write sends on it as it starts
}

func (s *heldStore) Write(_ context.Context, rec Record) (int64, error) {
	if rec.Action != "held" {
		return 0, s.err
	}
	s.writing <- struct{}{}
	<-s.release
	return 1, nil
}

// A write that lands after another one failed does not clear that failure: it
// started before the failure. Ready refuses at once, before any check answers.
func TestGuardedAWriteThatLandsLateDoesNotClearAFailureThatCameFirst(t *testing.T) {
	ctx := context.Background()
	p := &heldProber{release: make(chan struct{}), probing: make(chan struct{}, 1)}
	store := &heldStore{
		fakeStore: fakeStore{err: errors.New("insert: connection refused")},
		release:   make(chan struct{}),
		writing:   make(chan struct{}, 1),
	}
	g := Guard(store, p, true)
	g.ttl, g.hold, g.checkWait = time.Minute, time.Minute, time.Minute

	// The first write's row is on its way when the store goes down.
	landed := make(chan error, 1)
	go func() {
		_, err := g.Write(ctx, Record{Action: "held"})
		landed <- err
	}()
	select {
	case <-store.writing:
	case <-time.After(5 * time.Second):
		t.Fatal("the first write did not start")
	}
	// The second write fails; the check it starts waits in its probe.
	if _, err := g.Write(ctx, Record{Action: "k8s.pod.delete"}); err == nil {
		t.Fatal("the second write should fail")
	}
	select {
	case <-p.probing:
	case <-time.After(5 * time.Second):
		t.Fatal("no probe started")
	}
	// The first write lands after the failure.
	close(store.release)
	select {
	case err := <-landed:
		if err != nil {
			t.Fatalf("first write: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the first write did not land")
	}
	if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) || !strings.Contains(err.Error(), "connection refused") {
		t.Fatalf("a write that started before the failure cleared it: %v", err)
	}
	close(p.release)
	settle(t, g)
}

// A probe that fails sets the failure again even when a write landed while it
// ran: the table refused the probe's row after that write.
func TestGuardedAFailedProbeStandsOverAWriteThatLandedWhileItRan(t *testing.T) {
	ctx := context.Background()
	p := &heldProber{release: make(chan struct{}), probing: make(chan struct{}, 1), err: errors.New("probe: disk full")}
	store := &fakeStore{id: 1, err: errors.New("insert: disk full")}
	g := Guard(store, p, true)
	g.ttl, g.hold, g.checkWait = time.Minute, time.Minute, time.Minute

	// The failed write starts a check, whose probe waits.
	_, _ = g.Write(ctx, Record{Action: "x"})
	select {
	case <-p.probing:
	case <-time.After(5 * time.Second):
		t.Fatal("no probe started")
	}
	// A write lands while the probe runs, then the probe fails.
	store.err = nil
	if _, err := g.Write(ctx, Record{Action: "y"}); err != nil {
		t.Fatalf("write: %v", err)
	}
	close(p.release)
	settle(t, g)
	if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) || !strings.Contains(err.Error(), "probe: disk full") {
		t.Fatalf("a failed probe was dropped for a write that landed before it ended: %v", err)
	}
}

// A write that started before a probe failed and lands after it does not
// clear that failure: the table refused the probe's row after the write began.
func TestGuardedAWriteThatStartedBeforeAFailedProbeDoesNotClearIt(t *testing.T) {
	ctx := context.Background()
	p := &heldProber{release: make(chan struct{}), probing: make(chan struct{}, 1), err: errors.New("probe: disk full")}
	store := &heldStore{
		fakeStore: fakeStore{err: errors.New("insert: disk full")},
		release:   make(chan struct{}),
		writing:   make(chan struct{}, 1),
	}
	g := Guard(store, p, true)
	g.ttl, g.hold, g.checkWait = time.Minute, time.Minute, time.Minute

	// A write fails; the check it starts waits in its probe.
	if _, err := g.Write(ctx, Record{Action: "k8s.pod.delete"}); err == nil {
		t.Fatal("the first write should fail")
	}
	select {
	case <-p.probing:
	case <-time.After(5 * time.Second):
		t.Fatal("no probe started")
	}
	// Another write starts and waits in the store, then the probe fails.
	landed := make(chan error, 1)
	go func() {
		_, err := g.Write(ctx, Record{Action: "held"})
		landed <- err
	}()
	select {
	case <-store.writing:
	case <-time.After(5 * time.Second):
		t.Fatal("the held write did not start")
	}
	close(p.release)
	settle(t, g)
	// The held write lands after the failed probe.
	close(store.release)
	select {
	case err := <-landed:
		if err != nil {
			t.Fatalf("held write: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the held write did not land")
	}
	if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) || !strings.Contains(err.Error(), "probe: disk full") {
		t.Fatalf("a write that started before the failed probe cleared it: %v", err)
	}
}

// heldProbingPinger holds pings as heldPinger does and lands every probe.
type heldProbingPinger struct {
	*heldPinger
	probes atomic.Int32
}

func (p *heldProbingPinger) ProbeWrite(context.Context) error {
	p.probes.Add(1)
	return nil
}

// A check that only pings does not clear a write that failed while it ran:
// the Ready waiting for it is refused with the write's error.
func TestGuardedAPingOnlyCheckKeepsAWriteThatFailedWhileItRan(t *testing.T) {
	ctx := context.Background()
	p := &heldProbingPinger{heldPinger: newHeldPinger()}
	store := &fakeStore{id: 1}
	g := Guard(store, p, true)
	g.ttl, g.hold, g.checkWait = time.Minute, time.Minute, time.Minute

	// No write has failed yet, so the check this Ready starts only pings.
	errs := make(chan error, 1)
	go func() { errs <- g.Ready(ctx) }()
	select {
	case <-p.started:
	case <-time.After(5 * time.Second):
		t.Fatal("no check started")
	}
	// A write fails while the ping runs, then the ping passes.
	store.err = errors.New("insert: disk full")
	_, _ = g.Write(ctx, Record{Action: "x"})
	close(p.release)
	select {
	case err := <-errs:
		if !errors.Is(err, ErrUnavailable) || !strings.Contains(err.Error(), "disk full") {
			t.Fatalf("the ping-only check cleared the failed write: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Ready did not answer")
	}
	if n, m := p.calls.Load(), p.probes.Load(); n != 1 || m != 0 {
		t.Fatalf("pings %d probes %d, want 1 and 0: the failed write joined the check under way", n, m)
	}
}

// A Ready whose context ends while it waits for a check is refused with that
// error, and the check goes on: the next Ready takes its answer.
func TestGuardedReadyLeftWaitingIsRefusedAndTheCheckGoesOn(t *testing.T) {
	p := newHeldPinger()
	g := Guard(&fakeStore{id: 1}, p, true)
	g.ttl, g.hold, g.checkWait = time.Minute, time.Minute, time.Minute

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	errs := make(chan error, 1)
	go func() { errs <- g.Ready(ctx) }()
	select {
	case <-p.started:
	case <-time.After(5 * time.Second):
		t.Fatal("no check started")
	}
	cancel()
	select {
	case err := <-errs:
		if !errors.Is(err, ErrUnavailable) || !strings.Contains(err.Error(), context.Canceled.Error()) {
			t.Fatalf("Ready left waiting: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Ready kept waiting after its context ended")
	}
	close(p.release)
	settle(t, g)
	if err := g.Ready(context.Background()); err != nil {
		t.Fatalf("the check went on and passed: %v", err)
	}
	if n := p.calls.Load(); n != 1 {
		t.Fatalf("pings = %d, want 1: the next Ready took the answer of the check that went on", n)
	}
}

// Guard sets the times the documents name: an answer stands 2 s, a failed one is
// refused without waiting for a check for 30 s, a ping and a probe have 2 s each.
func TestGuardSetsTheTimesOfItsChecks(t *testing.T) {
	g := Guard(&fakeStore{}, &fakePinger{}, true)
	if g.ttl != 2*time.Second || g.hold != 30*time.Second || g.checkWait != 2*time.Second {
		t.Fatalf("ttl %v hold %v checkWait %v, want 2s 30s 2s", g.ttl, g.hold, g.checkWait)
	}
}

// A write whose caller left and that ended past its grace is a failed answer as
// any failed write is: Ready refuses at once with the grace's end, and the check
// it starts runs although the caller's context is cancelled.
func TestGuardedAWriteEndedByItsGraceIsAFailedAnswerAndItsCheckRuns(t *testing.T) {
	p := &heldProber{release: make(chan struct{}), probing: make(chan struct{}, 1)}
	store := &ctxStore{block: true, started: make(chan struct{})}
	g := Guard(store, p, true)
	g.ttl, g.hold, g.checkWait = time.Minute, time.Minute, time.Minute
	g.writeGrace = 50 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		<-store.started
		cancel()
	}()

	if _, err := g.Write(ctx, Record{Action: "helm.release.upgrade"}); !errors.Is(err, errWriteGraceOver) {
		t.Fatalf("err = %v, want the grace's end", err)
	}
	select {
	case <-p.probing:
	case <-time.After(5 * time.Second):
		t.Fatal("no probe started")
	}
	if err := g.Ready(context.Background()); !errors.Is(err, ErrUnavailable) || !strings.Contains(err.Error(), "past its grace") {
		t.Fatalf("after the write its grace ended: %v", err)
	}
	close(p.release)
	settle(t, g)
	if err := g.Ready(context.Background()); err != nil {
		t.Fatalf("after the check's probe landed: %v", err)
	}
}

// heldCtxStore is heldStore whose held write is refused on an ended context, as
// the Postgres store's is.
type heldCtxStore struct{ heldStore }

func (s *heldCtxStore) Write(ctx context.Context, rec Record) (int64, error) {
	id, err := s.heldStore.Write(ctx, rec)
	if err == nil && ctx.Err() != nil {
		return 0, fmt.Errorf("audit insert: %w", ctx.Err())
	}
	return id, err
}

// A write that goes on after its caller left lands its row, and clears no write
// that failed while it ran, as a write whose caller stayed does not.
func TestGuardedAWriteThatLandsAfterItsCallerLeftDoesNotClearAFailureThatCameFirst(t *testing.T) {
	p := &heldProber{release: make(chan struct{}), probing: make(chan struct{}, 1)}
	store := &heldCtxStore{heldStore{
		fakeStore: fakeStore{err: errors.New("insert: connection refused")},
		release:   make(chan struct{}),
		writing:   make(chan struct{}, 1),
	}}
	g := Guard(store, p, true)
	g.ttl, g.hold, g.checkWait, g.writeGrace = time.Minute, time.Minute, time.Minute, time.Minute

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	landed := make(chan error, 1)
	go func() {
		_, err := g.Write(ctx, Record{Action: "held"})
		landed <- err
	}()
	select {
	case <-store.writing:
	case <-time.After(5 * time.Second):
		t.Fatal("the first write did not start")
	}
	cancel() // its caller left
	if _, err := g.Write(context.Background(), Record{Action: "k8s.pod.delete"}); err == nil {
		t.Fatal("the second write should fail")
	}
	select {
	case <-p.probing:
	case <-time.After(5 * time.Second):
		t.Fatal("no probe started")
	}
	close(store.release)
	select {
	case err := <-landed:
		if err != nil {
			t.Fatalf("the write whose caller left: %v, want its row", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the first write did not land")
	}
	if err := g.Ready(context.Background()); !errors.Is(err, ErrUnavailable) || !strings.Contains(err.Error(), "connection refused") {
		t.Fatalf("a write that started before the failure cleared it: %v", err)
	}
	if n := g.Status(context.Background()).WriteFailures; n != 1 {
		t.Fatalf("write failures = %d, want 1", n)
	}
	close(p.release)
	settle(t, g)
}

// rowError is the refusal of a row for its text, as PostgresStore.Write wraps
// what PostgreSQL answers.
func rowError(code string) error {
	return fmt.Errorf("audit insert: %w", &pgconn.PgError{Code: code, Message: "refused"})
}

func TestRefusedForItsTextIsADataExceptionOrAValuePastALimit(t *testing.T) {
	for code, want := range map[string]bool{
		"22021": true, "22P05": true, "22P02": true, "22001": true, "22000": true, "54000": true, "54001": true,
		"2200H": false, "22003": false, "23502": false, "23514": false, "42501": false, "42P01": false, "53100": false,
		"55P03": false, "57014": false, "57P01": false, "08006": false, "P0001": false,
	} {
		if got := refusedForItsText(rowError(code)); got != want {
			t.Errorf("SQLSTATE %s: refusedForItsText = %v, want %v", code, got, want)
		}
	}
	for _, err := range []error{nil, errors.New("connection refused"), errors.New("22021"), context.DeadlineExceeded, errWriteGraceOver} {
		if refusedForItsText(err) {
			t.Errorf("%v: not an answer of PostgreSQL's", err)
		}
	}
}

// A row PostgreSQL refuses for its text is counted, and the next action is
// not refused for it: its Ready waits for a check that probes a write, which
// the table takes.
func TestGuardedARowRefusedForItsTextDoesNotRefuseTheNextAction(t *testing.T) {
	ctx := context.Background()
	p := &probingPinger{}
	g := Guard(&fakeStore{err: rowError("22021")}, p, true)
	g.ttl = time.Minute
	if err := g.Ready(ctx); err != nil || p.probeCount() != 0 {
		t.Fatalf("healthy: %v probes %d", err, p.probeCount())
	}
	for row := 1; row <= 2; row++ {
		if _, err := g.Write(ctx, Record{Action: "user.login.failed"}); err == nil {
			t.Fatal("the row should be refused")
		}
		for i := 0; i < 2; i++ { // the second within ttl of the probe: no check
			if err := g.Ready(ctx); err != nil || p.probeCount() != row {
				t.Fatalf("row %d, Ready %d: %v probes %d, want a pass and %d probes", row, i, err, p.probeCount(), row)
			}
		}
	}
	if st := g.Status(ctx); st.WriteFailures != 2 || !strings.Contains(g.LastFailure(), "22021") {
		t.Fatalf("status = %+v, want both rows counted", st)
	}
}

// steppedProber answers pings; a probe sends on probing as it starts and
// returns the next answer sent on next.
type steppedProber struct {
	probing chan struct{}
	next    chan error
}

func newSteppedProber() *steppedProber {
	return &steppedProber{probing: make(chan struct{}, 8), next: make(chan error)}
}

func (p *steppedProber) Ping(context.Context) error { return nil }

func (p *steppedProber) ProbeWrite(ctx context.Context) error {
	p.probing <- struct{}{}
	select {
	case err := <-p.next:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

// answer waits for the next probe to start and answers it.
func (p *steppedProber) answer(t *testing.T, err error) {
	t.Helper()
	select {
	case <-p.probing:
	case <-time.After(5 * time.Second):
		t.Fatal("no probe started")
	}
	p.next <- err
}

func readyOf(t *testing.T, ready chan error) error {
	t.Helper()
	select {
	case err := <-ready:
		return err
	case <-time.After(5 * time.Second):
		t.Fatal("Ready did not answer")
		return nil
	}
}

// Two rows refused for their text, the second while the check the first
// asked for runs: the check's pass stands for the Ready called before the
// second row, and the one called after it waits for a check that begins after
// it. Neither is refused, and ttl does not pass in between.
func TestGuardedARowRefusedWhileACheckRunsDoesNotRefuse(t *testing.T) {
	ctx := context.Background()
	p := newSteppedProber()
	g := Guard(&fakeStore{err: rowError("22021")}, p, true)
	g.ttl, g.hold, g.checkWait = time.Minute, time.Minute, time.Minute
	first, second := make(chan error, 1), make(chan error, 1)

	_, _ = g.Write(ctx, Record{Action: "user.login.failed"})
	go func() { first <- g.Ready(ctx) }()
	select {
	case <-p.probing: // the check the first row asked for is in its probe
	case <-time.After(5 * time.Second):
		t.Fatal("no probe started")
	}
	_, _ = g.Write(ctx, Record{Action: "user.login.failed"})
	go func() { second <- g.Ready(ctx) }()
	time.Sleep(50 * time.Millisecond) // so that it joins the check under way; begun later it starts the next one
	p.next <- nil
	if err := readyOf(t, first); err != nil {
		t.Fatalf("called before the second row: %v", err)
	}
	p.answer(t, nil)
	if err := readyOf(t, second); err != nil {
		t.Fatalf("called after the second row: %v", err)
	}
	if n := g.Status(ctx).WriteFailures; n != 2 {
		t.Fatalf("write failures = %d, want 2", n)
	}
}

// The same two rows, and the table stops taking rows after the first check's
// probe landed: that pass does not answer for the row refused while it ran.
func TestGuardedACheckThatBeganBeforeARefusedRowDoesNotAnswerForIt(t *testing.T) {
	ctx := context.Background()
	p := newSteppedProber()
	g := Guard(&fakeStore{err: rowError("22021")}, p, true)
	g.ttl, g.hold, g.checkWait = time.Minute, time.Minute, time.Minute
	first, second := make(chan error, 1), make(chan error, 1)

	_, _ = g.Write(ctx, Record{Action: "user.login.failed"})
	go func() { first <- g.Ready(ctx) }()
	select {
	case <-p.probing:
	case <-time.After(5 * time.Second):
		t.Fatal("no probe started")
	}
	_, _ = g.Write(ctx, Record{Action: "user.login.failed"})
	p.next <- nil
	if err := readyOf(t, first); err != nil {
		t.Fatalf("called before the second row: %v", err)
	}
	go func() { second <- g.Ready(ctx) }()
	p.answer(t, errors.New("disk full"))
	if err := readyOf(t, second); !errors.Is(err, ErrUnavailable) || !strings.Contains(err.Error(), "disk full") {
		t.Fatalf("called after the second row: %v, want the later probe's refusal", err)
	}
	if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) || !strings.Contains(err.Error(), "disk full") {
		t.Fatalf("a failed probe is a failed answer: %v", err)
	}
}

// A table that refuses every row as one refused for its text (a column made too
// short) is down: the probe the refused row asks for is refused too,
// and from then on Ready refuses at once.
func TestGuardedATableThatRefusesEveryRowForItsTextIsDown(t *testing.T) {
	ctx := context.Background()
	p := &probingPinger{probeErr: rowError("22001")}
	g := Guard(&fakeStore{err: rowError("22001")}, p, true)
	g.ttl = time.Minute
	if err := g.Ready(ctx); err != nil {
		t.Fatalf("no row refused yet: %v", err)
	}
	_, _ = g.Write(ctx, Record{Action: "k8s.pod.delete"})
	for i := 0; i < 3; i++ {
		if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) || !strings.Contains(err.Error(), "22001") {
			t.Fatalf("Ready %d: %v, want the probe's refusal", i, err)
		}
	}
	if p.probeCount() != 1 {
		t.Fatalf("probes = %d, want 1: the others refused at once", p.probeCount())
	}
}

// A write that began after a refused row and landed shows the table takes rows,
// so no probe is asked for it; one that began before it does not.
func TestGuardedAWriteThatLandsAfterARefusedRowAnswersForIt(t *testing.T) {
	ctx := context.Background()
	p := &probingPinger{}
	store := &fakeStore{err: rowError("22021")}
	g := Guard(store, p, true)
	g.ttl = time.Minute
	_, _ = g.Write(ctx, Record{Action: "user.login.failed"})
	store.err = nil
	if _, err := g.Write(ctx, Record{Action: "user.login"}); err != nil {
		t.Fatal(err)
	}
	if err := g.Ready(ctx); err != nil || p.probeCount() != 0 {
		t.Fatalf("a row landed since: %v probes %d, want no probe", err, p.probeCount())
	}

	p = &probingPinger{}
	held := &heldStore{fakeStore: fakeStore{err: rowError("22021")}, release: make(chan struct{}), writing: make(chan struct{}, 1)}
	g = Guard(held, p, true)
	g.ttl = time.Minute
	landed := make(chan error, 1)
	go func() {
		_, err := g.Write(ctx, Record{Action: "held"})
		landed <- err
	}()
	select {
	case <-held.writing:
	case <-time.After(5 * time.Second):
		t.Fatal("the held write did not start")
	}
	_, _ = g.Write(ctx, Record{Action: "user.login.failed"})
	close(held.release)
	if err := readyOf(t, landed); err != nil {
		t.Fatalf("the held write: %v", err)
	}
	if err := g.Ready(ctx); err != nil || p.probeCount() != 1 {
		t.Fatalf("the row that landed began before: %v probes %d, want one probe", err, p.probeCount())
	}
}

// Without a probe to ask, a row refused for its text leaves the next Ready
// answered as it was.
func TestGuardedWithoutAProberARefusedRowChangesNoAnswer(t *testing.T) {
	ctx := context.Background()
	p := &fakePinger{}
	g := Guard(&fakeStore{err: rowError("22021")}, p, true)
	for i := 0; i < 2; i++ {
		_, _ = g.Write(ctx, Record{Action: "user.login.failed"})
		if err := g.Ready(ctx); err != nil || p.count() != 1 {
			t.Fatalf("after a refused row: %v pings %d", err, p.count())
		}
	}
	if n := g.Status(ctx).WriteFailures; n != 2 {
		t.Fatalf("write failures = %d, want 2", n)
	}
}

// What every row gets once the ids have run out is a failed write: Ready
// refuses at once.
func TestGuardedATableWhoseIdsRanOutIsDownAtOnce(t *testing.T) {
	ctx := context.Background()
	for _, code := range []string{"2200H", "22003"} {
		p := newSteppedProber()
		g := Guard(&fakeStore{err: rowError(code)}, p, true)
		g.ttl, g.hold, g.checkWait = time.Minute, time.Minute, time.Minute
		_, _ = g.Write(ctx, Record{Action: "k8s.pod.delete"})
		if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) || !strings.Contains(err.Error(), code) {
			t.Fatalf("%s: %v, want a refusal at once", code, err)
		}
		p.answer(t, nil)
		settle(t, g)
	}
}

// pastDeadline is a request's context whose time has run out, its caller there or gone.
func pastDeadline(t *testing.T, left bool) context.Context {
	t.Helper()
	ctx, cancel := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
	if left {
		cancel()
	} else {
		t.Cleanup(cancel)
	}
	return ctx
}

// A write begun past its caller's deadline does not reach the store: its row is
// counted and refuses no one, and the next Ready waits for a check that probes
// a write, which the table takes.
func TestGuardedAWriteBegunPastItsCallersDeadlineRefusesNobody(t *testing.T) {
	pg, pool := startFakePG(t)
	store := NewPostgresStore(pool, ServiceAuth)
	g := Guard(store, store, true)
	g.ttl = time.Minute
	ctx := context.Background()
	if err := g.Ready(ctx); err != nil {
		t.Fatal(err)
	}
	for n, left := range []bool{false, true} {
		if _, err := g.Write(pastDeadline(t, left), Record{Action: "admin.user.create"}); !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("err = %v, want the caller's deadline", err)
		}
		for i := 0; i < 2; i++ { // the second within ttl of the probe: no check
			if err := g.Ready(ctx); err != nil || brokenOf(t, g) {
				t.Fatalf("write %d, Ready %d: %v, broken %v", n, i, err, brokenOf(t, g))
			}
			if rows, probes := pg.count(); rows != 0 || probes != n+1 {
				t.Fatalf("write %d, Ready %d: rows %d probes %d, want none and %d", n, i, rows, probes, n+1)
			}
		}
	}
	if st := g.Status(ctx); st.WriteFailures != 2 || !strings.Contains(g.LastFailure(), "deadline") {
		t.Fatalf("status = %+v, want both rows counted", st)
	}
}

// The same write while the table takes no row: the probe it asks for is refused,
// and from then on Ready refuses at once.
func TestGuardedATableThatTakesNoRowIsSeenAfterAWriteBegunPastItsCallersDeadline(t *testing.T) {
	pg, pool := startFakePG(t)
	store := NewPostgresStore(pool, ServiceAuth)
	g := Guard(store, store, true)
	g.ttl, g.hold = time.Minute, time.Minute
	ctx := context.Background()
	if err := g.Ready(ctx); err != nil {
		t.Fatal(err)
	}
	pg.refuseEveryRow("53100")
	_, _ = g.Write(pastDeadline(t, false), Record{Action: "admin.user.create"})
	for i := 0; i < 2; i++ {
		if err := g.Ready(ctx); !errors.Is(err, ErrUnavailable) || !strings.Contains(err.Error(), "53100") {
			t.Fatalf("Ready %d: %v, want the probe's refusal", i, err)
		}
	}
}

// A write begun in time that its caller's deadline ends may have met a slow
// store: it is a failed answer, refused at once, as are one begun after its
// caller left that its grace ends and one begun past the deadline that the
// store answered.
func TestGuardedAWriteItsCallersDeadlineEndsIsAFailedAnswer(t *testing.T) {
	inTime := func(t *testing.T) context.Context {
		ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
		t.Cleanup(cancel)
		return ctx
	}
	left := func(*testing.T) context.Context {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		return ctx
	}
	past := func(t *testing.T) context.Context { return pastDeadline(t, false) }
	for name, w := range map[string]struct {
		ctx   func(*testing.T) context.Context
		store Store
		want  string
	}{
		"begun in time":                    {inTime, &ctxStore{block: true}, "audit insert: context deadline exceeded"},
		"begun after its caller left":      {left, &ctxStore{block: true}, errWriteGraceOver.Error()},
		"begun past it, the store answers": {past, &fakeStore{err: errors.New("disk full")}, "disk full"},
	} {
		t.Run(name, func(t *testing.T) {
			p := &heldProber{release: make(chan struct{}), probing: make(chan struct{}, 1)}
			g := Guard(w.store, p, true)
			g.ttl, g.hold, g.checkWait, g.writeGrace = time.Minute, time.Minute, time.Minute, 50*time.Millisecond
			if _, err := g.Write(w.ctx(t), Record{Action: "k8s.node.drain"}); err == nil {
				t.Fatal("stored")
			}
			ready := make(chan error, 1)
			go func() { ready <- g.Ready(context.Background()) }()
			if err := readyOf(t, ready); !errors.Is(err, ErrUnavailable) || !strings.Contains(err.Error(), w.want) {
				t.Fatalf("%v, want a refusal at once for %q", err, w.want)
			}
			close(p.release)
			settle(t, g)
		})
	}
}

// Without a probe to ask, a write begun past its caller's deadline leaves the
// next Ready answered as it was.
func TestGuardedWithoutAProberAWriteBegunPastItsCallersDeadlineChangesNoAnswer(t *testing.T) {
	ctx := context.Background()
	p := &fakePinger{}
	g := Guard(&ctxStore{}, p, true)
	for i := 0; i < 2; i++ {
		_, _ = g.Write(pastDeadline(t, false), Record{Action: "admin.user.create"})
		if err := g.Ready(ctx); err != nil || p.count() != 1 {
			t.Fatalf("after a write past its caller's deadline: %v pings %d", err, p.count())
		}
	}
	if n := g.Status(ctx).WriteFailures; n != 2 {
		t.Fatalf("write failures = %d, want 2", n)
	}
}
