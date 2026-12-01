package ws

import (
	"context"
	"log/slog"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/audit"
)

// The audit rows of the shared live lists (docs/audit-log-plan.md §5-2): a list joining, cut because its person's
// answer was no longer allowed, or handed back to a watch of its own for another reason. A question asked again that
// stays allowed leaves none.
const (
	actionShareJoin     = "k8s.livelist.share_join"
	actionShareCut      = "k8s.livelist.share_cut"
	actionShareHandover = "k8s.livelist.share_handover"
)

const (
	// sharedRowsQueued is how many rows of lists that left a hub wait for the replica's writer, every hub together: past
	// it a row is counted and dropped, so a hub never waits on the store with its lists' lock held. It is above the
	// server's default limit of live lists (2 000), so the switch turned off for every list drops none.
	sharedRowsQueued = 2048
	// sharedRowWait bounds one row's write.
	sharedRowWait = 5 * time.Second
	// rowsDroppedLogEvery bounds the log line of rows dropped.
	rowsDroppedLogEvery = 10 * time.Second
)

// sharedPod names this replica in the rows of lists joining.
var sharedPod, _ = os.Hostname()

// ShareBase is the audit record a socket's shared lists start from: its address, user agent and actor.
func ShareBase(rec audit.Record, userID, email string) audit.Record {
	rec.Service = audit.ServiceK8s
	rec.ActorUserID, rec.ActorEmail = userID, email
	return rec
}

// joinRow writes the row of a list about to join a hub. False — the store is not ready or did not take it — leaves
// the list to a watch as its person, as with the sharing off.
func (m *Multiplexer) joinRow(ctx context.Context, base audit.Record, req RequestMessage, until time.Time) bool {
	w := m.Shared.Audit
	if w == nil {
		return true
	}
	if rd, ok := w.(audit.Readier); ok {
		if err := rd.Ready(ctx); err != nil {
			return false
		}
	}
	rec := base
	rec.Action = actionShareJoin
	rec.Result = audit.ResultSuccess
	rec.After = audit.MustJSON(map[string]any{
		"kind": base.TargetID, "path": req.Path, "answers": map[string]bool{"list": true, "watch": true},
		"answer_until": until.UTC().Format(time.RFC3339), "pod": sharedPod,
	})
	wctx, cancel := context.WithTimeout(ctx, sharedRowWait)
	defer cancel()
	if _, err := w.Write(wctx, rec); err != nil {
		slog.Warn("shared live lists: the join's audit row was not stored; the list watches as its person", "err", err)
		return false
	}
	return true
}

// sharedRowQueue holds the rows of lists that left a hub, every hub of the replica together, for w, up to max of them
// waiting or being written. It holds memory and a goroutine only while rows wait: its writer starts with the first row
// and ends when none is left.
type sharedRowQueue struct {
	max     int
	w       audit.Writer
	mu      sync.Mutex
	rows    []audit.Record
	writing int  // rows taken by the writer and not written yet
	running bool // the writer's goroutine is on
}

func newSharedRowQueue(max int, w audit.Writer) *sharedRowQueue {
	return &sharedRowQueue{max: max, w: w}
}

// put adds rec unless max rows wait or are being written, and says whether it did; it starts the writer when none runs.
func (q *sharedRowQueue) put(rec audit.Record) bool {
	q.mu.Lock()
	if len(q.rows)+q.writing >= q.max {
		q.mu.Unlock()
		return false
	}
	q.rows = append(q.rows, rec)
	start := !q.running
	q.running = true
	q.mu.Unlock()
	if start {
		go q.write()
	}
	return true
}

// write writes the queued rows one at a time, up to sharedRowWait each, until none is left.
func (q *sharedRowQueue) write() {
	for {
		q.mu.Lock()
		rows := q.rows
		q.rows = nil
		q.writing = len(rows)
		if len(rows) == 0 {
			q.running = false
			q.mu.Unlock()
			return
		}
		q.mu.Unlock()
		for _, rec := range rows {
			ctx, cancel := context.WithTimeout(context.Background(), sharedRowWait)
			if _, err := q.w.Write(ctx, rec); err != nil {
				slog.Warn("shared live lists: an audit row was not stored", "action", rec.Action, "err", err)
			}
			cancel()
			q.mu.Lock()
			q.writing--
			q.mu.Unlock()
		}
	}
}

// waiting is how many rows wait or are being written, and whether the writer runs.
func (q *sharedRowQueue) waiting() (rows int, running bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	return len(q.rows) + q.writing, q.running
}

// queueRow puts the row of s leaving for why on the hub's queue, without waiting: share_cut for a refusal,
// share_handover otherwise. The hub's lock is held.
func (h *sharedHub) queueRow(s *sharedSub, why string) {
	if h.rows == nil {
		return
	}
	rec := s.base
	rec.Action = actionShareHandover
	if why == handoverRefused {
		rec.Action = actionShareCut
	}
	rec.Result = audit.ResultSuccess
	rec.After = audit.MustJSON(map[string]any{
		"kind": s.base.TargetID, "path": s.req.Path, "reason": why,
		"last_answer_until": s.until.UTC().Format(time.RFC3339), "from_version": s.cursor != "",
	})
	if !h.rows.put(rec) {
		h.m.sharedMetrics().rowsDropped.Inc()
		h.m.rowsDroppedLog()
	}
}

// rowsDroppedAt is when the last line about dropped rows was written (unix nanoseconds).
var rowsDroppedAt atomic.Int64

func (m *Multiplexer) rowsDroppedLog() {
	now := time.Now().UnixNano()
	last := rowsDroppedAt.Load()
	if now-last < int64(rowsDroppedLogEvery) || !rowsDroppedAt.CompareAndSwap(last, now) {
		return
	}
	slog.Warn("shared live lists: audit rows of lists leaving a hub were dropped, the queue was full", "queue", sharedRowsQueued)
}
