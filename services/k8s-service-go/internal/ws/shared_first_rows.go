package ws

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"time"

	"github.com/gorilla/websocket"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/bigwrite"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A live list on a hub that asks for them in its REQUEST ("rows": true) gets its first rows over its socket instead of
// reading the list itself (features.sharedWatch.firstRows, alpha): each RESYNC the hub owes it opens a cycle n, sent as
// RESYNC{n, rows}; the list read once as kubeast:cache for everyone asking it at that moment (internal/handler's shared
// list read), started after that RESYNC was queued, goes as ROWS{n} — the read's own bytes — then ROWS_END{n, count};
// a cycle that cannot send them says why in ROWS_NONE{n, reason}, and the screen reads the list itself as before. A
// REQUEST with rows whose list is not on a hub gets ROWS_NONE{nohub} with no cycle. The hub's events reach the list from
// its join on, as before, and the screen applies those that came during the cycle over its rows. With the value off
// (Shared.Rows nil) a REQUEST's rows is read as nothing, and every frame is the bytes it was.

// FirstRows reads a hub's list for the live lists' first rows (internal/handler's).
type FirstRows interface {
	// HasRoute says whether a list route reads kind (of API group group) in namespace ("" = every namespace, or a kind
	// of no namespace) as the shared list reads do.
	HasRoute(group, kind, namespace string) bool
	// Access is k8s.SharedListAccess for the person in ctx: "" when they may be answered from the one read, else why not
	// (unsure while the cluster's RBAC watch is not in step), and the cluster's grant generation read before it was asked.
	Access(ctx context.Context, group, kind, namespace string) (why string, gen uint64)
	// GrantChangedSince says whether the RBAC watch took away something of the person in ctx after the generation Access
	// gave, or has heard a change of roles it has not acted on yet.
	GrantChangedSince(ctx context.Context, since uint64) bool
	// Forget drops the answer kept for the person in ctx about listing the kind there, and AccessAgain is Access asked of
	// the cluster again (compare mode, after the person's own read was refused).
	Forget(ctx context.Context, group, kind, namespace string)
	AccessAgain(ctx context.Context, group, kind, namespace string) string
	// Read is the one read as kubeast:cache of that list, started after this call (one under way when it is called
	// answers the callers who came before it); reason is FirstRowsNoRoute or FirstRowsFailed when there is no answer.
	Read(ctx context.Context, group, kind, namespace string) (body FirstRowsBody, reason string)
	// ReadAsPerson is the same route read as the person in ctx, alone (compare mode).
	ReadAsPerson(ctx context.Context, group, kind, namespace string) (body FirstRowsBody, reason string)
}

// FirstRowsBody is one answer of a list route: Bytes its body as the route wrote it (a JSON array and the newline
// response.JSON ends it with), shared by every socket it is sent on and never written to; Status its status; Array and
// Count whether the body is a JSON array and of how many items; Parts, for a body past FirstRowsPart, where its items
// are in Bytes cut into parts of whole items, each at most FirstRowsPart long unless one item alone is longer (from a
// part's first item's first byte to its last item's last); Started when the read that wrote it began.
type FirstRowsBody struct {
	Bytes   []byte
	Status  int
	Array   bool
	Count   int
	Parts   [][2]int
	Started time.Time
}

// FirstRowsPart is the most bytes of rows one ROWS frame carries: a longer body goes as one ROWS per part
// (FirstRowsBody.Parts), which the screen joins, so the socket's writer sends what else it owes between two of them (an
// ALIVE, a ping) and a page does not let a healthy socket go while a long list is on its way. It is the size past which
// a big body takes turns (bigwrite.Threshold).
const FirstRowsPart = bigwrite.Threshold

// firstRowsMax is the longest body sent as first rows: a longer one is ROWS_NONE{big}, and the screen reads the list
// itself. A turn's rows have to be in before the screen stops waiting for them, 20 s after the turn's RESYNC
// (firstRows.ts FIRST_ROWS_WAIT_MS), well inside the 30 s a page waits for any frame (three ALIVE beats). On a link of
// 1 Mbit/s, which we take as a slow one, 2 MiB takes about 17 s, which leaves about 3 s for the read.
const firstRowsMax = 2 << 20

// The reasons a reader gives for no answer.
const (
	FirstRowsNoRoute = "noroute"
	FirstRowsFailed  = "failed"
)

// Frame types of the first rows (the ROWS frame's is written where it is queued alone, sendFirstRows).
const (
	frameRowsEnd  = "ROWS_END"
	frameRowsNone = "ROWS_NONE"
)

// The reasons a ROWS_NONE gives (the screen reads none of them, it reads the list itself): nohub, a list not on a hub;
// noroute, a hub whose kind and scope no list route reads as the shared list reads do; off, the switch; scope, the
// person's Kubeast grant; the reasons of k8s.SharedListAccess; failed, the read; check, compare mode; big, a body past
// firstRowsMax.
const (
	noneNoHub   = "nohub"
	noneNoRoute = FirstRowsNoRoute
	noneOff     = "off"
	noneScope   = "scope"
	noneFailed  = FirstRowsFailed
	noneCheck   = "check"
	noneBig     = "big"
	// noneUnsure is the reason of a turn begun before the cluster's roles changed (k8s.ListUnsure's word).
	noneUnsure = "unsure"
	// noneRefused is k8s.ListRefused's word: the cluster says the person may not list the kind.
	noneRefused = "refused"
)

// FirstRowsNoneReasons are every reason a ROWS_NONE may give: those above and k8s.SharedListAccess's (a test of
// internal/handler holds the two to each other).
var FirstRowsNoneReasons = []string{noneNoHub, noneNoRoute, noneOff, noneScope,
	"identity", "person", "recorded", "protected", "refused", "unsure", noneFailed, noneCheck, noneBig}

// Why a cycle sent nothing at all (kubeast_shared_first_rows_total{result="dropped"}): the list left the hub or its
// socket went, a later cycle opened, the person's answer ended (held, or past its end), the socket had no room.
const (
	droppedGone   = "gone"
	droppedStale  = "stale"
	droppedHeld   = "held"
	droppedUntil  = "until"
	droppedBehind = "behind"
)

// Results of kubeast_shared_first_rows_total and kubeast_shared_first_rows_check_total.
const (
	rowsSent    = "sent"
	rowsNone    = "none"
	rowsDropped = "dropped"

	checkSame    = "same"
	checkDiffer  = "differ"
	checkSkipped = "skipped"
)

// firstRowsWithin bounds a cycle from its RESYNC to its decision: the access check, the read and in compare mode the
// person's read. Past it the cycle says failed (or unsure, for the access check) and the screen reads the list itself;
// the screen gives up on its own after 20 s, and 5 s are left for the frames to cross a slow socket.
const firstRowsWithin = 15 * time.Second

// resyncRowsData is a cycle's RESYNC's data: first rows follow.
type resyncRowsData struct {
	Rows bool `json:"rows"`
}

// rowsNoneData is a ROWS_NONE's data.
type rowsNoneData struct {
	Reason string `json:"reason"`
}

// rowsEndData is a ROWS_END's data: the items of the ROWS before it.
type rowsEndData struct {
	Count int `json:"count"`
}

// firstRowsOut is a cycle's rows in the socket's queue, which only its writer reads (writeFirstRows): its ROWS (a head,
// the read's body or one part of it, the closing brace) and then ROWS_END, one place of the queue for all. big says the
// body is past firstRowsMax, which sendFirstRows sends as ROWS_NONE{big}.
type firstRowsOut struct {
	body  []byte
	count int
	parts [][2]int
	big   bool
}

// firstRowsPause and firstRowsAccessOf are where a test build (shared_first_rows_hooks.go, build tag
// firstrows_testhooks) puts a wait between a cycle's RESYNC and its read and a failure of its access check; a default
// or release build has neither.
var (
	firstRowsPause    = func(context.Context) {}
	firstRowsAccessOf = func(ctx context.Context, rows FirstRows, group, kind, namespace string) (string, uint64) {
		return rows.Access(ctx, group, kind, namespace)
	}
)

// firstRowsOn says whether first rows are sent at all: the value on (Shared.Rows set).
func (m *Multiplexer) firstRowsOn() bool {
	return m.Shared != nil && m.Shared.Rows != nil
}

// firstRowsNoHub tells a list that asked for first rows and is not on a hub that none come: the screen reads it itself.
func (m *Multiplexer) firstRowsNoHub(ctx context.Context, sendCh chan<- *ResponseMessage, req RequestMessage) {
	if !req.Rows || !m.firstRowsOn() {
		return
	}
	f := req.frame(frameRowsNone)
	f.Data = rowsNoneData{Reason: noneNoHub}
	if send(ctx, sendCh, f) {
		m.sharedMetrics().firstRows.WithLabelValues(rowsNone, noneNoHub).Inc()
	}
}

// firstRowsFacts is everything one cycle's first rows may be sent on, read under the hub's lock just before the send.
type firstRowsFacts struct {
	Asked        bool      // the REQUEST said rows: true
	HasRoute     bool      // the first-rows table holds the hub's kind and scope
	SwitchAtGate bool      // SharesFirstRows when the cycle's gate ran
	SwitchNow    bool      // h.shares() && SharesFirstRows now
	PlainQuery   bool      // onlyWatch(req.Query)
	GrantReaches bool      // the person's Kubeast grant (s.payload): objects.read on the cluster, and the namespace within a limited grant
	Access       string    // Rows.Access: "" = let in, else k8s.List* (identity person recorded scope protected refused unsure)
	GrantGen     uint64    // the cluster's grant generation when Rows.Access was asked
	GrantGenNow  uint64    // the cluster's grant generation at the send (factsAtSend)
	Now, Until   time.Time // the replica's clock (sharedClock) and the sub's until (the earlier of its list and watch answers)
	Held         bool      // s.held
	OnHub        bool      // s in h.subs, !h.ended, s.ctx live
	Cycle, Last  int       // the read's cycle and s.rowsN now
	ReadAfterAsk bool      // the read began after the cycle's RESYNC was queued (flight: no read older than the call)
	ReadStatus   int       // the one read's status
	ReadArray    bool      // its body is a JSON array (Count set)
	Check        bool      // compare mode on
	CheckResult  string    // same differ skipped (Check only)
}

// firstRowsDecision says whether the cycle's rows go, and if not, why — the ROWS_NONE reason, or "" when nothing at all
// goes (the socket is gone, the cycle is past, the answer ended: the next RESYNC opens a new cycle).
func firstRowsDecision(f firstRowsFacts) (send bool, none string) {
	switch {
	case !f.Asked, !f.OnHub, f.Cycle != f.Last, f.Held, !f.Now.Before(f.Until):
		return false, ""
	case !f.HasRoute:
		return false, noneNoRoute
	case !f.PlainQuery:
		return false, noneNoHub
	case !f.SwitchAtGate || !f.SwitchNow:
		return false, noneOff
	case !f.GrantReaches:
		return false, noneScope
	case f.Access != "":
		return false, f.Access
	case f.GrantGen != f.GrantGenNow:
		return false, noneUnsure
	case !f.ReadAfterAsk || f.ReadStatus != http.StatusOK || !f.ReadArray:
		return false, noneFailed
	case f.Check && f.CheckResult != checkSame:
		return false, noneCheck
	}
	return true, ""
}

// firstRowsDropped is why a cycle the decision sends nothing for sent nothing, in the decision's order.
func firstRowsDropped(f firstRowsFacts) string {
	switch {
	case !f.Asked, !f.OnHub:
		return droppedGone
	case f.Cycle != f.Last:
		return droppedStale
	case f.Held:
		return droppedHeld
	}
	return droppedUntil
}

// grantReaches says whether the person's Kubeast grant lets them read the hub's whole list: objects.read on the
// cluster, and for a grant limited to namespaces a list of one of them (a list of every namespace, or of a kind of no
// namespace, is the whole cluster's). The REQUEST's gates said so already; the rows are the whole list, so it is asked
// again here.
func grantReaches(p auth.TokenPayload, cluster, namespace string) bool {
	if !p.ReachesCluster(cluster) || !p.HasPermissionForCluster(auth.PermObjectsRead, cluster) {
		return false
	}
	if len(p.Namespaces[cluster]) == 0 {
		return true
	}
	return namespace != "" && p.AllowedIn(cluster, namespace)
}

// openFirstRows opens cycle n of s, whose RESYNC{n, rows} has just been queued: the earlier cycle's read is let go, the
// facts known now are gathered, and a cycle they already refuse is closed at once with no read; otherwise its read
// starts on a goroutine of its own. h.mu is held.
func (h *sharedHub) openFirstRows(s *sharedSub, n int) {
	asked := time.Now()
	s.rowsN = n
	if s.rowsCancel != nil {
		s.rowsCancel()
		s.rowsCancel = nil
	}
	snap := h.m.Shared.Switch.Now()
	group, kind, ns := h.key.gvr.Group, h.key.gvr.Resource, h.key.namespace
	f := firstRowsFacts{
		Asked:        true,
		HasRoute:     h.m.Shared.Rows.HasRoute(group, kind, ns),
		SwitchAtGate: snap.SharesFirstRows(h.key.cluster, kind),
		PlainQuery:   onlyWatch(s.req.Query),
		GrantReaches: grantReaches(s.payload, h.key.cluster, ns),
		Cycle:        n,
		Check:        snap.ChecksFirstRows(),
	}
	// What the read would decide, taken as good: a reason known before it is the cycle's reason whatever it reads.
	pre := f
	pre.ReadAfterAsk, pre.ReadStatus, pre.ReadArray, pre.Check = true, http.StatusOK, true, false
	h.factsAtSend(s, &pre)
	pre.GrantGen = pre.GrantGenNow
	if send, _ := firstRowsDecision(pre); !send {
		h.sendFirstRows(s, f, nil)
		return
	}
	ctx, cancel := context.WithTimeout(s.ctx, firstRowsWithin)
	s.rowsCancel = cancel
	go h.firstRows(ctx, cancel, s, f, asked)
}

// firstRows is cycle f.Cycle of s off the hub's lock: the person's access check, the one read, in compare mode the
// person's own read, then the decision under the lock (sendFirstRows). However the cycle ends — a read past
// firstRowsWithin, a cycle let go, a panic — it ends in the decision, which sends ROWS_NONE or nothing.
func (h *sharedHub) firstRows(ctx context.Context, cancel context.CancelFunc, s *sharedSub, f firstRowsFacts, asked time.Time) {
	defer cancel()
	defer func() {
		if r := recover(); r != nil {
			logPanic("first rows panicked: this list reads its rows itself", r, "cluster", h.key.cluster, "resource", h.key.gvr.Resource)
			f.ReadStatus, f.ReadArray = 0, false
			func() {
				defer func() { _ = recover() }()
				h.decideFirstRows(s, f, nil)
			}()
		}
	}()
	rows := h.m.Shared.Rows
	group, kind, ns := h.key.gvr.Group, h.key.gvr.Resource, h.key.namespace
	firstRowsPause(ctx)
	f.Access, f.GrantGen = firstRowsAccessOf(ctx, rows, group, kind, ns)
	var out *firstRowsOut
	if f.Access == "" {
		events := h.events.Load()
		body, why := rows.Read(ctx, group, kind, ns)
		if why == FirstRowsNoRoute {
			f.HasRoute = false
		}
		if why == "" {
			f.ReadAfterAsk = !body.Started.Before(asked)
			f.ReadStatus, f.ReadArray = body.Status, body.Array
			out = &firstRowsOut{body: body.Bytes, count: body.Count, parts: body.Parts, big: len(body.Bytes) > firstRowsMax}
			if f.Check && f.ReadStatus == http.StatusOK && f.ReadArray && !out.big {
				f.CheckResult = h.compareFirstRows(ctx, s, body, events, f.GrantGen)
			}
		}
	}
	h.decideFirstRows(s, f, out)
}

// decideFirstRows is sendFirstRows under the hub's lock.
func (h *sharedHub) decideFirstRows(s *sharedSub, f firstRowsFacts, out *firstRowsOut) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.sendFirstRows(s, f, out)
}

// factsAtSend fills in what the decision reads of the hub and the list at the send: the switch read again, whether the
// list is on the hub and its socket live, its answer, and its cycle now. h.mu is held.
func (h *sharedHub) factsAtSend(s *sharedSub, f *firstRowsFacts) {
	f.SwitchNow = !h.ended && h.shares() && h.m.Shared.Switch.Now().SharesFirstRows(h.key.cluster, h.key.gvr.Resource)
	_, on := h.subs[s]
	f.OnHub = on && !h.ended && s.ctx.Err() == nil
	f.Held, f.Now, f.Until, f.Last = s.held, h.m.sharedClock(), s.until, s.rowsN
	f.GrantGenNow = f.GrantGen
	if rows := h.m.Shared.Rows; rows != nil && rows.GrantChangedSince(s.ctx, f.GrantGen) {
		f.GrantGenNow = f.GrantGen + 1
	}
}

// sendFirstRows is the one place a cycle's first rows go into a socket's queue: ROWS (with its ROWS_END, one place) when
// firstRowsDecision says they go, ROWS_NONE with its reason when it says why not, nothing when it says nothing goes. A
// body past firstRowsMax, which compare mode does not read again, is ROWS_NONE{big} where the decision without compare
// mode would send it. It never waits: a socket with no room owes a RESYNC, which opens a new cycle, as a shared event it
// has no room for does, and goes back to a watch of its own after sharedBehindTimes. h.mu is held.
func (h *sharedHub) sendFirstRows(s *sharedSub, f firstRowsFacts, out *firstRowsOut) {
	h.factsAtSend(s, &f)
	send, none := firstRowsDecision(f)
	switch {
	case send && out == nil:
		send, none = false, noneFailed
	case out != nil && out.big:
		unchecked := f
		unchecked.Check = false
		if would, _ := firstRowsDecision(unchecked); would {
			send, none = false, noneBig
		}
	}
	counted := h.m.sharedMetrics().firstRows
	if !send && none == "" {
		counted.WithLabelValues(rowsDropped, firstRowsDropped(f)).Inc()
		return
	}
	var frame ResponseMessage
	if send {
		frame = s.req.frame("ROWS")
		frame.rows = out
	} else {
		frame = s.req.frame(frameRowsNone)
		frame.Data = rowsNoneData{Reason: none}
	}
	frame.N = f.Cycle
	select {
	case s.sendCh <- &frame:
		s.behind = 0
		if send {
			counted.WithLabelValues(rowsSent, "").Inc()
		} else {
			counted.WithLabelValues(rowsNone, none).Inc()
		}
	default:
		counted.WithLabelValues(rowsDropped, droppedBehind).Inc()
		s.owed, s.owedWhy, s.inTurn = true, resyncBehind, false
		s.behind++
		if s.behind >= sharedBehindTimes {
			h.handOver(s, handoverBehind)
		}
	}
}

// compareFirstRows reads the list again as the person and says whether the one read's body is theirs: same, differ, or
// skipped when the hub told an event of the list between the one read and a moment after the person's (sharedMoveSettle,
// for an event the hub hears late), since what changed and a fault then look alike. A person's read that did not answer
// 200 differs (kubeast:cache read what they may not), except a 403 that the cluster still refuses the list for when asked again, which is skipped (a grant taken away between the two reads). A differ is one log line, with no row in it.
func (h *sharedHub) compareFirstRows(ctx context.Context, s *sharedSub, shared FirstRowsBody, events uint64, grantGen uint64) string {
	group, kind, ns := h.key.gvr.Group, h.key.gvr.Resource, h.key.namespace
	own, why := h.m.Shared.Rows.ReadAsPerson(ctx, group, kind, ns)
	answered := why == "" && own.Status == http.StatusOK
	result := checkDiffer
	switch {
	case ctx.Err() != nil:
		result = checkSkipped
	case answered && bytes.Equal(own.Bytes, shared.Bytes):
		result = checkSame
	case h.m.Shared.Rows.GrantChangedSince(ctx, grantGen):
		// the person's grant was taken away, or a change of roles heard, between the access and now: the two reads may
		// differ for that, and nothing is sent for it either (the decision's generation)
		result = checkSkipped
		slog.Info("first rows: the grant of the person changed during the check; none were sent",
			"skipped_because", "grant", "cluster", h.key.cluster, "resource", kind, "namespace", ns, "person", personHash(s.payload.UserID))
	case answered && (!pause(ctx, sharedMoveSettle) || h.events.Load() != events):
		result = checkSkipped
	case why == "" && own.Status == http.StatusForbidden && h.grantTakenAway(ctx, s):
		// the cluster refused the person's own read and refuses it still when asked again: the grant went between the
		// two reads, not a fault
		result = checkSkipped
		slog.Info("first rows: the person's own read was refused and the cluster refuses the list now; none were sent",
			"skipped_because", "grant", "cluster", h.key.cluster, "resource", kind, "namespace", ns, "person", personHash(s.payload.UserID))
	}
	h.m.sharedMetrics().firstRowsCheck.WithLabelValues(result).Inc()
	if result == checkDiffer {
		slog.Warn("first rows: the one read as kubeast:cache and the person's own read differ; none were sent",
			"cluster", h.key.cluster, "resource", kind, "namespace", ns, "person", personHash(s.payload.UserID),
			"shared_bytes", len(shared.Bytes), "own_bytes", len(own.Bytes), "first_difference", firstDifference(shared.Bytes, own.Bytes),
			"shared_rows", shared.Count, "own_rows", own.Count, "own_status", own.Status, "own_reason", why)
	}
	return result
}

// grantTakenAway drops the answer kept for the person about listing the hub's kind and asks the cluster again: true when
// it now says they may not list it, so a 403 to their own read was a grant taken away; false when it still lets them
// (a read the cluster refused for another reason is a difference) or cannot say.
func (h *sharedHub) grantTakenAway(ctx context.Context, s *sharedSub) bool {
	rows := h.m.Shared.Rows
	group, kind, ns := h.key.gvr.Group, h.key.gvr.Resource, h.key.namespace
	rows.Forget(ctx, group, kind, ns)
	return rows.AccessAgain(ctx, group, kind, ns) == noneRefused
}

// writeFirstRows is the socket's writer writing a cycle's ROWS and its ROWS_END, one after the other. A ROWS is
// {"type":"ROWS","clusterId":…,"path":…,"query":…,"n":…,"data":<rows>} — its head as json.Marshal writes the frame
// without data, the rows as the read wrote them, shared by every socket and not copied for this one (a gorilla write
// past twice its buffer goes out as a frame of its own), then the closing brace. A body of one part is one ROWS whose
// rows are the body; a body cut into parts is one ROWS per part, whose rows are "[", the part's items and "]", and
// between two of them between writes what the socket owes by then. A body past bigwrite.Threshold goes 64 KiB at a time
// holding one of the server's big write places, the HTTP answers' too, the ROWS of its parts as one body. Each write
// has writeWait to go out, so a reader that stops reading is cut within it whatever the body's size. The ROWS_END is a
// frame as any other. An error ends the socket, and a ROWS cut part way never reaches the screen: a WebSocket message
// comes whole or not.
func writeFirstRows(ctx context.Context, conn *websocket.Conn, msg *ResponseMessage, between func() error) error {
	head := *msg
	head.rows, head.Data, head.Error = nil, nil, nil
	b, err := json.Marshal(&head)
	if err != nil {
		return err
	}
	out := &rowsFrames{conn: conn, head: append(b[:len(b)-1], `,"data":`...), between: between}
	body := msg.rows.body
	if parts := msg.rows.parts; len(parts) > 1 {
		out.parts, out.cut, out.at = parts, true, parts[0][0]
		body = body[parts[0][0]:parts[len(parts)-1][1]]
	} else {
		out.parts = [][2]int{{0, len(body)}}
	}
	if err := bigwrite.Write(ctx, out, body); err != nil {
		return err
	}
	if err := out.done(); err != nil {
		return err
	}
	end := ResponseMessage{Type: frameRowsEnd, ClusterID: msg.ClusterID, Path: msg.Path, Query: msg.Query, N: msg.N, Data: rowsEndData{Count: msg.rows.count}}
	data, err := json.Marshal(&end)
	if err != nil {
		return err
	}
	_ = conn.SetWriteDeadline(time.Now().Add(writeWait))
	return conn.WriteMessage(websocket.TextMessage, data)
}

var (
	closingBrace = []byte{'}'}
	openRows     = []byte{'['}
	closeRows    = []byte{']'}
)

// rowsFrames takes the bytes of a body's parts as one stream from the first part's start and writes each part as a ROWS
// of its own: it opens a part's frame at its first byte and closes it after its last, leaves out what is between two
// parts (their comma), and calls between after each part but the last. Each write has writeWait to go out.
type rowsFrames struct {
	conn    *websocket.Conn
	head    []byte   // a ROWS's bytes up to its data
	parts   [][2]int // where each part is in the body
	cut     bool     // the parts are a body's cut: a frame's rows are "[", the part and "]"
	between func() error
	at      int            // where in the body the next byte taken is
	k       int            // the part being written
	w       io.WriteCloser // its frame's writer; nil while none is open
}

func (f *rowsFrames) Write(p []byte) (int, error) {
	n := len(p)
	for len(p) > 0 {
		if f.k == len(f.parts) {
			return n - len(p), errRowsPastParts
		}
		part := f.parts[f.k]
		if f.at < part[0] {
			skip := min(len(p), part[0]-f.at)
			p, f.at = p[skip:], f.at+skip
			continue
		}
		take := min(len(p), part[1]-f.at)
		if err := f.write(p[:take]); err != nil {
			return n - len(p), err
		}
		p, f.at = p[take:], f.at+take
		if f.at == part[1] {
			if err := f.close(); err != nil {
				return n - len(p), err
			}
		}
	}
	return n, nil
}

// write writes b into the open part's frame, opening it first when none is.
func (f *rowsFrames) write(b []byte) error {
	_ = f.conn.SetWriteDeadline(time.Now().Add(writeWait))
	if f.w == nil {
		w, err := f.conn.NextWriter(websocket.TextMessage)
		if err != nil {
			return err
		}
		f.w = w
		if _, err := w.Write(f.head); err != nil {
			return err
		}
		if f.cut {
			if _, err := w.Write(openRows); err != nil {
				return err
			}
		}
	}
	_, err := f.w.Write(b)
	return err
}

// close ends the open part's frame and, after a part that is not the last, calls between.
func (f *rowsFrames) close() error {
	if f.cut {
		if err := f.write(closeRows); err != nil {
			return err
		}
	}
	if err := f.write(closingBrace); err != nil {
		return err
	}
	err := f.w.Close()
	f.w = nil
	f.k++
	if err != nil || f.k == len(f.parts) {
		return err
	}
	return f.between()
}

// done writes the parts the stream held no byte of (an empty body) and says whether every part went.
func (f *rowsFrames) done() error {
	for f.k < len(f.parts) && f.at >= f.parts[f.k][1] {
		if err := f.write(nil); err != nil {
			return err
		}
		if err := f.close(); err != nil {
			return err
		}
	}
	if f.k < len(f.parts) {
		return errRowsPastParts
	}
	return nil
}

var errRowsPastParts = errors.New("first rows: the bytes written are not the parts")

// HubKindGroups are the API groups of the kinds a hub of the cluster's other kinds or of the namespaced kinds follows,
// by resource: what the first rows' reader is asked with (internal/routes holds its table to them).
func HubKindGroups() map[string]string {
	out := map[string]string{}
	for _, group := range []watchKindGroup{watchGroupClusterScoped, watchGroupNamespaced} {
		for _, name := range watchKindGroups[group] {
			gvr := watchKinds[name]
			out[gvr.Resource] = gvr.Group
		}
	}
	return out
}

// personHash names a person in a log line without their id.
func personHash(id string) string {
	sum := sha256.Sum256([]byte(id))
	return hex.EncodeToString(sum[:6])
}

// firstDifference is where a and b first differ (the shorter's length when one starts the other).
func firstDifference(a, b []byte) int {
	n := min(len(a), len(b))
	for i := range n {
		if a[i] != b[i] {
			return i
		}
	}
	return n
}
