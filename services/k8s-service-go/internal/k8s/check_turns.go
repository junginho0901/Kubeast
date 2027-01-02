package k8s

import (
	"context"
	"hash/maphash"
	"sync"
	"time"

	"golang.org/x/time/rate"
	"k8s.io/client-go/util/flowcontrol"
)

// passOverLimit is the longest an access check asked again lets other screens' later requests go first (1 000 at 100 a second), but for
// checks atHead while a first request that came before it waits. It goes before a large graph's later requests, but for graphLeastShare.
var passOverLimit = 10 * time.Second

// graphLeastShare: a large graph's waiting request passes checks asked again that came first once no other has had a token
// this long.
const graphLeastShare = 50 * time.Millisecond

type askedAgainKey struct{}

// askingAgain marks ctx's requests as an access check asked again after its remembered answer ran out.
func askingAgain(ctx context.Context) context.Context {
	return context.WithValue(ctx, askedAgainKey{}, true)
}

func isAskedAgain(ctx context.Context) bool {
	again, _ := ctx.Value(askedAgainKey{}).(bool)
	return again
}

// turnClass is what a request is in the line. The front is every screen's request, a check asked again among them: that
// one lets only other screens' first requests pass it, and of a large graph's requests that came after it only one in graphLeastShare. The
// applications' access checks (turnBehind) and the pages past the first of a list they read as a person (turnAppPages)
// always wait behind it, so a screen does not wait behind the hundreds of them. A large graph's pods' pages and other
// lists wait behind too only while those of the applications fill the line (standsBehind); else they are in the front,
// all in the order they came. Behind, the applications' requests get appsPerGraph tokens for each of the large graphs',
// their pages and their checks taking turns.
type turnClass int

const (
	turnFront turnClass = iota
	turnGraphPages
	turnGraphLists
	turnAppPages
	turnBehind
	turnClasses
)

// appsPerGraph is the tokens the applications' requests get behind for each one the large graphs' get, while both wait.
const appsPerGraph = 3

// appsOn and appsOff: large graphs stand behind once the applications' requests come at more than appsOn a second to the
// cluster on the mean of the last appsWindow seconds, and until they come at less than appsOff.
const (
	appsWindow = 60
	appsOn     = 10.0
	appsOff    = 5.0
)

type headKey struct{}

// atHead marks ctx's requests as a check that goes before the other requests of the front. A check asked again and a
// request behind are not moved by it.
func atHead(ctx context.Context) context.Context { return context.WithValue(ctx, headKey{}, true) }

func isAtHead(ctx context.Context) bool {
	head, _ := ctx.Value(headKey{}).(bool)
	return head
}

type turnClassKey struct{}

// behind marks ctx's requests to wait behind the front, in class.
func behind(ctx context.Context, class turnClass) context.Context {
	return context.WithValue(ctx, turnClassKey{}, class)
}

func classOf(ctx context.Context) turnClass {
	class, _ := ctx.Value(turnClassKey{}).(turnClass)
	return class
}

var (
	// backEvery: while the front keeps the line full, one token in this many still goes behind it, so that nothing
	// waits for ever. At 100 a second that is 2 a second, 0.5 of them a large graph's while the applications' requests
	// wait too (appsPerGraph): one graph's 160 requests then take 320 s.
	backEvery = 50
	// Once a request of the front waited longer than reserveAfterWait, those behind leave it half the burst for reserveFor.
	// A line with room for everyone holds nothing back.
	reserveAfterWait = 200 * time.Millisecond
	reserveFor       = 3 * time.Minute
)

// turnLimiter is client-go's token bucket at the same rate and burst that gives a token to checks asked again only when no
// screen's first request waits, no large graph's request that came before them does, or they waited passOverLimit,
// and to the requests behind (turnClass) when the front does not wait. Of the front, those atHead go first.
type turnLimiter struct {
	qps    float32
	mu     sync.Mutex
	bucket *rate.Limiter
	head   []*turnWaiter // in arrival order, as first and again
	first  []*turnWaiter
	again  []*turnWaiter
	back   [turnClasses][]*turnWaiter // by class, turnFront's unused
	// apps counts the applications' requests of each of the last seconds up to sec; behindNow, whether large graphs
	// stand behind.
	apps      [appsWindow + 1]int
	sec       int64
	behindNow bool
	// appTurns counts the applications' tokens behind since the large graphs' last one; checkNext says their check's
	// turn comes before their page's; passed, the tokens the front got while one behind waited.
	appTurns  int
	checkNext bool
	passed    int
	// reserveUntil is until when reserve tokens are left for the front.
	reserveUntil time.Time
	reserve      int
	// wake ends serve's wait when a request of the front queues.
	wake    chan struct{}
	serving bool
	waits   turnWaits
	// lastFirst is when the last request not asked again that waited for its token came: a check asked again that came before it was passed over.
	lastFirst time.Time
	// graphTurn is when a large graph's waiting request last got a token.
	graphTurn time.Time
}

type turnWaiter struct {
	head  bool
	again bool
	class turnClass
	since time.Time
	ready chan struct{}
	took  *rate.Reservation
}

// turnAsked is told of each request's class; for the tests.
var turnAsked func(context.Context)

var _ flowcontrol.RateLimiter = (*turnLimiter)(nil)

func newTurnLimiter(qps float32, burst int, waits turnWaits) *turnLimiter {
	return &turnLimiter{qps: qps, bucket: rate.NewLimiter(rate.Limit(qps), max(burst, 1)), reserve: burst / 2, wake: make(chan struct{}, 1), waits: waits}
}

func (l *turnLimiter) QPS() float32 { return l.qps }

func (l *turnLimiter) Stop() {}

func (l *turnLimiter) TryAccept() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.waiting() == 0 && l.bucket.AllowN(time.Now(), 1)
}

func (l *turnLimiter) Accept() { _ = l.Wait(context.Background()) }

// Wait returns once ctx's request has a token, or with ctx's error, giving back a token that came as it ended.
func (l *turnLimiter) Wait(ctx context.Context) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	default:
	}
	l.mu.Lock()
	if turnAsked != nil {
		turnAsked(ctx)
	}
	w := l.arrive(time.Now(), isAskedAgain(ctx), isAtHead(ctx), classOf(ctx))
	if w == nil {
		l.mu.Unlock()
		return nil
	}
	if !l.serving {
		l.serving = true
		go l.serve()
	}
	l.mu.Unlock()
	select {
	case <-w.ready:
		return nil
	case <-ctx.Done():
		l.mu.Lock()
		defer l.mu.Unlock()
		if w.took != nil {
			w.took.CancelAt(time.Now())
		} else {
			l.leave(w)
			l.observe(w, time.Now())
		}
		return ctx.Err()
	}
}

// serve hands out each token as the bucket makes it good, to the waiter whose turn it is then, until no one waits.
func (l *turnLimiter) serve() {
	for {
		l.mu.Lock()
		if d := l.hold(time.Now()); d > 0 {
			l.mu.Unlock()
			t := time.NewTimer(d)
			select {
			case <-t.C:
			case <-l.wake:
				t.Stop()
			}
			continue
		}
		r, delay, ok := l.take(time.Now())
		if !ok {
			l.serving = false
			l.mu.Unlock()
			return
		}
		l.mu.Unlock()
		time.Sleep(delay)
		l.mu.Lock()
		l.give(r, time.Now())
		l.mu.Unlock()
	}
}

// arrive takes a token at once when its turn would be next and the bucket has one (nil), else queues the request. l.mu held.
func (l *turnLimiter) arrive(now time.Time, again, head bool, class turnClass) *turnWaiter {
	l.tick(now)
	if class == turnAppPages || class == turnBehind {
		l.apps[l.sec%int64(len(l.apps))]++
	}
	front := l.inFront(class, l.standsBehind(now))
	if front {
		if l.waitingFront() == 0 && !l.backDue() && l.bucket.AllowN(now, 1) {
			if l.waitingBack() > 0 {
				l.passed++
			}
			if !again {
				l.lastFirst = now // one behind that came before now was passed over
			}
			l.waits.inTurn.Observe(0)
			return nil
		}
	} else if l.waiting() == 0 && l.backWait(now) == 0 && l.bucket.AllowN(now, 1) {
		l.waits.inTurn.Observe(0)
		return nil
	}
	w := &turnWaiter{head: head && !again && class == turnFront, again: again, class: class, since: now, ready: make(chan struct{})}
	q := l.queue(w)
	*q = append(*q, w)
	if front {
		select {
		case l.wake <- struct{}{}:
		default:
		}
	}
	return w
}

// tick moves the count of the applications' requests to now's second.
func (l *turnLimiter) tick(now time.Time) {
	s := now.Unix()
	if s-l.sec >= int64(len(l.apps)) {
		l.apps, l.sec = [appsWindow + 1]int{}, s
	}
	for l.sec < s {
		l.sec++
		l.apps[l.sec%int64(len(l.apps))] = 0
	}
}

// standsBehind says whether large graphs stand behind now, by the applications' requests of the appsWindow seconds
// before this one. l.mu held.
func (l *turnLimiter) standsBehind(now time.Time) bool {
	l.tick(now)
	n := -l.apps[l.sec%int64(len(l.apps))]
	for _, c := range l.apps {
		n += c
	}
	switch rate := float64(n) / appsWindow; {
	case rate > appsOn:
		l.behindNow = true
	case rate < appsOff:
		l.behindNow = false
	}
	return l.behindNow
}

// graphsBehind is standsBehind now, for a large graph between its pages.
func (l *turnLimiter) graphsBehind() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.standsBehind(time.Now())
}

// inFront says whether class is in the front while large graphs stand behind or not.
func (l *turnLimiter) inFront(class turnClass, behind bool) bool {
	return class == turnFront || !behind && (class == turnGraphPages || class == turnGraphLists)
}

func (l *turnLimiter) queue(w *turnWaiter) *[]*turnWaiter {
	switch {
	case w.head:
		return &l.head
	case w.class != turnFront:
		return &l.back[w.class]
	case w.again:
		return &l.again
	}
	return &l.first
}

// backDue says one behind has been passed by enough of the front that the next token is its own. l.mu held.
func (l *turnLimiter) backDue() bool { return l.waitingBack() > 0 && l.passed >= backEvery-1 }

// backWait is how long a request behind still waits for tokens to be spare: none with nothing reserved or more than the
// reserve in the bucket. l.mu held.
func (l *turnLimiter) backWait(now time.Time) time.Duration {
	left := l.reserveUntil.Sub(now)
	spare := float64(l.reserve+1) - l.bucket.TokensAt(now)
	if left <= 0 || spare <= 0 {
		return 0
	}
	d := time.Duration(spare / float64(l.qps) * float64(time.Second))
	if left < d {
		d = left
	}
	if d < time.Millisecond {
		d = time.Millisecond
	}
	return d
}

// hold is how long serve waits before it takes a token: only while none but requests behind wait. l.mu held.
func (l *turnLimiter) hold(now time.Time) time.Duration {
	l.standsBehind(now)
	if l.waitingFront() > 0 || l.waitingBack() == 0 || l.backDue() {
		return 0
	}
	return l.backWait(now)
}

// take takes the bucket's next token while someone waits, with how long until it is good. l.mu held.
func (l *turnLimiter) take(now time.Time) (*rate.Reservation, time.Duration, bool) {
	if l.waiting() == 0 {
		return nil, 0, false
	}
	r := l.bucket.ReserveN(now, 1)
	return r, r.DelayFrom(now), true
}

// give hands r to the waiter whose turn it is at now, or back to the bucket when all have left. l.mu held.
func (l *turnLimiter) give(r *rate.Reservation, now time.Time) *turnWaiter {
	w := l.next(now)
	if w == nil {
		r.CancelAt(now)
		return nil
	}
	w.took = r
	l.observe(w, now)
	if !w.again && l.inFront(w.class, l.behindNow) && w.since.After(l.lastFirst) {
		l.lastFirst = w.since
	}
	close(w.ready)
	return w
}

// observe counts how long w waited until now, given its token or not. l.mu held.
func (l *turnLimiter) observe(w *turnWaiter, now time.Time) {
	o := l.waits.inTurn
	if (w.again || w.class != turnFront) && l.lastFirst.After(w.since) {
		o = l.waits.passedOver
	}
	waited := now.Sub(w.since)
	if w.class == turnFront && waited > reserveAfterWait {
		l.reserveUntil = now.Add(reserveFor)
	}
	o.Observe(waited.Seconds())
	l.waits.waited.Inc()
}

// oldest is of the queues of classes the one whose first request came first, nil with all empty. l.mu held.
func (l *turnLimiter) oldest(q *[]*turnWaiter, classes ...turnClass) *[]*turnWaiter {
	for _, c := range classes {
		if b := &l.back[c]; len(*b) > 0 && (q == nil || len(*q) == 0 || (*b)[0].since.Before((*q)[0].since)) {
			q = b
		}
	}
	return q
}

// next takes, of the front, the oldest request atHead, or before it the oldest check asked again that came before it and
// every waiting first request and waited passOverLimit; with none atHead the oldest
// request not asked again, unless the oldest check asked again came first and waited passOverLimit; one behind when the front does not wait or one is due: the applications' or, one in
// appsPerGraph+1, the large graphs'.
// l.mu held.
func (l *turnLimiter) next(now time.Time) *turnWaiter {
	var q *[]*turnWaiter
	behind := l.standsBehind(now)
	if l.waitingBack() > 0 && (l.waitingFront() == 0 || l.backDue()) {
		pages, checks := l.oldest(nil, turnAppPages), l.oldest(nil, turnBehind)
		apps := pages
		if pages == nil || checks != nil && l.checkNext {
			apps = checks
		}
		var graph *[]*turnWaiter
		if behind {
			graph = l.oldest(nil, turnGraphPages, turnGraphLists)
		}
		if graph != nil && (apps == nil || l.appTurns >= appsPerGraph) {
			q, l.appTurns = graph, 0
		} else {
			q, l.checkNext, l.appTurns = apps, apps == pages, min(l.appTurns+1, appsPerGraph)
		}
		l.passed = 0
	} else if len(l.head) > 0 {
		q = &l.head
		if len(l.again) > 0 && now.Sub(l.again[0].since) >= passOverLimit && l.again[0].since.Before(l.head[0].since) &&
			(len(l.first) == 0 || l.again[0].since.Before(l.first[0].since)) {
			q = &l.again
		}
		if l.waitingBack() > 0 {
			l.passed++
		}
	} else {
		q = &l.first
		if !behind {
			q = l.oldest(q, turnGraphPages, turnGraphLists)
		}
		switch {
		case len(l.again) == 0:
		case len(*q) == 0:
			q = &l.again
		case now.Sub(l.again[0].since) >= passOverLimit && l.again[0].since.Before((*q)[0].since):
			q = &l.again
		case (*q)[0].class != turnFront && l.again[0].since.Before((*q)[0].since) && now.Sub(l.graphTurn) < graphLeastShare:
			// within graphLeastShare of the last a large graph's request does not go before a check that came first
			if q = &l.first; len(*q) == 0 {
				q = &l.again
			}
		}
		if len(*q) == 0 {
			return nil
		}
		if l.waitingBack() > 0 {
			l.passed++
		}
	}
	w := (*q)[0]
	if w.class == turnGraphPages || w.class == turnGraphLists {
		l.graphTurn = now
	}
	(*q)[0] = nil
	*q = (*q)[1:]
	return w
}

// waitingFront and waitingBack count by where the classes stood when standsBehind was last asked. l.mu held.
func (l *turnLimiter) waitingFront() int {
	n := len(l.head) + len(l.first) + len(l.again)
	if !l.behindNow {
		n += len(l.back[turnGraphPages]) + len(l.back[turnGraphLists])
	}
	return n
}

func (l *turnLimiter) waitingBack() int { return l.waiting() - l.waitingFront() }

func (l *turnLimiter) waiting() int {
	n := len(l.head) + len(l.first) + len(l.again)
	for _, q := range l.back {
		n += len(q)
	}
	return n
}

// leave takes w out of its queue. l.mu held.
func (l *turnLimiter) leave(w *turnWaiter) {
	q := l.queue(w)
	for i, x := range *q {
		if x == w {
			*q = append((*q)[:i], (*q)[i+1:]...)
			break
		}
	}
	if l.waitingBack() == 0 {
		l.passed = 0
	}
}

// answeredChecks is which access questions this process answered, until a minute past their answer's end: at most answeredMax of about 20 bytes.
type answeredChecks struct {
	mu    sync.Mutex
	seed  maphash.Seed
	until map[uint64]int64
}

const answeredMax = 1 << 16

// answered notes that key's answer is remembered until end.
func (a *answeredChecks) answered(key string, end time.Time) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.until == nil {
		a.seed, a.until = maphash.MakeSeed(), map[uint64]int64{}
	}
	if len(a.until) >= answeredMax {
		now := time.Now().UnixNano()
		for k, u := range a.until {
			if u <= now {
				delete(a.until, k)
			}
		}
		if len(a.until) >= answeredMax {
			return
		}
	}
	a.until[maphash.String(a.seed, key)] = end.Add(podAccessTTL).UnixNano()
}

// askedAgain says whether key was answered and that answer ended less than a minute before now.
func (a *answeredChecks) askedAgain(key string, now time.Time) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.until == nil {
		return false
	}
	u, ok := a.until[maphash.String(a.seed, key)]
	return ok && u > now.UnixNano()
}
