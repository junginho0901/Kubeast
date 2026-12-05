package ws

import (
	"context"
	"encoding/json"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/watch"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A change of the cluster's grants (k8s.Service.OnGrantsChanged → Multiplexer.GrantsChanged) reaches the live lists of
// the people it names on the hubs, and the first rows' turns begun before it.

// gatedChecks is nsChecks whose asks again (fresh) wait for gate while gated, so a test sees the list between the change
// and the answer.
type gatedChecks struct {
	*nsChecks
	gate  chan struct{}
	gated atomic.Bool
}

func (c *gatedChecks) SharedReadAnswer(ctx context.Context, group, resource, namespace string, fresh bool) (bool, time.Time, error) {
	if fresh && c.gated.Load() {
		select {
		case <-c.gate:
		case <-ctx.Done():
			return false, time.Time{}, ctx.Err()
		}
	}
	return c.nsChecks.SharedReadAnswer(ctx, group, resource, namespace, fresh)
}

func (c *gatedChecks) fresh() int {
	n := 0
	for _, a := range c.askedNow() {
		if len(a) > 6 && a[len(a)-6:] == " fresh" {
			n++
		}
	}
	return n
}

// grantRig is a hub of deployments in team-a, registered on the multiplexer, with a gated checker, the first rows off.
func grantRig(t *testing.T) (*nsRig, *sharedHub, *gatedChecks) {
	t.Helper()
	r, _ := newRowsRig(t, firstRowsOn, false)
	gc := &gatedChecks{nsChecks: r.nsc, gate: make(chan struct{})}
	r.m.Shared.Checks = gc
	h := rowsHub(r)
	r.m.hubMu.Lock()
	r.m.hubs = map[hubKey]*sharedHub{h.key: h}
	r.m.hubMu.Unlock()
	return r, h, gc
}

func personNamed(id string) auth.TokenPayload {
	return auth.TokenPayload{UserID: id, Perms: everyCluster}
}

func depObject(t *testing.T, name, version string) *unstructured.Unstructured {
	t.Helper()
	o := &unstructured.Unstructured{}
	if err := json.Unmarshal([]byte(nsObject("deployments", "team-a", name, version)), &o.Object); err != nil {
		t.Fatal(err)
	}
	return o
}

func (h *sharedHub) hasSub(s *sharedSub) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	_, ok := h.subs[s]
	return ok
}

func queuedFrames(ch chan *ResponseMessage) []*ResponseMessage {
	var out []*ResponseMessage
	for {
		select {
		case f := <-ch:
			out = append(out, f)
		default:
			return out
		}
	}
}

func users(names ...string) map[string]bool {
	out := map[string]bool{}
	for _, n := range names {
		out[n] = true
	}
	return out
}

// A change that names a person stops the events to their lists on the hub at once and asks them again: a refusal hands
// the list to a watch of its own and a list of someone else stays; an allow goes on, with a RESYNC for the events held
// back meanwhile.
func TestAGrantChangeHoldsThePersonsListsAndAsksThemAgainAtOnce(t *testing.T) {
	t.Run("refused", func(t *testing.T) {
		r, h, gc := grantRig(t)
		alice, bob := make(chan *ResponseMessage, 64), make(chan *ResponseMessage, 64)
		a, b := rowsJoin(t, r, h, personNamed("alice"), alice), rowsJoin(t, r, h, personNamed("bob"), bob)
		r.nsc.mu.Lock()
		r.nsc.refuse["team-a"] = true
		r.nsc.mu.Unlock()
		r.m.GrantsChanged("c1", users("alice"), nil, false)
		waitShared(t, "alice's list handed over", func() bool { return !h.hasSub(a) })
		if !h.hasSub(b) {
			t.Error("bob's list left the hub with alice's")
		}
		if n := gc.fresh(); n != 1 {
			t.Errorf("%d answers asked again, want alice's alone", n)
		}
	})
	t.Run("allowed", func(t *testing.T) {
		r, h, gc := grantRig(t)
		alice := make(chan *ResponseMessage, 64)
		a := rowsJoin(t, r, h, personNamed("alice"), alice)
		queuedFrames(alice) // the join's RESYNC
		gc.gated.Store(true)
		r.m.GrantsChanged("c1", users("alice"), nil, false)
		h.event(sharedwatch.Event{Type: watch.Modified, Object: depObject(t, "web", "601")})
		if got := queuedFrames(alice); len(got) != 0 {
			t.Fatalf("a list whose answer is being asked again was sent %+v", got[0])
		}
		close(gc.gate)
		waitShared(t, "the RESYNC owed for the held event", func() bool {
			for _, f := range queuedFrames(alice) {
				if f.Type == "RESYNC" {
					return true
				}
			}
			return false
		})
		if !h.hasSub(a) {
			t.Error("the list left the hub though the cluster still lets the person list")
		}
		h.event(sharedwatch.Event{Type: watch.Modified, Object: depObject(t, "web", "602")})
		if got := queuedFrames(alice); len(got) != 1 || got[0].Type != "DATA" {
			t.Errorf("after the answer came back the events did not go on: %+v", got)
		}
	})
}

// A change that reaches more than sharedAsksAtOnce lists of a hub stops none: events go on, no ask is queued at once,
// and the next sweep finds every list due.
func TestAGrantChangeOfManyListsAsksThemAgainWithinASweepWithoutHolding(t *testing.T) {
	r, h, gc := grantRig(t)
	chans := make([]chan *ResponseMessage, sharedAsksAtOnce+8)
	for i := range chans {
		chans[i] = make(chan *ResponseMessage, 64)
		rowsJoin(t, r, h, personNamed("p"+string(rune('A'+i/26))+string(rune('a'+i%26))), chans[i])
		queuedFrames(chans[i])
	}
	r.m.GrantsChanged("c1", nil, map[string]bool{auth.GroupAuthenticated: true}, false)
	time.Sleep(100 * time.Millisecond)
	if n := gc.fresh(); n != 0 {
		t.Errorf("%d lists were asked at once, want none: a sweep asks them", n)
	}
	h.event(sharedwatch.Event{Type: watch.Modified, Object: depObject(t, "web", "701")})
	for i, ch := range chans {
		if got := queuedFrames(ch); len(got) != 1 || got[0].Type != "DATA" {
			t.Fatalf("list %d was held or sent %+v", i, got)
		}
	}
	r.advance(sharedSweepEvery)
	if due := h.sweepOnce(); len(due) != len(chans) {
		t.Errorf("the sweep found %d lists due, want %d", len(due), len(chans))
	}
	// a change of roles (all) is the same
	r2, h2, gc2 := grantRig(t)
	ch := make(chan *ResponseMessage, 64)
	rowsJoin(t, r2, h2, personNamed("alice"), ch)
	queuedFrames(ch)
	r2.m.GrantsChanged("c1", nil, nil, true)
	time.Sleep(50 * time.Millisecond)
	h2.event(sharedwatch.Event{Type: watch.Modified, Object: depObject(t, "web", "702")})
	if got := queuedFrames(ch); len(got) != 1 || got[0].Type != "DATA" || gc2.fresh() != 0 {
		t.Errorf("a change of roles held a list or asked at once: %+v, %d asks", got, gc2.fresh())
	}
	r2.advance(sharedSweepEvery)
	if due := h2.sweepOnce(); len(due) != 1 {
		t.Errorf("the sweep found %d lists due after a change of roles, want 1", len(due))
	}
}

// A first rows' turn that began before the cluster's roles changed sends nothing: ROWS_NONE{unsure}, the person reads.
func TestAFirstRowsTurnSendsNothingAfterARoleChangeDuringIt(t *testing.T) {
	r, rows := newRowsRig(t, firstRowsOn, true)
	h := rowsHub(r)
	hold := make(chan struct{})
	rows.set(func(f *fakeRows) { f.hold, f.deaf = hold, true })
	ch := make(chan *ResponseMessage, 8)
	rowsJoin(t, r, h, rowsPerson, ch)
	<-ch // RESYNC
	waitShared(t, "the read", func() bool { return rows.reads.Load() == 1 })
	rows.gen.Add(1) // the cluster's roles changed after the access was asked
	close(hold)
	f := <-ch
	if f.Type != frameRowsNone || f.Data != (rowsNoneData{Reason: "unsure"}) {
		t.Fatalf("frame %+v, want ROWS_NONE{unsure}", f)
	}
	if got := queuedFrames(ch); len(got) != 0 {
		t.Errorf("more frames: %+v", got)
	}
}

// A binding of the person changed during the turn: the hub stopped their list (until = now), so nothing goes.
func TestAFirstRowsTurnSendsNothingAfterThePersonsBindingChangedDuringIt(t *testing.T) {
	r, rows := newRowsRig(t, firstRowsOn, true)
	gc := &gatedChecks{nsChecks: r.nsc, gate: make(chan struct{})}
	r.m.Shared.Checks = gc
	h := rowsHub(r)
	r.m.hubMu.Lock()
	r.m.hubs = map[hubKey]*sharedHub{h.key: h}
	r.m.hubMu.Unlock()
	hold := make(chan struct{})
	rows.set(func(f *fakeRows) { f.hold, f.deaf = hold, true })
	ch := make(chan *ResponseMessage, 8)
	rowsJoin(t, r, h, rowsPerson, ch)
	<-ch // RESYNC
	waitShared(t, "the read", func() bool { return rows.reads.Load() == 1 })
	gc.gated.Store(true)
	r.m.GrantsChanged("c1", users("u1"), nil, false)
	close(hold)
	waitShared(t, "the turn dropped", func() bool { return firstRowsCounts(t, r.m)["dropped until"] == 1 })
	if got := queuedFrames(ch); len(got) != 0 {
		t.Errorf("frames after the binding changed: %+v", got)
	}
	close(gc.gate)
}

// In compare mode a 403 to the person's own read drops the answer and asks once more: the cluster now refusing the list
// is a grant taken away between the two reads (skipped); the cluster still letting them is a difference.
func TestCompareModeCountsAnOwnRefusalTheClusterConfirmsAsSkipped(t *testing.T) {
	check := firstRowsOn
	check.FirstRowsCheck = true
	r, rows := newRowsRig(t, check, true)
	rows.set(func(f *fakeRows) { f.personStatus, f.again = http.StatusForbidden, "refused" })
	h := rowsHub(r)
	ch := make(chan *ResponseMessage, 4)
	rowsJoin(t, r, h, rowsPerson, ch)
	<-ch // RESYNC
	f := <-ch
	if f.Type != frameRowsNone || f.Data != (rowsNoneData{Reason: "check"}) {
		t.Fatalf("frame %+v", f)
	}
	c := firstRowsCounts(t, r.m)
	if c["check skipped"] != 1 || c["check differ"] != 0 {
		t.Errorf("counts %v, want one skipped", c)
	}
	if rows.forgets.Load() != 1 || rows.agains.Load() != 1 {
		t.Errorf("%d answers dropped and %d asked again, want one each", rows.forgets.Load(), rows.agains.Load())
	}
}

func TestCompareModeCountsAnOwnRefusalWithTheGrantStillThereAsDiffer(t *testing.T) {
	check := firstRowsOn
	check.FirstRowsCheck = true
	for _, again := range []string{"", "unsure"} {
		r, rows := newRowsRig(t, check, true)
		rows.set(func(f *fakeRows) { f.personStatus, f.again = http.StatusForbidden, again })
		h := rowsHub(r)
		ch := make(chan *ResponseMessage, 4)
		rowsJoin(t, r, h, rowsPerson, ch)
		<-ch // RESYNC
		if f := <-ch; f.Type != frameRowsNone || f.Data != (rowsNoneData{Reason: "check"}) {
			t.Fatalf("again %q: frame %+v", again, f)
		}
		c := firstRowsCounts(t, r.m)
		if c["check differ"] != 1 || c["check skipped"] != 0 {
			t.Errorf("again %q: counts %v, want one differ", again, c)
		}
		if rows.forgets.Load() != 1 || rows.agains.Load() != 1 {
			t.Errorf("again %q: %d answers dropped and %d asked again", again, rows.forgets.Load(), rows.agains.Load())
		}
	}
}
