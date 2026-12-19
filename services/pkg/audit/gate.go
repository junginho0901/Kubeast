package audit

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/response"
)

// ErrUnavailable is the error behind every refusal: the audit store cannot
// take a write and the service runs fail-closed (docs/audit-log-plan.md §2 D4).
var ErrUnavailable = errors.New("audit unavailable")

// Pinger reports whether the store can take a write right now.
type Pinger interface {
	Ping(ctx context.Context) error
}

// WriteProber checks that a write would land without keeping a row
// (PostgresStore: an INSERT rolled back). Guarded asks it after a write failed,
// since a store that answers a ping can still refuse rows (a full disk, a lock,
// a trigger).
type WriteProber interface {
	ProbeWrite(ctx context.Context) error
}

// Readier is what handlers ask before an audited action runs.
type Readier interface {
	// Ready returns nil when a record written now would land in the store, or
	// an error wrapping ErrUnavailable when the action must not run.
	Ready(ctx context.Context) error
}

// Checker is asked in place of Readier by a writer that waits for the store to
// come back with a row it owes: an answer kept for requests would put the row
// off, and lose it if the process stops meanwhile.
type Checker interface {
	// CheckReady is Ready from a check it waits for, the one under way or a new one, never from a kept answer.
	CheckReady(ctx context.Context) error
}

// FailClosedEnabled reports AUDIT_FAIL_CLOSED (default true): with the audit
// store unreachable, audited actions are refused with 503 instead of running
// unrecorded. Off restores the log-and-continue behaviour.
func FailClosedEnabled() bool {
	v := strings.ToLower(strings.TrimSpace(os.Getenv("AUDIT_FAIL_CLOSED")))
	return v != "false" && v != "0" && v != "off"
}

// BootWait is how long a service waits at start-up for the audit database
// (AUDIT_DB_WAIT_SEC, default 90) before it gives up and exits.
func BootWait() time.Duration {
	if n, err := strconv.Atoi(strings.TrimSpace(os.Getenv("AUDIT_DB_WAIT_SEC"))); err == nil && n > 0 {
		return time.Duration(n) * time.Second
	}
	return 90 * time.Second
}

// WaitReady pings until the store answers or ctx ends. Every failed attempt
// is logged so a pod stuck here says why.
func WaitReady(ctx context.Context, p Pinger, every time.Duration) error {
	for attempt := 1; ; attempt++ {
		pctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		err := p.Ping(pctx)
		cancel()
		if err == nil {
			return nil
		}
		slog.Warn("audit: database not reachable yet", "attempt", attempt, "error", err)
		select {
		case <-ctx.Done():
			return fmt.Errorf("audit database: %w (last error: %v)", ctx.Err(), err)
		case <-time.After(every):
		}
	}
}

// Status is the audit writer's state as reported on /health, which the gateway answers without a sign-in: it holds
// no text of a failure (a driver's error names the database host, port, user and name). The text is in Guarded.LastFailure
// and the log.
type Status struct {
	Writer        string     `json:"writer"`
	FailClosed    bool       `json:"fail_closed"`
	Ready         bool       `json:"ready"`
	WriteFailures int64      `json:"write_failures"`
	LastErrorAt   *time.Time `json:"last_error_at,omitempty"`
}

// Statuser exposes Status for health endpoints.
type Statuser interface {
	Status(ctx context.Context) Status
}

// WriteGrace is how long a write through Guarded may go on after its caller's context
// is cancelled, from then or the write's start, whichever comes last. While the
// caller stays, the write has the caller's deadline, if any, and the store's limits.
const WriteGrace = 5 * time.Second

// errWriteGraceOver is the cause of a write whose grace (WriteGrace) ran out
// after its caller's context was cancelled.
var errWriteGraceOver = errors.New("audit: write went on past its grace after the caller's context was cancelled")

// Guarded wraps a Store for fail-closed operation: it counts write failures,
// keeps the last one, and answers Ready from a check of the store so handlers
// can refuse to run an action that would go unrecorded. A check pings the
// store; after a failed write it also probes a write (WriteProber) until one
// lands again: the database may answer while the audit table takes no row.
// One check runs at a time, without the lock, and its answer stands for ttl.
// A passed answer older than that is checked again before Ready answers. A
// failed one (a failed write counts as one) is refused at once: past ttl the
// next Ready starts a check in the background and still refuses, until a
// check passes, so while the store is down no request waits for a check's
// deadline. A failed answer older than hold, which no request has had checked
// since, is checked before Ready answers, as a passed one is. A row refused for
// its text (refusedForItsText), or whose write began past its caller's deadline
// and so did not reach the store, is counted but is not a failed answer: one row
// does not refuse the next action, whose Ready waits for a check that probes a
// write after it. With failClosed off, Ready always passes and the wrapper only
// counts.
type Guarded struct {
	Store
	pinger     Pinger
	prober     WriteProber
	failClosed bool
	ttl        time.Duration // how long a check's answer stands
	hold       time.Duration // how long a failed answer is refused without waiting for a check
	checkWait  time.Duration // the deadline of each ping and probe
	writeGrace time.Duration

	mu        sync.Mutex
	checkedAt time.Time // when the last check ended; zero asks for one before the next answer
	lastPing  error
	broken    bool        // a write or a probe failed, and no write or probe started after it has landed
	lastProbe error       // while broken: the failed write, then the last failed probe
	check     *readyCheck // the check under way, nil when none
	rowsSeen  int64       // rowsRefused as the last probe or write that landed began

	failures    atomic.Int64 // failed writes: Status.WriteFailures and the write failures metric
	failSeen    atomic.Int64 // failed writes but for refused rows, and failed probes, raised under the lock
	rowsRefused atomic.Int64 // rows refused for their text or begun past their caller's deadline, raised under the lock
	lastFail    atomic.Pointer[writeFailure]
}

// readyCheck is one check of the store under way; every Ready that waits for
// it gets its answer.
type readyCheck struct {
	done chan struct{}
	rows int64 // rowsRefused as it began
	err  error // why the store is not ready, set before done is closed
}

type writeFailure struct {
	at  time.Time
	err string
}

// Guard wraps store; pinger is normally the same PostgresStore. A nil pinger
// means Ready only reflects the fail-closed switch (never pings).
func Guard(store Store, pinger Pinger, failClosed bool) *Guarded {
	g := &Guarded{
		Store:      store,
		pinger:     pinger,
		failClosed: failClosed,
		ttl:        2 * time.Second,
		hold:       30 * time.Second,
		checkWait:  2 * time.Second,
		writeGrace: WriteGrace,
	}
	g.prober, _ = pinger.(WriteProber)
	return g
}

// Write persists through the inner Store, counting and logging failures. With
// a WriteProber a failure is a failed answer from then on: Ready refuses at
// once, and a check (a ping, then a probe write) starts in the background,
// until a check passes or a write that started after the last failed write or
// probe lands. A row refused for its text, or whose write began past ctx's
// deadline, is not such a failure: the next Ready waits for a check that probes
// after it. Without a WriteProber, the next Ready pings again after a failure.
// The write keeps ctx's values and deadline but not its cancellation: a request
// whose client went away after its change ran (net/http cancels the request's
// context when the connection closes) still gets its row, the write going on at
// most writeGrace from ctx's cancellation or its own start, whichever comes
// last. A step of a shutdown keeps its deadline.
func (g *Guarded) Write(ctx context.Context, rec Record) (int64, error) {
	wctx, cancel := writeContext(ctx, g.writeGrace)
	defer cancel()
	late := errors.Is(wctx.Err(), context.DeadlineExceeded) // the pool answers it before it takes a connection
	seenBefore, rowsBefore := g.failSeen.Load(), g.rowsRefused.Load()
	id, err := g.Store.Write(wctx, rec)
	if err != nil && errors.Is(context.Cause(wctx), errWriteGraceOver) {
		err = fmt.Errorf("%w: %w", errWriteGraceOver, err)
	}
	g.mu.Lock()
	switch {
	case refusedForItsText(err) || late && errors.Is(err, context.DeadlineExceeded):
		g.failures.Add(1)
		if g.prober != nil { // else there is no probe to ask, and the next Ready is answered as it was
			g.rowsRefused.Add(1)
		}
	case err != nil:
		g.failures.Add(1)
		g.failSeen.Add(1) // under the lock: a write or check compares it to see a failure that came while it ran
		g.broken, g.lastProbe = true, err
		switch {
		case g.prober == nil:
			g.checkedAt = time.Time{}
		case g.failClosed:
			g.checkedAt = time.Now()
			g.startCheckLocked(ctx)
		}
	case g.failSeen.Load() == seenBefore:
		g.broken = false // no write or probe failed while this one ran
		g.rowsSeen = max(g.rowsSeen, rowsBefore)
	}
	g.mu.Unlock()
	if err != nil {
		g.lastFail.Store(&writeFailure{at: time.Now(), err: err.Error()})
		msg := "audit: write failed"
		if refusedForItsText(err) {
			msg = "audit: row refused for its text"
		}
		slog.ErrorContext(ctx, msg, "action", rec.Action, "error", err)
	}
	return id, err
}

// writeContext is ctx without its cancellation: it keeps ctx's values and
// deadline and ends grace after ctx is cancelled, or after this call if it
// already is (WriteGrace when grace is 0 or less, as in a Guarded made without
// Guard). A ctx ended by its deadline ends it at that deadline, which it holds
// as its own. The CancelFunc stops the AfterFunc and cancels both contexts.
func writeContext(ctx context.Context, grace time.Duration) (context.Context, context.CancelFunc) {
	if grace <= 0 {
		grace = WriteGrace
	}
	base, cancelBase := context.WithoutCancel(ctx), context.CancelFunc(func() {})
	if d, ok := ctx.Deadline(); ok {
		base, cancelBase = context.WithDeadline(base, d)
	}
	wctx, end := context.WithCancelCause(base)
	stop := context.AfterFunc(ctx, func() {
		t := time.NewTimer(grace)
		defer t.Stop()
		select {
		case <-t.C:
			end(errWriteGraceOver)
		case <-wctx.Done():
		}
	})
	return wctx, func() {
		stop()
		end(nil)
		cancelBase()
	}
}

// Ready implements Readier. A pass holds for the rows refused before Ready was
// called: a check that began before the last of them is followed by one more.
func (g *Guarded) Ready(ctx context.Context) error {
	if !g.failClosed || g.pinger == nil {
		return nil
	}
	for refused := g.rowsRefused.Load(); ; {
		g.mu.Lock()
		age, down := time.Since(g.checkedAt), g.downLocked()
		switch {
		case down != nil && age < g.hold:
			if age >= g.ttl {
				g.startCheckLocked(ctx)
			}
			g.mu.Unlock()
			return fmt.Errorf("%w: %v", ErrUnavailable, down)
		case down == nil && age < g.ttl && g.rowsSeen >= refused:
			g.mu.Unlock()
			return nil
		}
		c := g.startCheckLocked(ctx)
		g.mu.Unlock()
		select {
		case <-c.done:
		case <-ctx.Done():
			return fmt.Errorf("%w: %v", ErrUnavailable, ctx.Err())
		}
		if c.err != nil {
			return fmt.Errorf("%w: %v", ErrUnavailable, c.err)
		}
		if c.rows >= refused {
			return nil
		}
	}
}

// downLocked is why the store is not ready by the last check and the writes
// since, or nil.
func (g *Guarded) downLocked() error {
	if g.lastPing != nil {
		return g.lastPing
	}
	if g.broken && g.prober != nil {
		return g.lastProbe
	}
	return nil
}

// startCheckLocked returns the check under way, starting one when there is
// none. The check outlives the request that started it.
func (g *Guarded) startCheckLocked(ctx context.Context) *readyCheck {
	if g.check == nil {
		g.check = &readyCheck{done: make(chan struct{}), rows: g.rowsRefused.Load()}
		probe := g.prober != nil && (g.broken || g.check.rows > g.rowsSeen)
		go g.runCheck(context.WithoutCancel(ctx), g.check, probe, g.failSeen.Load())
	}
	return g.check
}

// runCheck pings, and probes a write when asked, without the lock, then keeps
// the answer. A probe that landed clears broken only when failSeen did not
// move while it ran (no write failed); one that failed raises failSeen and
// sets broken, even over a write that landed meanwhile.
func (g *Guarded) runCheck(ctx context.Context, c *readyCheck, probe bool, seen int64) {
	pctx, cancel := context.WithTimeout(ctx, g.checkWait)
	pingErr := g.pinger.Ping(pctx)
	cancel()
	probed := probe && pingErr == nil
	var probeErr error
	if probed {
		pctx, cancel = context.WithTimeout(ctx, g.checkWait)
		probeErr = g.prober.ProbeWrite(pctx)
		cancel()
	}
	g.mu.Lock()
	g.checkedAt, g.lastPing = time.Now(), pingErr
	if probed {
		if probeErr != nil {
			g.failSeen.Add(1)
			g.broken, g.lastProbe = true, probeErr
		} else if g.failSeen.Load() == seen {
			g.broken = false
			g.rowsSeen = max(g.rowsSeen, c.rows)
		}
	}
	c.err = g.downLocked()
	g.check = nil
	g.mu.Unlock()
	close(c.done)
}

// CheckReady implements Checker: whatever answer is kept, the store is asked
// (the check under way, or one it starts), and Ready keeps what it answers.
func (g *Guarded) CheckReady(ctx context.Context) error {
	g.mu.Lock()
	g.checkedAt = time.Time{}
	g.mu.Unlock()
	return g.Ready(ctx)
}

// FailClosed reports the switch the wrapper was built with.
func (g *Guarded) FailClosed() bool { return g.failClosed }

// Status implements Statuser.
func (g *Guarded) Status(ctx context.Context) Status {
	st := Status{Writer: "postgres", FailClosed: g.failClosed, WriteFailures: g.failures.Load()}
	if g.pinger != nil {
		pctx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
		st.Ready = g.pinger.Ping(pctx) == nil
		cancel()
	} else {
		st.Ready = true
	}
	if f := g.lastFail.Load(); f != nil {
		at := f.at
		st.LastErrorAt = &at
	}
	return st
}

// LastFailure is the text of the last failed write, "" before one. It is for the server's own use (logs, tests): never
// put it in an answer.
func (g *Guarded) LastFailure() string {
	if f := g.lastFail.Load(); f != nil {
		return f.err
	}
	return ""
}

// RequireWritable is middleware for the mutation routes: when the store is not
// ready, every request that is not GET/HEAD/OPTIONS (and not on a skip path)
// is answered 503 {"detail":"audit unavailable"} before the handler runs; the
// reason (which names the database host) goes to the log only. Audited GET
// paths (Secret reveal, logs, exec, kubeconfig) check Ready in their handlers
// instead, since only some of their calls are sensitive.
func RequireWritable(rd Readier, skipPaths ...string) func(http.Handler) http.Handler {
	skip := make(map[string]bool, len(skipPaths))
	for _, p := range skipPaths {
		skip[p] = true
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.Method {
			case http.MethodGet, http.MethodHead, http.MethodOptions:
				next.ServeHTTP(w, r)
				return
			}
			if skip[r.URL.Path] {
				next.ServeHTTP(w, r)
				return
			}
			if err := rd.Ready(r.Context()); err != nil {
				slog.WarnContext(r.Context(), "audit: refusing unrecorded action", "method", r.Method, "path", r.URL.Path, "error", err)
				response.Error(w, http.StatusServiceUnavailable, ErrUnavailable.Error())
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
