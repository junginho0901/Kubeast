package ws

import (
	"net/http"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// TestAKindListOpenedWhileItsHubHadNothingToFollowMovesOnceTheHubIsOn: a list of a kind of the cluster, or of a namespaced
// kind in a namespace, that opened while kubeast:cache could not watch the kind there follows its own watch; once the
// kind may be watched again and a hub's watch is on, the list moves onto it with the join's RESYNC and reads the hub's
// events. The reverse: while kubeast:cache is still refused, the hub tried again never comes on and the list stays on
// its own watch, with no frame and no move.
func TestAKindListOpenedWhileItsHubHadNothingToFollowMovesOnceTheHubIsOn(t *testing.T) {
	for _, c := range []struct{ name, resource, ns, path string }{
		{"a kind of the cluster", "storageclasses", "", "/api/v1/storageclasses"},
		{"a namespaced kind in a namespace", "deployments", "team-a", "/api/v1/namespaces/team-a/deployments"},
	} {
		object := kindEvent("MODIFIED", c.resource, "o", "501")
		if c.ns != "" {
			object = nsEvent("MODIFIED", c.resource, c.ns, "o", "501")
		}
		open := func(t *testing.T) (*nsRig, *websocket.Conn) {
			r := newNSRig(t, &namespacedOn)
			r.m.sharedCount = newSharedMetrics()
			r.m.sharedMoveWait = func() time.Duration { return 5 * time.Millisecond }
			r.nsc.until = r.now().Add(time.Hour) // the persons' answers outlast the waits
			r.api.set(func(a *kindAPI) { a.refused[c.resource], a.refAs = http.StatusForbidden, "kubeast:cache" })
			// the first list finds the hub refused, which keeps the kind off a hub for sharedRefusedFor
			first := socketTo(t, r.m, everyCluster)
			request(t, first, "REQUEST", "c1", c.path, "watch=1")
			waitShared(t, "the first list's own watch", func() bool { _, _, as := r.api.countedIn(c.resource, c.ns); return as[""] == 1 })
			// the second opens while there is nothing to follow, and looks for the hub again
			r.api.set(func(a *kindAPI) { a.events[c.resource] = []string{object} })
			conn := socketTo(t, r.m, everyCluster)
			request(t, conn, "REQUEST", "c1", c.path, "watch=1")
			if f := nextFrame(t, conn); f.Type != "DATA" {
				t.Fatalf("first frame %s, want its own watch's event", f.Type)
			}
			return r, conn
		}
		t.Run(c.name, func(t *testing.T) {
			r, conn := open(t)
			if r.onHubIn(c.resource, c.ns) != 0 {
				t.Fatal("a list on a hub kubeast:cache may not watch")
			}
			r.api.set(func(a *kindAPI) { a.refused[c.resource] = 0; a.events[c.resource] = nil })
			r.advance(sharedRefusedFor)
			waitShared(t, "the list moved onto the hub", func() bool { return r.onHubIn(c.resource, c.ns) == 1 })
			if f := nextFrame(t, conn); f.Type != "RESYNC" {
				t.Fatalf("after the move: %s, want the join's RESYNC", f.Type)
			}
			waitShared(t, "the hub's watch on", func() bool { return r.api.openedIn(c.resource, c.ns) >= 1 })
			r.api.sendTo(c.resource, c.ns, object)
			if f := nextFrame(t, conn); f.Type != "DATA" || f.Data.Object["name"] != "o" {
				t.Fatalf("after the RESYNC: %+v, want the hub's DATA", f)
			}
			if got := valueOf(t, r.m.sharedCount, "kubeast_ws_shared_moves_total", "result", moveJoined); got != 1 {
				t.Fatalf("moves joined = %v, want 1", got)
			}
		})
		t.Run(c.name+", still refused", func(t *testing.T) {
			r, conn := open(t)
			_, _, before := r.api.countedIn(c.resource, c.ns)
			r.advance(sharedRefusedFor)
			waitShared(t, "the hub tried again", func() bool { l, _, as := r.api.countedIn(c.resource, c.ns); return l >= 2 && as["kubeast:cache"] >= 2 })
			time.Sleep(sharedMoveSettle + 100*time.Millisecond)
			if r.onHubIn(c.resource, c.ns) != 0 {
				t.Fatal("the list moved onto a hub whose watch never came on")
			}
			// its own watch was never stopped for a hub that did not come on
			if _, _, as := r.api.countedIn(c.resource, c.ns); as[""] != before[""] {
				t.Fatalf("the persons' watches went from %d to %d: the list left its watch for a hub that never came on", before[""], as[""])
			}
			_ = conn.SetReadDeadline(time.Now().Add(50 * time.Millisecond))
			if err := conn.ReadJSON(&frame{}); err == nil {
				t.Fatal("a frame came while nothing changed")
			}
			for _, res := range []string{moveJoined, moveKept} {
				if got := valueOf(t, r.m.sharedCount, "kubeast_ws_shared_moves_total", "result", res); got != 0 {
					t.Fatalf("moves %s = %v", res, got)
				}
			}
		})
	}
}
