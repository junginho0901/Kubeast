package ws

import (
	"context"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"net/url"
	"sync"
	"sync/atomic"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/protectedns"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// SharedChecker, which the k8s Service implements, asks the cluster in ctx as the person in ctx whether they may both
// list and watch a kind, and until when that answer stands; fresh asks again without the answer kept.
type SharedChecker interface {
	SharedReadAnswer(ctx context.Context, group, resource, namespace string, fresh bool) (allowed bool, until time.Time, err error)
}

// Shared is what the live lists of the nodes, of the cluster's other kinds and of the namespaced kinds share their watch
// by. Unset on the Multiplexer, every list watches as its own person, as before.
type Shared struct {
	Feeds sharedwatch.NodeFeeds
	// Namespaces follows the namespaces the overview keeps; nil = a namespaces hub watches them itself, as a hub of the
	// cluster's other kinds does.
	Namespaces sharedwatch.NamespaceFeeds
	// Upstream gives the REST config the hubs of the cluster's other kinds watch with (shared_kinds.go); nil = none of
	// those lists is shared.
	Upstream SharedUpstream
	Checks   SharedChecker
	Switch   *sharedwatch.Sync
	// Audit takes the rows of lists joining and leaving a hub (shared_audit.go); nil = none (tests).
	Audit audit.Writer
	// Rows reads the lists' first rows (shared_first_rows.go); nil = none, a REQUEST's rows read as nothing
	// (features.sharedWatch.firstRows off).
	Rows FirstRows
}

const (
	// sharedSweepEvery is how often a hub asks again the answers about to end and looks at the switch.
	sharedSweepEvery = 5 * time.Second
	// sharedAskAhead: an answer ending within this is asked again, so a check passed over for up to 10 s on the client's
	// rate (turnLimiter) still comes back before the answer ends and no event is held back.
	sharedAskAhead = 20 * time.Second
	// sharedBehindTimes is how many times in a row a socket may have no room for a shared event before its list goes
	// back to a watch of its own.
	sharedBehindTimes = 3
	// sharedFailedTimes is how many checks in a row may fail before a list goes back to a watch of its own.
	sharedFailedTimes = 2
	// sharedLinger is how long a hub with nobody on it stays, so a page opened again finds it.
	sharedLinger = 30 * time.Second
	// sharedAsksAtOnce bounds the checks a replica has out together, over every hub. A list the sweep finds due waits in
	// the replica's queue for the next free place, not for the next sweep, so the cluster's review rate is what bounds
	// how many a second are asked.
	sharedAsksAtOnce = 32
	// sharedNoFeedFor is how long a cluster with no feed to follow sends its lists of the kind to watches of their own
	// before a feed is asked for again.
	sharedNoFeedFor = 10 * time.Second
	// sharedMoveEvery is how often a list that opened while its hub had nothing to follow looks for the hub again, give
	// or take a fifth; a hub is made at most once in sharedNoFeedFor whoever looks.
	sharedMoveEvery = sharedNoFeedFor
	// sharedMoveSettle is the pause between a moving list's watch ending and its join, so the hub's upstream has read what
	// that watch last sent.
	sharedMoveSettle = 500 * time.Millisecond
)

// joinOutcome is what came of a list asking to join its hub.
type joinOutcome int

const (
	// joinNot: not shared — the switch, the person's answer or the audit store said no; a watch of its own, as before.
	joinNot joinOutcome = iota
	// joinedHub: the list is on the hub.
	joinedHub
	// joinNoFeed: everything said yes but the hub had nothing to follow yet; the list follows a watch of its own and
	// moves onto the hub once one is on (ownUntilHub).
	joinNoFeed
)

// Results of a list's move onto its hub (kubeast_ws_shared_moves_total).
const (
	moveJoined = "joined"
	moveKept   = "kept"
)

// Why a list leaves its hub for a watch of its own.
const (
	handoverRefused     = "refused"
	handoverCheckFailed = "check_failed"
	handoverBehind      = "behind"
	handoverSwitchOff   = "switch_off"
	handoverUpstream    = "upstream_stopped"
	handoverPanic       = "panic"
)

// onlyWatch says the query is watch=1 alone (no selector, no notify), which every person reads the same events of.
func onlyWatch(query string) bool {
	q, err := url.ParseQuery(query)
	return err == nil && len(q) == 1 && len(q["watch"]) == 1 && q["watch"][0] == "1"
}

// sharesNodes says whether req is a live node list a hub can follow: the node list's own path, no alias, and a query of
// watch=1 alone.
func sharesNodes(req RequestMessage) bool {
	return req.Path == "/api/v1/nodes" && onlyWatch(req.Query)
}

// sharedKind is a kind whose live lists one hub per cluster (and namespace) may serve: its group of the switch, what its
// watch names, and the namespace its list names ("" = every namespace, or a kind no namespace has).
type sharedKind struct {
	group     string
	gvr       schema.GroupVersionResource
	namespace string
}

// hubKey is a hub's: the cluster, the kind at the version the cluster serves it, and the namespace its watch is in (""
// = every namespace, or a kind no namespace has).
type hubKey struct {
	cluster   string
	gvr       schema.GroupVersionResource
	namespace string
}

var nodesKind = sharedKind{group: sharedwatch.GroupNodes, gvr: watchKinds["nodes"]}

// sharedKindOf is the kind req's list may share a watch of, at the version the API names it: a node list (sharesNodes),
// a list of another kind of the cluster on its own path with watch=1 alone (sharesClusterKind), or a list of a
// namespaced kind, of a namespace or of every namespace, the same way (sharesNamespacedKind). A kind whose condition in
// the kind groups does not hold now is none (holds, kindConditionHolds but in tests).
func sharedKindOf(req RequestMessage, holds func(resource string) bool) (sharedKind, bool) {
	if sharesNodes(req) {
		return nodesKind, true
	}
	var k sharedKind
	if gvr, ok := sharesClusterKind(req); ok {
		k = sharedKind{group: sharedwatch.GroupClusterScoped, gvr: gvr}
	} else if gvr, ns, ok := sharesNamespacedKind(req); ok {
		k = sharedKind{group: sharedwatch.GroupNamespaced, gvr: gvr, namespace: ns}
	} else {
		return sharedKind{}, false
	}
	if !holds(k.gvr.Resource) {
		return sharedKind{}, false
	}
	return k, true
}

// kindHolds is the check of a kind's condition in the kind groups (kindConditionHolds but in tests).
func (m *Multiplexer) kindHolds() func(resource string) bool {
	if m.sharedKindHolds != nil {
		return m.sharedKindHolds
	}
	return kindConditionHolds
}

// joinShared puts req's list on its hub and says what came of it: joinedHub when the switch shares the cluster's lists of
// that kind, the person may list and watch the kind in the namespace the list names, or across the cluster (asked as
// them, allowed with no evaluation error), a hub follows the kind there and the audit store took the join's row;
// joinNoFeed when all of that held but the hub had nothing to follow yet (the informer of the nodes or the namespaces
// not in step, or a kind kubeast:cache could not watch a moment ago); joinNot for anything else — an answer that failed
// too — which leaves the list to a watch of its own, as before. Every gate of the REQUEST has been passed by then. base
// is the socket's audit record (address, actor). handover starts that watch for a list the hub lets go.
func (m *Multiplexer) joinShared(ctx context.Context, clusterID string, req RequestMessage, sendCh chan<- *ResponseMessage, base audit.Record, handover func(watchProgress)) joinOutcome {
	sh := m.Shared
	if sh == nil || m.sharedOff.Load() {
		return joinNot
	}
	k, ok := sharedKindOf(req, m.kindHolds())
	if !ok {
		return joinNot
	}
	id := effectiveClusterID(clusterID)
	if !sh.Switch.Now().SharesKind(id, k.group, k.gvr.Resource) {
		return joinNot
	}
	if k.group != sharedwatch.GroupNodes {
		k.gvr = m.servedVersion(ctx, k.gvr)
	}
	allowed, until, err := sh.Checks.SharedReadAnswer(ctx, k.gvr.Group, k.gvr.Resource, k.namespace, false)
	m.countCheck(allowed, err)
	if err != nil || !allowed || !until.After(m.sharedClock()) {
		return joinNot
	}
	h := m.hubFor(id, k)
	if h == nil {
		return joinNoFeed
	}
	base.Cluster, base.Namespace, base.TargetType, base.TargetID = id, k.namespace, "livelist", k.gvr.Resource
	if !m.joinRow(ctx, base, req, until) {
		return joinNot
	}
	if !h.join(ctx, req, sendCh, until, base, handover) {
		return joinNot
	}
	return joinedHub
}

// ownUntilHub follows a list that would have joined its hub but for the hub having nothing to follow with a watch of its
// own (req, as the list asked, then own), and moves it onto the hub once one is on. The watch is stopped and has sent
// its last frame before the list joins, so the hub's frames come after the join's RESYNC, and the list read again for it
// holds whatever changed in between (an event the hub then tells once more lands on that list as it would after any
// RESYNC). A list the hub does not take then — a refusal, the sharing turned off for it, the audit store — goes on from
// where its watch stopped, as it would have; with nothing to follow again it goes on and looks later. It reports
// whether the list ended on the hub (which then keeps its place; handover is the hub's way back).
func (m *Multiplexer) ownUntilHub(ctx context.Context, clusterID string, req, own RequestMessage, sendCh chan<- *ResponseMessage, base audit.Record, handover func(watchProgress)) bool {
	id := effectiveClusterID(clusterID)
	k, ok := sharedKindOf(req, m.kindHolds())
	if !ok {
		m.runWatch(ctx, req, sendCh)
		return false
	}
	if k.group != sharedwatch.GroupNodes {
		k.gvr = m.servedVersion(ctx, k.gvr)
	}
	next, progress := req, watchProgress{}
	for {
		watchCtx, stop := context.WithCancel(ctx)
		done := make(chan watchProgress, 1)
		go func(r RequestMessage, p watchProgress) { done <- m.runWatchFrom(watchCtx, r, sendCh, p) }(next, progress)
		next = own
		for !m.hubCanTake(id, k) {
			t := time.NewTimer(m.moveWait())
			select {
			case <-done:
				t.Stop()
				stop()
				return false // the watch ended by itself: the socket went, or there was nothing to follow
			case <-t.C:
			}
		}
		stop()
		progress = <-done
		// the hub's upstream reads the same API server a little behind a watch of its own: after this, what the hub
		// tells is what came after the watch's last frame, all but always; what changed meanwhile is in the list read
		// again
		if !pause(ctx, sharedMoveSettle) {
			return false
		}
		// a watch that never had a version read nothing to go on from: going on, it reads the list again
		if progress.version == "" {
			progress.resync = true
		}
		switch m.joinShared(ctx, clusterID, req, sendCh, base, handover) {
		case joinedHub:
			m.sharedMetrics().moves.WithLabelValues(moveJoined).Inc()
			return true
		case joinNot:
			m.sharedMetrics().moves.WithLabelValues(moveKept).Inc()
			m.runWatchFrom(ctx, own, sendCh, progress)
			return false
		}
	}
}

// hubCanTake says whether a list waiting for its hub should try it now: the sharing is on for its kind on the cluster,
// and there is a hub of it whose upstream is on — a feed of the informers once they are in step, or a watch of its own
// once the API server answered it (a hub is made at most once in sharedNoFeedFor, once in sharedRefusedFor after
// kubeast:cache was refused the kind). The person's answer is asked by the join itself.
func (m *Multiplexer) hubCanTake(id string, k sharedKind) bool {
	sh := m.Shared
	if sh == nil || m.sharedOff.Load() || !sh.Switch.Now().SharesKind(id, k.group, k.gvr.Resource) {
		return false
	}
	h := m.hubFor(id, k)
	if h == nil {
		return false
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.on && !h.ended
}

// moveWait is how long a list waiting for its hub waits before it looks again.
func (m *Multiplexer) moveWait() time.Duration {
	if m.sharedMoveWait != nil {
		return m.sharedMoveWait()
	}
	return sharedMoveEvery*4/5 + rand.N(sharedMoveEvery*2/5)
}

func (m *Multiplexer) countCheck(allowed bool, err error) {
	switch {
	case err != nil:
		m.sharedMetrics().checks.WithLabelValues(checkFailed).Inc()
	case allowed:
		m.sharedMetrics().checks.WithLabelValues(checkAllowed).Inc()
	default:
		m.sharedMetrics().checks.WithLabelValues(checkRefused).Inc()
	}
}

func (m *Multiplexer) sharedClock() time.Time {
	if m.sharedNow != nil {
		return m.sharedNow()
	}
	return time.Now()
}

// hubFor is the hub of kind k (in its namespace) on cluster id, made with its upstream when there is none: the
// informers' feed of the nodes or the namespaces, or a watch of its own (shared_kinds.go). nil when the cluster has nothing to follow, which is not
// asked again until noFeed says, so a crowd arriving while the informers are not in step waits for them once and not
// once each.
func (m *Multiplexer) hubFor(id string, k sharedKind) *sharedHub {
	key := hubKey{cluster: id, gvr: k.gvr, namespace: k.namespace}
	m.hubMu.Lock()
	defer m.hubMu.Unlock()
	if h := m.hubs[key]; h != nil && !h.isEnded() {
		return h
	}
	if until, ok := m.noFeed[key]; ok && m.sharedClock().Before(until) {
		return nil
	}
	h := &sharedHub{m: m, key: key, group: k.group, subs: map[*sharedSub]struct{}{}, done: make(chan struct{}), idleSince: m.sharedClock()}
	if w := m.Shared.Audit; w != nil {
		if m.rowQueue == nil {
			m.rowQueue = newSharedRowQueue(sharedRowsQueued, w)
		}
		h.rows = m.rowQueue
	}
	if !h.start() {
		m.noFeedFor(key, sharedNoFeedFor)
		return nil
	}
	delete(m.noFeed, key)
	if m.hubs == nil {
		m.hubs = map[hubKey]*sharedHub{}
	}
	m.hubs[key] = h
	if m.hubKick == nil {
		m.hubKick = make(chan struct{}, 1)
	}
	if !m.sweeping {
		m.sweeping = true
		go m.sweepHubs(m.hubKick)
	}
	return h
}

// noFeedFor keeps key's lists on watches of their own for d. hubMu is held.
func (m *Multiplexer) noFeedFor(key hubKey, d time.Duration) {
	if m.noFeed == nil {
		m.noFeed = map[hubKey]time.Time{}
	}
	m.noFeed[key] = m.sharedClock().Add(d)
}

// start gives h its upstream and says whether it has one: a feed of the overview informers, which is on as it starts,
// or a watch of its own, which is on once the API server answers it (follow). hubMu is held.
func (h *sharedHub) start() bool {
	ctx := cluster.WithID(context.Background(), cluster.ID(h.key.cluster))
	handler := sharedwatch.Handler{Event: h.event, Ended: h.feedEnded}
	var feed sharedwatch.Following
	var ok bool
	switch {
	case h.key.gvr.Resource == "nodes":
		feed, ok = h.m.Shared.Feeds.FollowNodes(ctx, handler)
	case h.key.gvr.Resource == "namespaces" && h.m.Shared.Namespaces != nil:
		feed, ok = h.m.Shared.Namespaces.FollowNamespaces(ctx, handler)
	default:
		return h.startWatch(ctx)
	}
	if !ok {
		return false
	}
	h.mu.Lock()
	h.feed, h.on = feed, true
	ended := h.ended
	h.mu.Unlock()
	if ended {
		// the feed ended before the hub was kept: nothing follows it
		feed.Stop()
		return false
	}
	return true
}

func (h *sharedHub) isEnded() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.ended
}

// forgetHub drops h from the hubs, if it is still there.
func (m *Multiplexer) forgetHub(h *sharedHub) {
	m.hubMu.Lock()
	defer m.hubMu.Unlock()
	if m.hubs[h.key] == h {
		delete(m.hubs, h.key)
	}
}

// KickSharedHubs makes the replica's sweep look at every hub's switch now (a new reading of it).
func (m *Multiplexer) KickSharedHubs() {
	m.hubMu.Lock()
	defer m.hubMu.Unlock()
	if m.hubKick == nil {
		return
	}
	select {
	case m.hubKick <- struct{}{}:
	default:
	}
}

// sharedCounts is how many hubs there are and how many lists are on them.
func (m *Multiplexer) sharedCounts() (hubs, lists int) {
	for _, c := range m.sharedCountsByKind() {
		hubs += c[0]
		lists += c[1]
	}
	return hubs, lists
}

// sharedCountsByKind is, by resource, how many hubs there are and how many lists are on them.
func (m *Multiplexer) sharedCountsByKind() map[string][2]int {
	counts := map[string][2]int{}
	for k, n := range m.sharedCountsByScope() {
		c := counts[k[0]]
		counts[k[0]] = [2]int{c[0] + n[0], c[1] + n[1]}
	}
	return counts
}

// sharedCountsByScope is, by resource and the scope of the hub's watch (hubKey.scope), how many hubs there are and how
// many lists are on them.
func (m *Multiplexer) sharedCountsByScope() map[[2]string][2]int {
	m.hubMu.Lock()
	all := make([]*sharedHub, 0, len(m.hubs))
	for _, h := range m.hubs {
		all = append(all, h)
	}
	m.hubMu.Unlock()
	counts := map[[2]string][2]int{}
	for _, h := range all {
		k := [2]string{h.key.gvr.Resource, h.key.scope()}
		h.mu.Lock()
		c := counts[k]
		counts[k] = [2]int{c[0] + 1, c[1] + len(h.subs)}
		h.mu.Unlock()
	}
	return counts
}

// sharedHub sends one cluster's events of one kind to every live list of it on the hub. Its lists hold no goroutine and
// no watch of their own: the upstream's goroutine tells each event once, and the replica's one sweep (sweepHubs) asks
// the answers again for every hub.
type sharedHub struct {
	m     *Multiplexer
	key   hubKey
	group string
	done  chan struct{}
	// rows is the replica's queue of the audit rows of lists that left a hub; nil without an audit store.
	rows *sharedRowQueue
	// stop ends the hub's own watch (shared_kinds.go); nil for a hub on a feed.
	stop context.CancelFunc
	// rules are the guarded namespaces the hub of a namespaced kind across every namespace asks of each event
	// (readRules); nil for every other hub.
	rules atomic.Pointer[protectedns.Namespaces]

	mu    sync.Mutex
	feed  sharedwatch.Following
	subs  map[*sharedSub]struct{}
	ended bool
	// on says the upstream tells what happens from now on: a feed always, a watch of its own once the API server
	// answered it and until it has to open again from no version. A list joining meanwhile gets its RESYNC once on.
	on bool
	// last is the version of the last event told that a watch may go on from, "" when there is none (a list's).
	last string
	// idleSince is when the hub's last list left, zero while it has one.
	idleSince time.Time
	// events counts the events the hub told, which compare mode reads around its two reads (compareFirstRows).
	events atomic.Uint64
}

// sharedSub is one live list on a hub.
type sharedSub struct {
	ctx context.Context // the subscription's, with its person and cluster
	// payload is the person's, which the guarded namespaces' rule reads (protectedGate).
	payload auth.TokenPayload
	req     RequestMessage
	sendCh  chan<- *ResponseMessage
	// until is when the earlier of the person's two answers ends; no event goes to the list from then on.
	until time.Time
	// cursor is the version of the last event put into the list's queue (or of the last the hub had told when it last
	// sent the list a RESYNC): a watch of its own goes on from there. "" = none, which opens from no version.
	cursor string
	// owed says a RESYNC is owed (the join's, after the socket had no room, after an answer came back, or after the hub's
	// watch had to open again), owedWhy which. inTurn says it waits for its turn in the RESYNCs spread after such an
	// opening (spreadResyncs), and goes to none before.
	owed    bool
	owedWhy string
	inTurn  bool
	// base is the audit record of the list's rows: the socket's address and actor, the cluster, the kind.
	base audit.Record
	// held says the answer ended and none has come since: events are neither sent nor kept for the list.
	held     bool
	behind   int  // times in a row the socket had no room
	failed   int  // checks in a row that failed
	asking   bool // a check of the list is out; a sweep does not send another
	handover func(watchProgress)
	unhook   func() bool
	// rows says the list asked for its first rows and they are on (shared_first_rows.go): each RESYNC it is sent opens
	// a cycle, rowsN the last, and rowsCancel lets go of that cycle's read.
	rows       bool
	rowsN      int
	rowsCancel context.CancelFunc
}

// sharedFrame is a shared event's DATA, made once for every list: only tell reads rowBytes, to put them into a socket's
// queue (TestSharedFramesGoIntoQueuesOnlyThroughTell). refused, when set, says whether the guarded namespaces' rule
// refuses a list the event (protectedGate).
type sharedFrame struct {
	rowBytes json.RawMessage
	version  string
	refused  func(s *sharedSub) bool
}

func (h *sharedHub) shares() bool {
	return h.m.Shared.Switch.Now().SharesKind(h.key.cluster, h.group, h.key.gvr.Resource)
}

func (h *sharedHub) join(ctx context.Context, req RequestMessage, sendCh chan<- *ResponseMessage, until time.Time, base audit.Record, handover func(watchProgress)) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	// The switch read again under the hub's lock: a reading that turned it off since the list passed it hands it over.
	if h.ended || !h.shares() {
		return false
	}
	payload, _ := auth.FromContext(ctx)
	s := &sharedSub{ctx: ctx, payload: payload, req: req, sendCh: sendCh, until: until, cursor: h.last, owed: true, owedWhy: resyncJoin, base: base, handover: handover,
		rows: req.Rows && h.m.firstRowsOn()}
	// On the hub before its RESYNC, whose first rows go only to a list on it.
	h.subs[s] = struct{}{}
	h.idleSince = time.Time{}
	if h.on {
		// From here on it hears every event; the list read again after this RESYNC holds what came before.
		h.resync(s)
	} else {
		// Its RESYNC waits for the watch to be on, or the list read again could miss what comes before it.
		s.cursor = ""
	}
	s.unhook = context.AfterFunc(ctx, func() { h.leave(s) })
	return true
}

func (h *sharedHub) leave(s *sharedSub) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, on := h.subs[s]; !on {
		return
	}
	delete(h.subs, s)
	if len(h.subs) == 0 {
		h.idleSince = h.m.sharedClock()
	}
}

// event tells every list on the hub one event of the upstream, its row made once.
func (h *sharedHub) event(e sharedwatch.Event) {
	defer func() {
		if r := recover(); r != nil {
			logPanic("shared live list panicked: its lists go back to watches of their own and nothing is shared here any more", r, "cluster", h.key.cluster, "resource", h.key.gvr.Resource)
			h.m.sharedOff.Store(true)
			h.end(handoverPanic)
		}
	}()
	resource := h.key.gvr.Resource
	h.m.sharedMetrics().upstream.WithLabelValues(resource).Inc()
	if h.misplaced(e.Object) {
		h.m.countMisplaced(resource)
		return
	}
	h.events.Add(1)
	// resource is gvr.Resource, as forwardEvents makes the row: a list on an alias's path reads the kind's row.
	data, err := json.Marshal(map[string]interface{}{"type": string(e.Type), "object": objectToInfo(resource, e.Object)})
	if err != nil {
		return
	}
	f := sharedFrame{rowBytes: data, refused: h.protectedGate(e.Object.GetNamespace())}
	if !e.Listed {
		f.version = e.Object.GetResourceVersion()
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.ended {
		return
	}
	now := h.m.sharedClock()
	sent := 0
	for s := range h.subs {
		if h.tell(s, f, now) {
			sent++
		}
	}
	h.m.sharedMetrics().sent.WithLabelValues(resource).Add(float64(sent))
	// After the lists: one sent a RESYNC above reads its list after this event, so going on from the one before it
	// tells this event once more and loses none.
	h.last = f.version
}

// tell is the one place a shared event goes into a socket's queue, after that list's answer is checked, and says
// whether it went. It never waits.
func (h *sharedHub) tell(s *sharedSub, f sharedFrame, now time.Time) bool {
	if !now.Before(s.until) {
		s.held = true
		h.m.sharedMetrics().withheld.WithLabelValues(withheldNoAnswer).Inc()
		return false
	}
	if f.refused != nil && f.refused(s) {
		h.m.sharedMetrics().withheld.WithLabelValues(withheldProtected).Inc()
		return false
	}
	// A list waiting for its turn after the watch opened again gets the events meanwhile, on the list it has; its
	// RESYNC reads it again after them.
	if s.owed && !s.inTurn && !h.resync(s) {
		h.m.sharedMetrics().withheld.WithLabelValues(withheldBehind).Inc()
		return false
	}
	// A first rows' cycle the RESYNC opened and closed at once with no room for it may have handed the list over.
	if s.rows {
		if _, on := h.subs[s]; !on {
			return false
		}
	}
	frame := s.req.frame("DATA")
	frame.Data = f.rowBytes
	select {
	case s.sendCh <- &frame:
		s.cursor = f.version
		s.behind = 0
		return true
	default:
		h.m.sharedMetrics().withheld.WithLabelValues(withheldBehind).Inc()
		s.owed, s.owedWhy, s.inTurn = true, resyncBehind, false
		s.behind++
		if s.behind >= sharedBehindTimes {
			h.handOver(s, handoverBehind)
		}
		return false
	}
}

// resync sends s the RESYNC it is owed, if its socket has room, and goes on from what the hub last told. For a list that
// asked for its first rows the RESYNC opens the next cycle (openFirstRows).
func (h *sharedHub) resync(s *sharedSub) bool {
	f := s.req.frame("RESYNC")
	n := 0
	if s.rows {
		n = s.rowsN + 1
		f.N, f.Data = n, resyncRowsData{Rows: true}
	}
	select {
	case s.sendCh <- &f:
		h.m.sharedMetrics().resyncs.WithLabelValues(s.owedWhy).Inc()
		s.owed, s.inTurn = false, false
		s.cursor = h.last
		if n > 0 {
			h.openFirstRows(s, n)
		}
		return true
	default:
		return false
	}
}

// handOver lets s go to a watch of its own, which goes on from its cursor: no event of the hub reaches it from here on.
// A list owed a RESYNC gets it once that watch is on, and one with no cursor opens from no version and gets one too,
// as a new list's watch does.
func (h *sharedHub) handOver(s *sharedSub, why string) {
	delete(h.subs, s)
	if s.unhook != nil {
		s.unhook()
	}
	if s.rowsCancel != nil {
		s.rowsCancel()
	}
	if len(h.subs) == 0 {
		h.idleSince = h.m.sharedClock()
	}
	from := "version"
	if s.cursor == "" {
		from = "no_version"
	}
	h.m.sharedMetrics().handovers.WithLabelValues(why, from).Inc()
	h.queueRow(s, why)
	s.handover(watchProgress{version: s.cursor, on: true, resync: s.owed || s.cursor == ""})
}

// feedEnded hands every list over: the informer behind the feed stopped or was refused.
func (h *sharedHub) feedEnded() { h.end(handoverUpstream) }

// end hands every list over and stops the hub.
func (h *sharedHub) end(why string) {
	h.mu.Lock()
	if h.ended {
		h.mu.Unlock()
		return
	}
	h.ended = true
	for s := range h.subs {
		h.handOver(s, why)
	}
	feed := h.feed
	h.mu.Unlock()
	close(h.done)
	if h.stop != nil {
		h.stop()
	}
	h.m.forgetHub(h)
	if feed != nil {
		feed.Stop()
	}
}

// sweepHubs is the replica's one sweep of every hub, every sharedSweepEvery and at once when kick says the switch was
// read anew: no hub holds a goroutine of its own for it. It ends once there is no hub, and the next hub starts it again.
func (m *Multiplexer) sweepHubs(kick <-chan struct{}) {
	t := time.NewTicker(sharedSweepEvery)
	defer t.Stop()
	for {
		select {
		case <-t.C:
		case <-kick:
		}
		m.hubMu.Lock()
		if len(m.hubs) == 0 {
			m.sweeping = false
			m.hubMu.Unlock()
			return
		}
		hubs := make([]*sharedHub, 0, len(m.hubs))
		for _, h := range m.hubs {
			hubs = append(hubs, h)
		}
		m.hubMu.Unlock()
		for _, h := range hubs {
			m.sweepHub(h)
		}
	}
}

// sweepHub is one sweep of h by the replica's sweep: the lists it finds due go into the replica's queue of checks.
func (m *Multiplexer) sweepHub(h *sharedHub) {
	for _, s := range h.sweepOnce() {
		m.askLater(h, s)
	}
}

// sweepOnce hands every list over when the switch no longer shares the cluster's lists of the kind, lets go of the first
// rows' reads under way when it no longer sends first rows of the kind, sends the RESYNCs owed, keeps the informer in
// use, stops a hub left with nobody, and returns the lists whose answers end within sharedAskAhead and are not being
// asked already, marked as asked. A hub that panics hands its lists over and ends, as one whose event panics does.
func (h *sharedHub) sweepOnce() (ask []*sharedSub) {
	defer func() {
		if r := recover(); r != nil {
			logPanic("shared live list's sweep panicked: its lists go back to watches of their own and nothing is shared here any more", r, "cluster", h.key.cluster, "resource", h.key.gvr.Resource)
			h.m.sharedOff.Store(true)
			h.end(handoverPanic)
			ask = nil
		}
	}()
	shares := h.shares()
	// first rows turned off let go of the cycles' reads, whose decision then says off
	firstRows := h.m.Shared.Switch.Now().SharesFirstRows(h.key.cluster, h.key.gvr.Resource)
	h.readRules()
	h.mu.Lock()
	if h.ended {
		h.mu.Unlock()
		return nil
	}
	now := h.m.sharedClock()
	for s := range h.subs {
		if !shares {
			h.handOver(s, handoverSwitchOff)
			continue
		}
		if !firstRows && s.rowsCancel != nil {
			s.rowsCancel()
			s.rowsCancel = nil
		}
		if s.owed && !s.held && !s.inTurn && h.on {
			h.resync(s)
		}
		if s.until.Sub(now) < sharedAskAhead && !s.asking {
			s.asking = true
			ask = append(ask, s)
		}
	}
	idle := len(h.subs) == 0 && !h.idleSince.IsZero() && now.Sub(h.idleSince) >= sharedLinger
	if len(h.subs) > 0 && h.feed != nil {
		h.feed.Touch()
	}
	h.mu.Unlock()
	if idle {
		h.endIfIdle()
		return nil
	}
	return ask
}

// GrantsChanged (k8s.Service.OnGrantsChanged) is told the answers kept about the people a binding names, or about every
// person of cluster (all), were dropped: the lists of those people on a hub stop receiving events at once and ask the
// cluster again, a refusal handing the list to a watch of its own. A change that reaches more than sharedAsksAtOnce
// lists of a hub, or every list, does not stop them: their answers are asked again by the next sweep, within
// sharedSweepEvery, and events go on meanwhile (the first rows are held by the grant generation).
func (m *Multiplexer) GrantsChanged(cluster string, users, groups map[string]bool, all bool) {
	m.hubMu.Lock()
	hubs := make([]*sharedHub, 0, len(m.hubs))
	for _, h := range m.hubs {
		if h.key.cluster == cluster {
			hubs = append(hubs, h)
		}
	}
	m.hubMu.Unlock()
	for _, h := range hubs {
		h.grantsChanged(users, groups, all)
	}
}

func (h *sharedHub) grantsChanged(users, groups map[string]bool, all bool) {
	h.mu.Lock()
	if h.ended {
		h.mu.Unlock()
		return
	}
	var hit []*sharedSub
	for s := range h.subs {
		if all {
			hit = append(hit, s)
			continue
		}
		user, of := s.payload.Impersonation(h.key.cluster)
		if users[user] {
			hit = append(hit, s)
			continue
		}
		for _, g := range of {
			if groups[g] {
				hit = append(hit, s)
				break
			}
		}
	}
	now := h.m.sharedClock()
	var ask []*sharedSub
	for _, s := range hit {
		if all || len(hit) > sharedAsksAtOnce {
			if s.until.After(now.Add(sharedAskAhead)) {
				s.until = now.Add(sharedAskAhead)
			}
			continue
		}
		s.until = now
		s.asking = true
		ask = append(ask, s)
	}
	h.mu.Unlock()
	for _, s := range ask {
		h.m.askLater(h, s)
	}
}

// endIfIdle stops the hub unless a list joined since the sweep found it empty.
func (h *sharedHub) endIfIdle() {
	h.mu.Lock()
	empty := len(h.subs) == 0
	h.mu.Unlock()
	if empty {
		h.end(handoverSwitchOff)
	}
}

// sharedAsk is a list waiting in the replica's queue for its person to be asked again.
type sharedAsk struct {
	h *sharedHub
	s *sharedSub
}

// askLater puts s in the replica's queue of checks and starts a goroutine to ask it while fewer than sharedAsksAtOnce
// are asking: the sweep never waits for a check, and each goroutine asks the next list in the queue as soon as its
// check is answered, ending when the queue is empty.
func (m *Multiplexer) askLater(h *sharedHub, s *sharedSub) {
	m.hubMu.Lock()
	m.askQueue = append(m.askQueue, sharedAsk{h: h, s: s})
	start := m.askers < sharedAsksAtOnce
	if start {
		m.askers++
	}
	m.hubMu.Unlock()
	if start {
		go m.askQueued()
	}
}

// askQueued asks the lists of the replica's queue one after another until it is empty. A list whose socket went or
// whose hub ended meanwhile is passed without a check.
func (m *Multiplexer) askQueued() {
	for {
		m.hubMu.Lock()
		if len(m.askQueue) == 0 {
			m.askers--
			m.askQueue = nil
			m.hubMu.Unlock()
			return
		}
		next := m.askQueue[0]
		m.askQueue[0] = sharedAsk{}
		m.askQueue = m.askQueue[1:]
		m.hubMu.Unlock()
		if next.s.ctx.Err() != nil || next.h.isEnded() {
			next.h.notAsked(next.s)
			continue
		}
		next.h.askOne(next.s)
	}
}

// askOne asks s's person again, without the answer kept, for no longer than sharedAskAhead (by then the answer it
// would renew has ended), and applies the answer.
func (h *sharedHub) askOne(s *sharedSub) {
	defer func() {
		if r := recover(); r != nil {
			logPanic("shared live list's check panicked: the list goes back to a watch of its own", r, "cluster", h.key.cluster, "resource", h.key.gvr.Resource)
			h.answered(s, false, time.Time{}, errCheckPanicked)
		}
	}()
	ctx, cancel := context.WithTimeout(s.ctx, sharedAskAhead)
	defer cancel()
	allowed, until, err := h.m.Shared.Checks.SharedReadAnswer(ctx, h.key.gvr.Group, h.key.gvr.Resource, h.key.namespace, true)
	h.answered(s, allowed, until, err)
}

// errCheckPanicked is a check that panicked: it counts as one that failed.
var errCheckPanicked = errors.New("the check panicked")

// notAsked takes back the mark of a list passed without a check: a later sweep asks it, if it is still on the hub.
func (h *sharedHub) notAsked(s *sharedSub) {
	h.mu.Lock()
	s.asking = false
	h.mu.Unlock()
}

// answered applies a new answer: a refusal hands the list over (its own watch then says what the cluster says), a
// failure counts until sharedFailedTimes, and an allow goes on — with a RESYNC when events were held back meanwhile.
func (h *sharedHub) answered(s *sharedSub, allowed bool, until time.Time, err error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	s.asking = false
	if _, on := h.subs[s]; !on || h.ended || s.ctx.Err() != nil {
		return
	}
	h.m.countCheck(allowed, err)
	switch {
	case err != nil:
		s.failed++
		if s.failed >= sharedFailedTimes {
			h.handOver(s, handoverCheckFailed)
		}
	case !allowed:
		h.handOver(s, handoverRefused)
	default:
		s.failed = 0
		s.until = until
		if s.held {
			s.held = false
			s.owed, s.owedWhy, s.inTurn = true, resyncAnswerGap, false
			if h.on {
				h.resync(s)
			}
		}
	}
}

// sharedResyncSpreadDefault is how long the RESYNCs of every list on a hub whose watch opened again from no version are
// spread over: each list reads its list again, as the person, and all at once that is a crowd of reads.
const sharedResyncSpreadDefault = 3 * time.Second

func (m *Multiplexer) sharedResyncSpread() time.Duration {
	if m.sharedSpread > 0 {
		return m.sharedSpread
	}
	return sharedResyncSpreadDefault
}

// spreadResyncs sends the RESYNC each of subs waits its turn for, one after another across sharedResyncSpread, in an
// order of their own; one already handed over, gone or sent one since is passed.
func (h *sharedHub) spreadResyncs(subs []*sharedSub) {
	rand.Shuffle(len(subs), func(i, j int) { subs[i], subs[j] = subs[j], subs[i] })
	step := h.m.sharedResyncSpread() / time.Duration(len(subs))
	t := time.NewTimer(step)
	defer t.Stop()
	for i, s := range subs {
		if i > 0 {
			t.Reset(step)
		}
		select {
		case <-h.done:
			return
		case <-t.C:
		}
		h.mu.Lock()
		if _, on := h.subs[s]; on && s.inTurn && h.on && !h.ended {
			s.inTurn = false
			if !s.held {
				h.resync(s)
			}
		}
		h.mu.Unlock()
	}
}
