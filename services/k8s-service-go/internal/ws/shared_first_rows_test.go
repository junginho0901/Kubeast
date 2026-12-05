package ws

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// firstRowsOn are the chart's limits with every group, the list reads and the first rows on.
var firstRowsOn = sharedwatch.Limits{Enabled: true, Nodes: true, ClusterScoped: true, Namespaced: true, ListReads: true, FirstRows: true}

const fakeRowsBody = `[{"name":"web","namespace":"team-a"},{"name":"api","namespace":"team-a"}]` + "\n"

// fakeRows is a first rows' reader the test drives: every kind has a route but those of noRoute, every person's access
// is access, and a read answers body once hold (when set) is closed — or its context ends, unless deaf.
type fakeRows struct {
	mu           sync.Mutex
	noRoute      map[string]bool
	access       string
	body         []byte
	status       int
	array        bool
	count        int
	parts        [][2]int
	early        bool   // a read says it began an hour before it was asked
	person       []byte // ReadAsPerson's body; nil = body
	personStatus int    // 0 = 200
	during       func() // runs during ReadAsPerson
	hold         chan struct{}
	deaf         bool // a held read does not hear its context end
	reads        atomic.Int32
	personReads  atomic.Int32
	accesses     atomic.Int32
	gen          atomic.Uint64 // the grant generation Access gives and GrantChangedSince compares
	again        string        // what AccessAgain answers
	forgets      atomic.Int32
	agains       atomic.Int32
}

func newFakeRows() *fakeRows {
	return &fakeRows{noRoute: map[string]bool{}, body: []byte(fakeRowsBody), status: http.StatusOK, array: true, count: 2}
}

func (f *fakeRows) set(change func(f *fakeRows)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	change(f)
}

func (f *fakeRows) HasRoute(group, kind, namespace string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return !f.noRoute[kind]
}

func (f *fakeRows) Access(context.Context, string, string, string) (string, uint64) {
	f.accesses.Add(1)
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.access, f.gen.Load()
}

func (f *fakeRows) GrantChangedSince(_ context.Context, since uint64) bool {
	return f.gen.Load() != since
}

func (f *fakeRows) Forget(context.Context, string, string, string) { f.forgets.Add(1) }

func (f *fakeRows) AccessAgain(context.Context, string, string, string) string {
	f.agains.Add(1)
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.again
}

func (f *fakeRows) Read(ctx context.Context, group, kind, namespace string) (FirstRowsBody, string) {
	f.reads.Add(1)
	started := time.Now()
	f.mu.Lock()
	b := FirstRowsBody{Bytes: f.body, Status: f.status, Array: f.array, Count: f.count, Parts: f.parts, Started: started}
	if f.early {
		b.Started = started.Add(-time.Hour)
	}
	hold, deaf := f.hold, f.deaf
	f.mu.Unlock()
	if hold != nil {
		if deaf {
			<-hold
		} else {
			select {
			case <-hold:
			case <-ctx.Done():
				return FirstRowsBody{}, FirstRowsFailed
			}
		}
	}
	return b, ""
}

func (f *fakeRows) ReadAsPerson(ctx context.Context, group, kind, namespace string) (FirstRowsBody, string) {
	f.personReads.Add(1)
	f.mu.Lock()
	body, status, during := f.person, f.personStatus, f.during
	if body == nil {
		body = f.body
	}
	if status == 0 {
		status = http.StatusOK
	}
	f.mu.Unlock()
	if during != nil {
		during()
	}
	return FirstRowsBody{Bytes: body, Status: status, Array: true, Count: 2, Started: time.Now()}, ""
}

// newRowsRig is newNSRig with the first rows read by a fakeRows under limits; with rows false the value is off
// (Shared.Rows nil) under the same limits.
func newRowsRig(t *testing.T, limits sharedwatch.Limits, rows bool) (*nsRig, *fakeRows) {
	t.Helper()
	r := newNSRig(t, &limits)
	f := newFakeRows()
	if rows {
		r.m.Shared.Rows = f
	}
	return r, f
}

// rowsList opens a tab's socket with a live list of name in ns, asking for its first rows or not.
func rowsList(t *testing.T, m *Multiplexer, name, ns, query string, rows bool) *websocket.Conn {
	t.Helper()
	conn := socketTo(t, m, everyCluster)
	if err := conn.WriteJSON(RequestMessage{Type: "REQUEST", ClusterID: "c1", Path: nsPath(name, ns), Query: query, Rows: rows}); err != nil {
		t.Fatal(err)
	}
	return conn
}

// rowsFrame is a frame as a screen asking for first rows reads it.
type rowsFrame struct {
	Type string `json:"type"`
	N    int    `json:"n"`
	Data struct {
		Rows   bool   `json:"rows"`
		Reason string `json:"reason"`
		Count  int    `json:"count"`
	} `json:"data"`
}

// nextRaw is the socket's next message, its bytes and as rowsFrame reads it (a ROWS's data is not read).
func nextRaw(t *testing.T, conn *websocket.Conn) (rowsFrame, string) {
	t.Helper()
	f, raw, err := readRowsFrame(conn)
	if err != nil {
		t.Fatal(err)
	}
	return f, raw
}

// readRowsFrame is nextRaw for a goroutine of a test, which may not stop it.
func readRowsFrame(conn *websocket.Conn) (rowsFrame, string, error) {
	_, b, err := conn.ReadMessage()
	if err != nil {
		return rowsFrame{}, "", fmt.Errorf("no frame: %w", err)
	}
	var f rowsFrame
	if bytes.HasPrefix(b, []byte(`{"type":"ROWS",`)) {
		f.Type = "ROWS"
		var head struct {
			N int `json:"n"`
		}
		if i := bytes.Index(b, []byte(`,"data":`)); i > 0 {
			_ = json.Unmarshal(append(append([]byte{}, b[:i]...), '}'), &head)
		}
		f.N = head.N
		return f, string(b), nil
	}
	if err := json.Unmarshal(b, &f); err != nil {
		return f, string(b), fmt.Errorf("frame %s: %w", b, err)
	}
	return f, string(b), nil
}

// noFrameFor says the socket sends nothing more within d.
func noFrameFor(t *testing.T, conn *websocket.Conn, d time.Duration) {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(d))
	if _, b, err := conn.ReadMessage(); err == nil {
		t.Fatalf("a frame came: %s", b)
	}
}

// jsonText is s as json.Marshal writes it in a frame.
func jsonText(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

// head is the start of a frame of kind for the list of name in ns with query, as the server writes it.
func head(kind, name, ns, query string) string {
	return `{"type":"` + kind + `","clusterId":"c1","path":` + jsonText(nsPath(name, ns)) + `,"query":` + jsonText(query)
}

// firstRowsCounts is kubeast_shared_first_rows_total and kubeast_shared_first_rows_check_total of m by result and reason
// ("check <result>" for the latter).
func firstRowsCounts(t *testing.T, m *Multiplexer) map[string]float64 {
	t.Helper()
	reg := prometheus.NewRegistry()
	reg.MustRegister(m.sharedMetrics().firstRows, m.sharedMetrics().firstRowsCheck)
	families, err := reg.Gather()
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]float64{}
	for _, f := range families {
		for _, s := range f.GetMetric() {
			labels := map[string]string{}
			for _, lp := range s.GetLabel() {
				labels[lp.GetName()] = lp.GetValue()
			}
			key := labels["result"] + " " + labels["reason"]
			if f.GetName() == "kubeast_shared_first_rows_check_total" {
				key = "check " + labels["result"]
			}
			out[key] += s.GetCounter().GetValue()
		}
	}
	return out
}

// A list that asks for its first rows gets RESYNC{1, rows}, then the one read's body as it is in ROWS{1}, then
// ROWS_END{1, count}: the bytes are fixed here, the body the read's own, ending in its newline.
func TestFirstRowsAreTheReadsBytesAfterTheirCyclesResync(t *testing.T) {
	r, rows := newRowsRig(t, firstRowsOn, true)
	conn := rowsList(t, r.m, "deployments", "team-a", "watch=1", true)
	if _, raw := nextRaw(t, conn); raw != head("RESYNC", "deployments", "team-a", "watch=1")+`,"n":1,"data":{"rows":true}}` {
		t.Fatalf("first frame %s", raw)
	}
	if _, raw := nextRaw(t, conn); raw != head("ROWS", "deployments", "team-a", "watch=1")+`,"n":1,"data":`+fakeRowsBody+`}` {
		t.Fatalf("rows frame %q", raw)
	}
	if _, raw := nextRaw(t, conn); raw != head("ROWS_END", "deployments", "team-a", "watch=1")+`,"n":1,"data":{"count":2}}` {
		t.Fatalf("end frame %s", raw)
	}
	if n := rows.reads.Load(); n != 1 {
		t.Fatalf("%d reads, want 1", n)
	}
	if c := firstRowsCounts(t, r.m); c["sent "] != 1 {
		t.Fatalf("counts %v, want one sent", c)
	}
	// an event after the rows is the DATA it always was
	r.api.sendIn("deployments", "team-a", nsEvent("ADDED", "deployments", "team-a", "late", "501"))
	if f, raw := nextRaw(t, conn); f.Type != "DATA" || strings.Contains(raw, `"n":`) {
		t.Fatalf("after the rows: %s", raw)
	}
}

// With the value off a REQUEST's rows is read as nothing, and with it on a REQUEST without rows gets what it got: the
// frames of the three are the bytes of a list that never heard of first rows.
func TestFramesWithoutFirstRowsAreTheBytesTheyWere(t *testing.T) {
	cases := []struct {
		name       string
		on, asking bool
	}{{"off, not asked", false, false}, {"off, asked", false, true}, {"on, not asked", true, false}}
	var want []string
	for _, c := range cases {
		r, rows := newRowsRig(t, firstRowsOn, c.on)
		conn := rowsList(t, r.m, "deployments", "team-a", "watch=1", c.asking)
		_, resync := nextRaw(t, conn)
		r.api.sendIn("deployments", "team-a", nsEvent("ADDED", "deployments", "team-a", "web", "501"))
		_, data := nextRaw(t, conn)
		got := []string{resync, data}
		if want == nil {
			want = got
			if resync != head("RESYNC", "deployments", "team-a", "watch=1")+`}` {
				t.Fatalf("%s: %s", c.name, resync)
			}
		} else if got[0] != want[0] || got[1] != want[1] {
			t.Errorf("%s: frames\n%q\nwant\n%q", c.name, got, want)
		}
		noFrameFor(t, conn, 150*time.Millisecond)
		if rows.reads.Load() != 0 || rows.accesses.Load() != 0 {
			t.Errorf("%s: %d reads, %d access checks", c.name, rows.reads.Load(), rows.accesses.Load())
		}
	}
}

// A list that asks for its first rows and is not on a hub (a selector, so a watch of its own) is told so at once, with
// no cycle; its own watch goes on as before.
func TestAListNotOnAHubIsToldNoHub(t *testing.T) {
	r, rows := newRowsRig(t, firstRowsOn, true)
	const query = "watch=1&labelSelector=app%3Dweb"
	conn := rowsList(t, r.m, "deployments", "team-a", query, true)
	if _, raw := nextRaw(t, conn); raw != head("ROWS_NONE", "deployments", "team-a", query)+`,"data":{"reason":"nohub"}}` {
		t.Fatalf("first frame %s", raw)
	}
	if rows.reads.Load() != 0 || rows.accesses.Load() != 0 {
		t.Fatalf("%d reads, %d access checks for a list not on a hub", rows.reads.Load(), rows.accesses.Load())
	}
	if c := firstRowsCounts(t, r.m); c["none nohub"] != 1 {
		t.Fatalf("counts %v", c)
	}
}

// A cycle the gate refuses before any read — no route, the switch, the access check, a read that failed, did not
// answer 200, is not an array or began before the cycle — sends ROWS_NONE{n, reason} after its RESYNC, never rows.
func TestACycleThatCannotSendItsRowsSaysWhy(t *testing.T) {
	cases := []struct {
		name   string
		change func(f *fakeRows)
		off    sharedwatch.Off
		reason string
		reads  int32
	}{
		{"no route", func(f *fakeRows) { f.noRoute["deployments"] = true }, sharedwatch.Off{}, "noroute", 0},
		{"first rows off", nil, sharedwatch.Off{FirstRows: true}, "off", 0},
		{"list reads off", nil, sharedwatch.Off{ListReads: true}, "off", 0},
		{"refused", func(f *fakeRows) { f.access = "refused" }, sharedwatch.Off{}, "refused", 0},
		{"unsure", func(f *fakeRows) { f.access = "unsure" }, sharedwatch.Off{}, "unsure", 0},
		{"protected", func(f *fakeRows) { f.access = "protected" }, sharedwatch.Off{}, "protected", 0},
		{"not 200", func(f *fakeRows) { f.status = http.StatusInternalServerError }, sharedwatch.Off{}, "failed", 1},
		{"not an array", func(f *fakeRows) { f.array, f.body = false, []byte("null\n") }, sharedwatch.Off{}, "failed", 1},
		{"a read begun before the cycle", func(f *fakeRows) { f.early = true }, sharedwatch.Off{}, "failed", 1},
	}
	for _, c := range cases {
		r, rows := newRowsRig(t, firstRowsOn, true)
		if c.change != nil {
			rows.set(c.change)
		}
		r.off.set(1, c.off)
		r.sync.Read(context.Background())
		conn := rowsList(t, r.m, "deployments", "team-a", "watch=1", true)
		if f, raw := nextRaw(t, conn); f.Type != "RESYNC" || f.N != 1 || !f.Data.Rows {
			t.Fatalf("%s: first frame %s", c.name, raw)
		}
		if _, raw := nextRaw(t, conn); raw != head("ROWS_NONE", "deployments", "team-a", "watch=1")+`,"n":1,"data":{"reason":"`+c.reason+`"}}` {
			t.Errorf("%s: %s", c.name, raw)
		}
		if n := rows.reads.Load(); n != c.reads {
			t.Errorf("%s: %d reads, want %d", c.name, n, c.reads)
		}
		noFrameFor(t, conn, 100*time.Millisecond)
	}
}

// A cycle a later RESYNC passed sends nothing, even when its read answers after the later cycle opened: only the last
// cycle's rows go.
func TestAPastCycleSendsNothing(t *testing.T) {
	r, rows := newRowsRig(t, firstRowsOn, true)
	hold := make(chan struct{})
	rows.set(func(f *fakeRows) { f.hold, f.deaf = hold, true })
	conn := rowsList(t, r.m, "deployments", "team-a", "watch=1", true)
	if f, _ := nextRaw(t, conn); f.Type != "RESYNC" || f.N != 1 {
		t.Fatalf("first frame %+v", f)
	}
	waitShared(t, "cycle 1's read", func() bool { return rows.reads.Load() == 1 })
	h := r.hubIn(t, "deployments", "team-a")
	h.mu.Lock()
	for s := range h.subs {
		s.owed, s.owedWhy = true, resyncAnswerGap
		h.resync(s)
	}
	h.mu.Unlock()
	if f, _ := nextRaw(t, conn); f.Type != "RESYNC" || f.N != 2 {
		t.Fatalf("second frame %+v", f)
	}
	waitShared(t, "cycle 2's read", func() bool { return rows.reads.Load() == 2 })
	close(hold)
	if f, raw := nextRaw(t, conn); f.Type != "ROWS" || f.N != 2 {
		t.Fatalf("third frame %.120s, want cycle 2's rows", raw)
	}
	if f, _ := nextRaw(t, conn); f.Type != frameRowsEnd || f.N != 2 {
		t.Fatalf("fourth frame %+v", f)
	}
	noFrameFor(t, conn, 150*time.Millisecond)
	waitShared(t, "cycle 1 dropped as past", func() bool { return firstRowsCounts(t, r.m)["dropped stale"] == 1 })
}

// The switch read again at the send: first rows turned off while a cycle reads send none, whether the read answers
// (the decision's second reading) or the sweep lets go of it; the next cycle reads nothing.
func TestTheSwitchOffBetweenReadAndSendSendsNothing(t *testing.T) {
	for _, swept := range []bool{false, true} {
		r, rows := newRowsRig(t, firstRowsOn, true)
		hold := make(chan struct{})
		rows.set(func(f *fakeRows) { f.hold, f.deaf = hold, !swept })
		conn := rowsList(t, r.m, "deployments", "team-a", "watch=1", true)
		if f, _ := nextRaw(t, conn); f.Type != "RESYNC" || f.N != 1 {
			t.Fatalf("first frame %+v", f)
		}
		waitShared(t, "the read", func() bool { return rows.reads.Load() == 1 })
		r.off.set(1, sharedwatch.Off{FirstRows: true})
		r.sync.Read(context.Background())
		h := r.hubIn(t, "deployments", "team-a")
		if swept {
			h.sweepOnce()
		} else {
			close(hold)
		}
		if _, raw := nextRaw(t, conn); raw != head("ROWS_NONE", "deployments", "team-a", "watch=1")+`,"n":1,"data":{"reason":"off"}}` {
			t.Fatalf("swept %v: %s", swept, raw)
		}
		h.mu.Lock()
		for s := range h.subs {
			s.owed, s.owedWhy = true, resyncAnswerGap
			h.resync(s)
		}
		h.mu.Unlock()
		if f, _ := nextRaw(t, conn); f.Type != "RESYNC" || f.N != 2 {
			t.Fatalf("swept %v: %+v", swept, f)
		}
		if f, _ := nextRaw(t, conn); f.Type != frameRowsNone || f.N != 2 || f.Data.Reason != "off" {
			t.Fatalf("swept %v: %+v", swept, f)
		}
		if n := rows.reads.Load(); n != 1 {
			t.Fatalf("swept %v: %d reads, want the first alone", swept, n)
		}
		if swept {
			close(hold)
		}
	}
}

// rowsHub is a hub of deployments in team-a on r's multiplexer, its watch on, which a test joins lists to by hand.
func rowsHub(r *nsRig) *sharedHub {
	return &sharedHub{m: r.m, key: hubKey{cluster: "c1", gvr: watchKinds["deployments"], namespace: "team-a"},
		group: sharedwatch.GroupNamespaced, subs: map[*sharedSub]struct{}{}, done: make(chan struct{}), on: true}
}

// rowsJoin joins a list asking for its first rows to h as p, its queue sendCh, and returns it.
func rowsJoin(t *testing.T, r *nsRig, h *sharedHub, p auth.TokenPayload, sendCh chan *ResponseMessage) *sharedSub {
	t.Helper()
	ctx, cancel := context.WithCancel(auth.WithPayload(context.Background(), p))
	t.Cleanup(cancel)
	req := RequestMessage{Type: "REQUEST", ClusterID: "c1", Path: nsPath("deployments", "team-a"), Query: "watch=1", Rows: true}
	if !h.join(ctx, req, sendCh, r.now().Add(time.Minute), audit.Record{}, func(watchProgress) {}) {
		t.Fatal("not joined")
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for s := range h.subs {
		if s.ctx == ctx {
			return s
		}
	}
	t.Fatal("not on the hub")
	return nil
}

var rowsPerson = auth.TokenPayload{UserID: "u1", Perms: everyCluster}

// ROWS and its ROWS_END take one place of the socket's queue: a queue with room for the RESYNC and one frame more
// takes the cycle's rows whole, never the rows without their end.
func TestRowsAndRowsEndTakeOneQueuePlace(t *testing.T) {
	r, _ := newRowsRig(t, firstRowsOn, true)
	h := rowsHub(r)
	ch := make(chan *ResponseMessage, 2)
	rowsJoin(t, r, h, rowsPerson, ch)
	waitShared(t, "the cycle's rows queued", func() bool { return len(ch) == 2 })
	if f := <-ch; f.Type != "RESYNC" || f.N != 1 {
		t.Fatalf("first %+v", f)
	}
	f := <-ch
	if f.Type != "ROWS" || f.N != 1 || f.rows == nil || string(f.rows.body) != fakeRowsBody || f.rows.count != 2 {
		t.Fatalf("second %+v", f)
	}
	time.Sleep(50 * time.Millisecond)
	if len(ch) != 0 {
		t.Fatalf("%d more frames queued after the rows", len(ch))
	}
}

// A socket with no room for a cycle's rows gets nothing of it and owes a RESYNC, which opens the next cycle.
func TestASocketWithNoRoomForItsRowsOwesAResync(t *testing.T) {
	r, _ := newRowsRig(t, firstRowsOn, true)
	h := rowsHub(r)
	ch := make(chan *ResponseMessage, 1)
	s := rowsJoin(t, r, h, rowsPerson, ch)
	waitShared(t, "the rows dropped", func() bool { return firstRowsCounts(t, r.m)["dropped behind"] == 1 })
	h.mu.Lock()
	owed, why, behind := s.owed, s.owedWhy, s.behind
	h.mu.Unlock()
	if !owed || why != resyncBehind || behind != 1 {
		t.Fatalf("owed %v %q behind %d", owed, why, behind)
	}
	if f := <-ch; f.Type != "RESYNC" || f.N != 1 {
		t.Fatalf("queued %+v", f)
	}
}

// The person's Kubeast grant is asked again for the whole list: without objects.read, or with a grant limited to
// namespaces for a list of every namespace, the cycle says scope and reads nothing.
func TestAGrantThatDoesNotReachTheWholeListSaysScope(t *testing.T) {
	cases := map[string]auth.TokenPayload{
		"no objects.read":         {UserID: "u2", Perms: auth.PermissionMatrix{"c1": {"resource.pod.exec"}}},
		"a grant of another ns":   {UserID: "u3", Perms: auth.PermissionMatrix{"c1": {"resource.*.read"}}, Namespaces: map[string][]string{"c1": {"team-b"}}},
		"no grant on the cluster": {UserID: "u4", Perms: auth.PermissionMatrix{"c2": {"*"}}},
	}
	for name, p := range cases {
		r, rows := newRowsRig(t, firstRowsOn, true)
		h := rowsHub(r)
		ch := make(chan *ResponseMessage, 4)
		rowsJoin(t, r, h, p, ch)
		<-ch // RESYNC
		f := <-ch
		if f.Type != frameRowsNone || f.N != 1 || f.Data != (rowsNoneData{Reason: "scope"}) {
			t.Errorf("%s: %+v", name, f)
		}
		if rows.reads.Load() != 0 || rows.accesses.Load() != 0 {
			t.Errorf("%s: %d reads, %d access checks", name, rows.reads.Load(), rows.accesses.Load())
		}
	}
	if !grantReaches(auth.TokenPayload{Perms: auth.PermissionMatrix{"c1": {"resource.*.read"}}, Namespaces: map[string][]string{"c1": {"team-a"}}}, "c1", "team-a") {
		t.Fatal("a grant of team-a does not reach team-a's list")
	}
	if grantReaches(auth.TokenPayload{Perms: auth.PermissionMatrix{"c1": {"resource.*.read"}}, Namespaces: map[string][]string{"c1": {"team-a"}}}, "c1", "") {
		t.Fatal("a grant of team-a reaches every namespace's list")
	}
}

// A list handed over to a watch of its own lets go of its cycle: the read ends and nothing of it goes.
func TestAListHandedOverLetsGoOfItsCycle(t *testing.T) {
	r, rows := newRowsRig(t, firstRowsOn, true)
	hold := make(chan struct{})
	defer close(hold)
	rows.set(func(f *fakeRows) { f.hold = hold })
	h := rowsHub(r)
	ch := make(chan *ResponseMessage, 4)
	s := rowsJoin(t, r, h, rowsPerson, ch)
	waitShared(t, "the read", func() bool { return rows.reads.Load() == 1 })
	h.mu.Lock()
	h.handOver(s, handoverRefused)
	h.mu.Unlock()
	waitShared(t, "the cycle dropped", func() bool { return firstRowsCounts(t, r.m)["dropped gone"] == 1 })
	<-ch // RESYNC
	if len(ch) != 0 {
		t.Fatalf("frames after the hand-over: %+v", <-ch)
	}
}

// Compare mode reads the list again as the person and sends the rows only when the two are the same bytes: a
// difference with no event between is differ, one with an event between is skipped, a person's read that did not
// answer 200 is differ; none of those sends rows.
func TestCompareModeSendsOnlyRowsThePersonsOwnReadGives(t *testing.T) {
	check := firstRowsOn
	check.FirstRowsCheck = true
	cases := []struct {
		name   string
		change func(f *fakeRows, h *sharedHub)
		sent   bool
		result string
	}{
		{"same", nil, true, checkSame},
		{"differ", func(f *fakeRows, _ *sharedHub) { f.person = []byte("[]\n") }, false, checkDiffer},
		{"an event between", func(f *fakeRows, h *sharedHub) {
			f.person, f.during = []byte("[]\n"), func() { h.events.Add(1) }
		}, false, checkSkipped},
		{"the person refused", func(f *fakeRows, _ *sharedHub) { f.personStatus = http.StatusForbidden }, false, checkDiffer},
	}
	for _, c := range cases {
		r, rows := newRowsRig(t, check, true)
		h := rowsHub(r)
		if c.change != nil {
			rows.set(func(f *fakeRows) { c.change(f, h) })
		}
		ch := make(chan *ResponseMessage, 4)
		rowsJoin(t, r, h, rowsPerson, ch)
		<-ch // RESYNC
		var f *ResponseMessage
		select {
		case f = <-ch:
		case <-time.After(5 * time.Second):
			t.Fatalf("%s: no frame", c.name)
		}
		if c.sent != (f.Type == "ROWS") || (!c.sent && f.Data != (rowsNoneData{Reason: "check"})) {
			t.Errorf("%s: %+v", c.name, f)
		}
		if got := firstRowsCounts(t, r.m)["check "+c.result]; got != 1 {
			t.Errorf("%s: check %s = %v", c.name, c.result, got)
		}
		if rows.personReads.Load() != 1 {
			t.Errorf("%s: %d reads as the person", c.name, rows.personReads.Load())
		}
	}
}

// Many sockets sent one read's body at once each get it whole and it stays what it was (go test -race: no socket's
// writer writes into it).
func TestFirstRowsBodyIsNeverWritten(t *testing.T) {
	r, rows := newRowsRig(t, firstRowsOn, true)
	var b strings.Builder
	b.WriteString("[")
	const items = 6000
	for i := range items {
		if i > 0 {
			b.WriteString(",")
		}
		fmt.Fprintf(&b, `{"name":"cm-%05d","namespace":"team-a","data":"%s"}`, i, strings.Repeat("x", 40))
	}
	b.WriteString("]\n")
	shared := []byte(b.String())
	before := bytes.Clone(shared)
	rows.set(func(f *fakeRows) { f.body, f.count = shared, items })
	const sockets = 16
	conns := make([]*websocket.Conn, sockets)
	for i := range conns {
		conns[i] = rowsList(t, r.m, "deployments", "team-a", "watch=1", true)
	}
	var wg sync.WaitGroup
	for i, conn := range conns {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, _, err := readRowsFrame(conn); err != nil { // RESYNC
				t.Errorf("socket %d: %v", i, err)
				return
			}
			if _, raw, err := readRowsFrame(conn); err != nil || raw != head("ROWS", "deployments", "team-a", "watch=1")+`,"n":1,"data":`+string(before)+`}` {
				t.Errorf("socket %d: rows of %d bytes, not the body (%v)", i, len(raw), err)
			}
			if f, _, err := readRowsFrame(conn); err != nil || f.Type != frameRowsEnd || f.Data.Count != items {
				t.Errorf("socket %d: %+v %v", i, f, err)
			}
		}()
	}
	wg.Wait()
	if !bytes.Equal(shared, before) {
		t.Fatal("the shared body changed")
	}
	if len(shared) <= 256<<10 {
		t.Fatalf("a body of %d bytes does not go part by part", len(shared))
	}
}

// The ROWS frame goes into a queue in sendFirstRows alone, which asks firstRowsDecision: no other function of the
// package names it.
func TestRowsGoIntoQueuesOnlyThroughSendFirstRows(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	fset := token.NewFileSet()
	named := map[string]int{}
	decides := false
	for _, name := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(fset, name, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(f, func(n ast.Node) bool {
			if fn, ok := n.(*ast.FuncDecl); ok {
				ast.Inspect(fn, func(n ast.Node) bool {
					switch x := n.(type) {
					case *ast.BasicLit:
						if x.Kind == token.STRING && x.Value == `"ROWS"` {
							named[name+":"+fn.Name.Name]++
						}
					case *ast.CallExpr:
						if id, ok := x.Fun.(*ast.Ident); ok && id.Name == "firstRowsDecision" && fn.Name.Name == "sendFirstRows" {
							decides = true
						}
					}
					return true
				})
				return false
			}
			if lit, ok := n.(*ast.BasicLit); ok && lit.Kind == token.STRING && lit.Value == `"ROWS"` {
				named[name+": outside a function"]++
			}
			return true
		})
	}
	if len(named) != 1 || named["shared_first_rows.go:sendFirstRows"] != 1 || !decides {
		t.Fatalf(`"ROWS" is named in %v (want sendFirstRows alone), sendFirstRows asks firstRowsDecision: %v`, named, decides)
	}
}

// The test build's faults are in the file of its build tag alone, by their names: a default or release build holds none.
func TestTheFirstRowsTestHooksAreInTheirBuildAlone(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	hooks := 0
	for _, name := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		src, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		tagged := bytes.HasPrefix(src, []byte("//go:build firstrows_testhooks\n"))
		named := bytes.Contains(src, []byte("firstRowsTestHook")) || bytes.Contains(src, []byte("KUBEAST_TEST_FIRST_ROWS_"))
		switch {
		case tagged && named:
			hooks++
		case tagged:
			t.Errorf("%s has the build tag and no hook", name)
		case named:
			t.Errorf("%s names a test hook outside the test build", name)
		}
	}
	if hooks != 1 {
		t.Fatalf("%d files of hooks, want 1", hooks)
	}
}
