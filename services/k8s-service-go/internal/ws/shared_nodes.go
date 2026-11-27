package ws

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/url"
	"sync"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// SharedChecker, which the k8s Service implements, asks the cluster in ctx as the person in ctx whether they may both
// list and watch a kind, and until when that answer stands; fresh asks again without the answer kept.
type SharedChecker interface {
	SharedReadAnswer(ctx context.Context, group, resource, namespace string, fresh bool) (allowed bool, until time.Time, err error)
}

// Shared is what the live node lists share their watch by. Unset on the Multiplexer, every list watches as its own
// person, as before.
type Shared struct {
	Feeds  sharedwatch.NodeFeeds
	Checks SharedChecker
	Switch *sharedwatch.Sync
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
	// sharedAsksAtOnce bounds the checks one sweep sends together; the cluster's review rate bounds them too.
	sharedAsksAtOnce = 8
	// sharedNoFeedFor is how long a cluster with no feed to follow sends its node lists to watches of their own before
	// a feed is asked for again.
	sharedNoFeedFor = 10 * time.Second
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

// sharesNodes says whether req is a live node list a hub can follow: the node list's own path, no alias, and a query of
// watch=1 alone (no selector, no notify), which every person reads the same events of.
func sharesNodes(req RequestMessage) bool {
	if req.Path != "/api/v1/nodes" {
		return false
	}
	q, err := url.ParseQuery(req.Query)
	return err == nil && len(q) == 1 && len(q["watch"]) == 1 && q["watch"][0] == "1"
}

// joinedShared puts req's list on its cluster's node hub and reports whether it did: the switch shares the cluster's
// node lists, the person may list and watch nodes across the cluster (asked as them, allowed with no evaluation error),
// and a hub follows the cluster's node watch. Anything else — an answer that failed too — leaves the list to a watch of
// its own, as before. Every gate of the REQUEST has been passed by then. handover starts that watch for a list the hub
// lets go.
func (m *Multiplexer) joinedShared(ctx context.Context, clusterID string, req RequestMessage, sendCh chan<- *ResponseMessage, handover func(watchProgress)) bool {
	sh := m.Shared
	if sh == nil || m.sharedOff.Load() || !sharesNodes(req) {
		return false
	}
	id := effectiveClusterID(clusterID)
	if !sh.Switch.Now().Shares(id, sharedwatch.GroupNodes) {
		return false
	}
	allowed, until, err := sh.Checks.SharedReadAnswer(ctx, "", "nodes", "", false)
	if err != nil || !allowed || !until.After(m.sharedClock()) {
		return false
	}
	h := m.nodeHubFor(id)
	return h != nil && h.join(ctx, req, sendCh, until, handover)
}

func (m *Multiplexer) sharedClock() time.Time {
	if m.sharedNow != nil {
		return m.sharedNow()
	}
	return time.Now()
}

// nodeHubFor is cluster id's node hub, made with its feed when there is none; nil when the cluster has no feed to follow,
// which is not asked again for sharedNoFeedFor, so a crowd arriving while the informers are not in step waits for them
// once and not once each.
func (m *Multiplexer) nodeHubFor(id string) *nodeHub {
	m.hubMu.Lock()
	defer m.hubMu.Unlock()
	if h := m.hubs[id]; h != nil && !h.isEnded() {
		return h
	}
	if at, ok := m.noFeed[id]; ok && m.sharedClock().Sub(at) < sharedNoFeedFor {
		return nil
	}
	h := &nodeHub{m: m, cluster: id, subs: map[*sharedSub]struct{}{}, kick: make(chan struct{}, 1), done: make(chan struct{}), idleSince: m.sharedClock()}
	feed, ok := m.Shared.Feeds.FollowNodes(cluster.WithID(context.Background(), cluster.ID(id)), sharedwatch.Handler{Event: h.event, Ended: h.feedEnded})
	if !ok {
		if m.noFeed == nil {
			m.noFeed = map[string]time.Time{}
		}
		m.noFeed[id] = m.sharedClock()
		return nil
	}
	delete(m.noFeed, id)
	h.mu.Lock()
	h.feed = feed
	ended := h.ended
	h.mu.Unlock()
	if ended {
		// the feed ended before the hub was kept: nothing follows it
		feed.Stop()
		return nil
	}
	if m.hubs == nil {
		m.hubs = map[string]*nodeHub{}
	}
	m.hubs[id] = h
	go h.sweepLoop()
	return h
}

func (h *nodeHub) isEnded() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.ended
}

// forgetHub drops h from the hubs, if it is still there.
func (m *Multiplexer) forgetHub(h *nodeHub) {
	m.hubMu.Lock()
	defer m.hubMu.Unlock()
	if m.hubs[h.cluster] == h {
		delete(m.hubs, h.cluster)
	}
}

// KickSharedHubs makes every hub look at the switch now (a new reading of it).
func (m *Multiplexer) KickSharedHubs() {
	m.hubMu.Lock()
	defer m.hubMu.Unlock()
	for _, h := range m.hubs {
		select {
		case h.kick <- struct{}{}:
		default:
		}
	}
}

// sharedCounts is how many hubs there are and how many lists are on them.
func (m *Multiplexer) sharedCounts() (hubs, lists int) {
	m.hubMu.Lock()
	all := make([]*nodeHub, 0, len(m.hubs))
	for _, h := range m.hubs {
		all = append(all, h)
	}
	m.hubMu.Unlock()
	for _, h := range all {
		h.mu.Lock()
		lists += len(h.subs)
		h.mu.Unlock()
	}
	return len(all), lists
}

// nodeHub sends one cluster's node events to every live node list on it. Its lists hold no goroutine and no watch of
// their own: the feed's goroutine tells each event once, and one sweep goroutine asks the answers again.
type nodeHub struct {
	m       *Multiplexer
	cluster string
	kick    chan struct{}
	done    chan struct{}

	mu    sync.Mutex
	feed  sharedwatch.Following
	subs  map[*sharedSub]struct{}
	ended bool
	// last is the version of the last event told that a watch may go on from, "" when there is none (a list's).
	last string
	// idleSince is when the hub's last list left, zero while it has one.
	idleSince time.Time
}

// sharedSub is one live list on a hub.
type sharedSub struct {
	ctx    context.Context // the subscription's, with its person and cluster
	req    RequestMessage
	sendCh chan<- *ResponseMessage
	// until is when the earlier of the person's two answers ends; no event goes to the list from then on.
	until time.Time
	// cursor is the version of the last event put into the list's queue (or of the last the hub had told when it last
	// sent the list a RESYNC): a watch of its own goes on from there. "" = none, which opens from no version.
	cursor string
	// owed says a RESYNC is owed (the join's, after the socket had no room, or after an answer came back).
	owed bool
	// held says the answer ended and none has come since: events are neither sent nor kept for the list.
	held     bool
	behind   int // times in a row the socket had no room
	failed   int // checks in a row that failed
	handover func(watchProgress)
	unhook   func() bool
}

// sharedFrame is a shared event's DATA, made once for every list: only tell reads rowBytes, to put them into a socket's
// queue (TestSharedFramesGoIntoQueuesOnlyThroughTell).
type sharedFrame struct {
	rowBytes json.RawMessage
	version  string
}

func (h *nodeHub) join(ctx context.Context, req RequestMessage, sendCh chan<- *ResponseMessage, until time.Time, handover func(watchProgress)) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	// The switch read again under the hub's lock: a reading that turned it off since the list passed it hands it over.
	if h.ended || !h.m.Shared.Switch.Now().Shares(h.cluster, sharedwatch.GroupNodes) {
		return false
	}
	s := &sharedSub{ctx: ctx, req: req, sendCh: sendCh, until: until, cursor: h.last, owed: true, handover: handover}
	// From here on it hears every event; the list read again after this RESYNC holds what came before.
	h.resync(s)
	h.subs[s] = struct{}{}
	h.idleSince = time.Time{}
	s.unhook = context.AfterFunc(ctx, func() { h.leave(s) })
	return true
}

func (h *nodeHub) leave(s *sharedSub) {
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

// event tells every list on the hub one event of the feed, its row made once.
func (h *nodeHub) event(e sharedwatch.Event) {
	defer func() {
		if r := recover(); r != nil {
			logPanic("shared node list panicked: its lists go back to watches of their own and nothing is shared here any more", r, "cluster", h.cluster)
			h.m.sharedOff.Store(true)
			h.end(handoverPanic)
		}
	}()
	data, err := json.Marshal(map[string]interface{}{"type": string(e.Type), "object": objectToInfo("nodes", e.Object)})
	if err != nil {
		return
	}
	f := sharedFrame{rowBytes: data}
	if !e.Listed {
		f.version = e.Object.GetResourceVersion()
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.ended {
		return
	}
	now := h.m.sharedClock()
	for s := range h.subs {
		h.tell(s, f, now)
	}
	// After the lists: one sent a RESYNC above reads its list after this event, so going on from the one before it
	// tells this event once more and loses none.
	h.last = f.version
}

// tell is the one place a shared event goes into a socket's queue, after that list's answer is checked. It never waits.
func (h *nodeHub) tell(s *sharedSub, f sharedFrame, now time.Time) {
	if !now.Before(s.until) {
		s.held = true
		return
	}
	if s.owed && !h.resync(s) {
		return
	}
	frame := s.req.frame("DATA")
	frame.Data = f.rowBytes
	select {
	case s.sendCh <- &frame:
		s.cursor = f.version
		s.behind = 0
	default:
		s.owed = true
		s.behind++
		if s.behind >= sharedBehindTimes {
			h.handOver(s, handoverBehind)
		}
	}
}

// resync sends s the RESYNC it is owed, if its socket has room, and goes on from what the hub last told.
func (h *nodeHub) resync(s *sharedSub) bool {
	f := s.req.frame("RESYNC")
	select {
	case s.sendCh <- &f:
		s.owed = false
		s.cursor = h.last
		return true
	default:
		return false
	}
}

// handOver lets s go to a watch of its own, which goes on from its cursor: no event of the hub reaches it from here on.
// A list owed a RESYNC gets it once that watch is on, and one with no cursor opens from no version and gets one too,
// as a new list's watch does.
func (h *nodeHub) handOver(s *sharedSub, why string) {
	delete(h.subs, s)
	if s.unhook != nil {
		s.unhook()
	}
	if len(h.subs) == 0 {
		h.idleSince = h.m.sharedClock()
	}
	slog.Debug("shared node list handed over", "cluster", h.cluster, "reason", why, "from_version", s.cursor != "")
	s.handover(watchProgress{version: s.cursor, on: true, resync: s.owed || s.cursor == ""})
}

// feedEnded hands every list over: the informer behind the feed stopped or was refused.
func (h *nodeHub) feedEnded() { h.end(handoverUpstream) }

// end hands every list over and stops the hub.
func (h *nodeHub) end(why string) {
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
	h.m.forgetHub(h)
	if feed != nil {
		feed.Stop()
	}
}

func (h *nodeHub) sweepLoop() {
	t := time.NewTicker(sharedSweepEvery)
	defer t.Stop()
	for {
		select {
		case <-h.done:
			return
		case <-t.C:
		case <-h.kick:
		}
		h.sweep()
	}
}

// sweep hands every list over when the switch no longer shares the cluster's node lists, sends the RESYNCs owed,
// asks again the answers ending within sharedAskAhead, keeps the informer in use, and stops a hub left with nobody.
func (h *nodeHub) sweep() {
	shares := h.m.Shared.Switch.Now().Shares(h.cluster, sharedwatch.GroupNodes)
	h.mu.Lock()
	if h.ended {
		h.mu.Unlock()
		return
	}
	now := h.m.sharedClock()
	var ask []*sharedSub
	for s := range h.subs {
		if !shares {
			h.handOver(s, handoverSwitchOff)
			continue
		}
		if s.owed && !s.held {
			h.resync(s)
		}
		if s.until.Sub(now) < sharedAskAhead {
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
		return
	}
	h.askAgain(ask)
}

// endIfIdle stops the hub unless a list joined since the sweep found it empty.
func (h *nodeHub) endIfIdle() {
	h.mu.Lock()
	empty := len(h.subs) == 0
	h.mu.Unlock()
	if empty {
		h.end(handoverSwitchOff)
	}
}

// askAgain asks each list's person again, sharedAsksAtOnce at a time, and applies the answers.
func (h *nodeHub) askAgain(subs []*sharedSub) {
	if len(subs) == 0 {
		return
	}
	places := make(chan struct{}, sharedAsksAtOnce)
	var wg sync.WaitGroup
	for _, s := range subs {
		places <- struct{}{}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { <-places }()
			allowed, until, err := h.m.Shared.Checks.SharedReadAnswer(s.ctx, "", "nodes", "", true)
			h.answered(s, allowed, until, err)
		}()
	}
	wg.Wait()
}

// answered applies a new answer: a refusal hands the list over (its own watch then says what the cluster says), a
// failure counts until sharedFailedTimes, and an allow goes on — with a RESYNC when events were held back meanwhile.
func (h *nodeHub) answered(s *sharedSub, allowed bool, until time.Time, err error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, on := h.subs[s]; !on || h.ended || s.ctx.Err() != nil {
		return
	}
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
			s.owed = true
			h.resync(s)
		}
	}
}
