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
	// sharedRowsQueued is how many rows of lists that left a hub wait for its writer: past it a row is counted and
	// dropped, so a hub never waits on the store with its lists' lock held.
	sharedRowsQueued = 1024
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

// sharedRowQueue holds the rows of lists that left a hub for its writer, up to max of them. It holds memory only while
// rows wait: a cluster has a hub per kind, and a queue made at its full size would hold some 300 KiB each.
type sharedRowQueue struct {
	max  int
	wake chan struct{}
	mu   sync.Mutex
	rows []audit.Record
}

func newSharedRowQueue(max int) *sharedRowQueue {
	return &sharedRowQueue{max: max, wake: make(chan struct{}, 1)}
}

// put adds rec unless max rows wait, and says whether it did.
func (q *sharedRowQueue) put(rec audit.Record) bool {
	q.mu.Lock()
	if len(q.rows) >= q.max {
		q.mu.Unlock()
		return false
	}
	q.rows = append(q.rows, rec)
	q.mu.Unlock()
	select {
	case q.wake <- struct{}{}:
	default:
	}
	return true
}

// take is the rows waiting, which leave the queue.
func (q *sharedRowQueue) take() []audit.Record {
	q.mu.Lock()
	defer q.mu.Unlock()
	rows := q.rows
	q.rows = nil
	return rows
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

// writeRows writes the hub's queued rows one at a time until the hub ends and its queue is empty.
func (h *sharedHub) writeRows(w audit.Writer) {
	write := func(rec audit.Record) {
		ctx, cancel := context.WithTimeout(context.Background(), sharedRowWait)
		defer cancel()
		if _, err := w.Write(ctx, rec); err != nil {
			slog.Warn("shared live lists: an audit row was not stored", "action", rec.Action, "err", err)
		}
	}
	for {
		select {
		case <-h.rows.wake:
			for _, rec := range h.rows.take() {
				write(rec)
			}
		case <-h.done:
			// every row of the hub's lists was queued before it ended
			for _, rec := range h.rows.take() {
				write(rec)
			}
			return
		}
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
