package ws

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/testutil"
	"k8s.io/apimachinery/pkg/watch"
)

// rowRecorder keeps the audit rows written to it; err fails every write.
type rowRecorder struct {
	mu   sync.Mutex
	rows []audit.Record
	err  error
}

func (r *rowRecorder) Write(_ context.Context, rec audit.Record) (int64, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.err != nil {
		return 0, r.err
	}
	r.rows = append(r.rows, rec)
	return int64(len(r.rows)), nil
}

func (r *rowRecorder) actions() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]string, len(r.rows))
	for i, rec := range r.rows {
		out[i] = rec.Action
	}
	return out
}

func (r *rowRecorder) row(i int) audit.Record {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.rows[i]
}

// notReady is a store that says it cannot take a row now (audit.Readier).
type notReady struct{ rowRecorder }

func (n *notReady) Ready(context.Context) error { return audit.ErrUnavailable }

func after(t *testing.T, rec audit.Record) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(rec.After, &m); err != nil {
		t.Fatal(err)
	}
	return m
}

// TestASharedListLeavesARowWhenItJoinsAndWhenItLeaves, and the counters move with it: the join's row before its first
// event, a switch turned off a share_handover, a refusal a share_cut, from the version each list had.
func TestASharedListLeavesARowWhenItJoinsAndWhenItLeaves(t *testing.T) {
	r := newSharedRig(t, true)
	rows := &rowRecorder{}
	r.m.Shared.Audit = rows
	r.m.sharedCount = newSharedMetrics()
	c := r.m.sharedCount
	conn := nodeList(t, r)
	if f := nextFrame(t, conn); f.Type != "RESYNC" {
		t.Fatalf("first frame %s", f.Type)
	}
	if got := rows.actions(); len(got) != 1 || got[0] != actionShareJoin {
		t.Fatalf("rows %v, want the join's", got)
	}
	join := rows.row(0)
	a := after(t, join)
	if join.Cluster != "c1" || join.TargetType != "livelist" || join.TargetID != "nodes" || join.Service != audit.ServiceK8s || join.Result != audit.ResultSuccess ||
		a["kind"] != "nodes" || a["path"] != "/api/v1/nodes" || a["answer_until"] == "" || a["answers"].(map[string]any)["watch"] != true {
		t.Fatalf("join row %+v after %v", join, a)
	}
	r.feeds.send(sharedwatch.Event{Type: watch.Modified, Object: sharedNode(t, "101")})
	if f := nextFrame(t, conn); f.Type != "DATA" {
		t.Fatalf("frame %s", f.Type)
	}
	if testutil.ToFloat64(c.checks.WithLabelValues(checkAllowed)) != 1 || testutil.ToFloat64(c.resyncs.WithLabelValues(resyncJoin)) != 1 || testutil.ToFloat64(c.sent.WithLabelValues("nodes")) != 1 {
		t.Fatal("checks, join RESYNCs or sent events not counted once")
	}

	r.off.set(4, sharedwatch.Off{All: true})
	r.sync.Read(context.Background())
	r.hub(t).sweep()
	waitShared(t, "the handover's row", func() bool { return len(rows.actions()) == 2 })
	out := rows.row(1)
	if out.Action != actionShareHandover || after(t, out)["reason"] != handoverSwitchOff || after(t, out)["from_version"] != true || out.Cluster != "c1" {
		t.Fatalf("row %+v after %v", out, after(t, out))
	}
	if testutil.ToFloat64(c.handovers.WithLabelValues(handoverSwitchOff, "version")) != 1 {
		t.Fatal("handover not counted")
	}

	r.off.set(5, sharedwatch.Off{})
	r.sync.Read(context.Background())
	conn2 := nodeList(t, r)
	if f := nextFrame(t, conn2); f.Type != "RESYNC" {
		t.Fatalf("first frame %s", f.Type)
	}
	r.advance(45 * time.Second)
	r.checks.set(false, r.now().Add(time.Minute), nil)
	r.hub(t).sweep()
	waitShared(t, "the cut's row", func() bool { return len(rows.actions()) == 4 })
	// it joined after event 101, which its RESYNC's read holds: its own watch goes on from there
	if got := rows.actions(); got[2] != actionShareJoin || got[3] != actionShareCut || after(t, rows.row(3))["reason"] != handoverRefused || after(t, rows.row(3))["from_version"] != true {
		t.Fatalf("rows %v, last after %v", got, after(t, rows.row(3)))
	}
	if testutil.ToFloat64(c.checks.WithLabelValues(checkRefused)) != 1 || testutil.ToFloat64(c.handovers.WithLabelValues(handoverRefused, "version")) != 1 {
		t.Fatal("refusal not counted")
	}
}

// TestAJoinTheAuditStoreCannotTakeWatchesAsThePerson: no row, no sharing.
func TestAJoinTheAuditStoreCannotTakeWatchesAsThePerson(t *testing.T) {
	for name, store := range map[string]audit.Writer{
		"write fails": &rowRecorder{err: errors.New("database paused")},
		"not ready":   &notReady{},
	} {
		t.Run(name, func(t *testing.T) {
			r := newSharedRig(t, true)
			r.m.Shared.Audit = store
			nodeList(t, r)
			waitShared(t, "the list's own watch", func() bool { return r.api.watches.Load() == 1 })
			if _, n := r.m.sharedCounts(); n != 0 {
				t.Fatalf("%d lists on a hub", n)
			}
			if nr, ok := store.(*notReady); ok && len(nr.actions()) != 0 {
				t.Fatal("a store that is not ready was written")
			}
		})
	}
}

// TestARowTheQueueHasNoRoomForIsCountedNotWaitedFor
func TestARowTheQueueHasNoRoomForIsCountedNotWaitedFor(t *testing.T) {
	m := NewMultiplexer(nil)
	m.sharedCount = newSharedMetrics()
	h := &nodeHub{m: m, cluster: "c1", rows: make(chan audit.Record, 1), done: make(chan struct{})}
	s := &sharedSub{req: RequestMessage{Path: "/api/v1/nodes"}, until: time.Now()}
	start := time.Now()
	h.queueRow(s, handoverBehind)
	h.queueRow(s, handoverBehind)
	if time.Since(start) > time.Second {
		t.Fatal("a full queue was waited for")
	}
	if got := testutil.ToFloat64(m.sharedCount.rowsDropped); got != 1 {
		t.Fatalf("rows dropped = %v, want 1", got)
	}
	rows := &rowRecorder{}
	close(h.done)
	h.writeRows(rows)
	if got := rows.actions(); len(got) != 1 || got[0] != actionShareHandover {
		t.Fatalf("written %v, want the queued row once the hub ended", got)
	}
}

// TestTheSharedMetricsReadNothingWithTheSharingOff: registered on any server, the gauges read no hub, no list and no
// reading of the switch.
func TestTheSharedMetricsReadNothingWithTheSharingOff(t *testing.T) {
	reg := prometheus.NewRegistry()
	reg.MustRegister(SharedCollectors(NewMultiplexer(nil))...)
	families, err := reg.Gather()
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]float64{"kubeast_ws_shared_hubs": 0, "kubeast_ws_shared_subscribers": 0, "kubeast_ws_shared_switch_version": -1}
	seen := 0
	for _, f := range families {
		v, ok := want[f.GetName()]
		if !ok {
			continue
		}
		seen++
		if got := f.GetMetric()[0].GetGauge().GetValue(); got != v {
			t.Errorf("%s = %v, want %v", f.GetName(), got, v)
		}
	}
	if seen != len(want) {
		t.Fatalf("gauges found %d of %d", seen, len(want))
	}
}
