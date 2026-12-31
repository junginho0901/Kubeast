package k8s

import (
	"context"
	"hash/maphash"
	"sync"
	"time"

	"golang.org/x/time/rate"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/util/flowcontrol"
)

// passOverLimit is the longest an access check asked again lets later requests go first: 1 000 first checks at 100 a second.
var passOverLimit = 10 * time.Second

type askedAgainKey struct{}

// askingAgain marks ctx's requests as an access check asked again after its remembered answer ran out.
func askingAgain(ctx context.Context) context.Context {
	return context.WithValue(ctx, askedAgainKey{}, true)
}

func isAskedAgain(ctx context.Context) bool {
	again, _ := ctx.Value(askedAgainKey{}).(bool)
	return again
}

// turnClass is where a request stands in the line. The front is every screen's request, a check asked again among them.
// Behind it, taking turns with each other, wait the pages read holding a place among the big reads (a large graph's
// pods, an applications' list past its first page), and the rest: the applications' access checks and first pages and a
// large graph's other lists. A screen of its own so no longer
// waits behind the hundreds of requests one of these makes.
type turnClass int

const (
	turnFront turnClass = iota
	turnGraphPages
	turnBehind
)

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
	// waits for ever. At 100 a second that is 2 a second: a graph's 160 requests take 80 s at the very worst.
	backEvery = 50
	// Once a request of the front waited longer than reserveAfterWait, those behind leave it half the burst for reserveFor.
	// A line with room for everyone holds nothing back.
	reserveAfterWait = 200 * time.Millisecond
	reserveFor       = 3 * time.Minute
)

// turnLimiter is client-go's token bucket at the same rate and burst that gives a token to checks asked again only when nothing else waits or they waited passOverLimit,
// and to the requests behind (turnClass) when the front does not wait.
type turnLimiter struct {
	qps    float32
	mu     sync.Mutex
	bucket *rate.Limiter
	first  []*turnWaiter // in arrival order, as again
	again  []*turnWaiter
	back   [2][]*turnWaiter // by class, turnGraphPages first
	// backNext is the class behind whose turn it is; passed, the tokens the front got while one behind waited.
	backNext int
	passed   int
	// reserveUntil is until when reserve tokens are left for the front.
	reserveUntil time.Time
	reserve      int
	// wake ends serve's wait when a request of the front queues.
	wake    chan struct{}
	serving bool
	waits   turnWaits
	// lastFirst is when the last request not asked again that waited for its token came: a check asked again that came before it was passed over.
	lastFirst time.Time
}

type turnWaiter struct {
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

// graphBehind says whether a large graph now stands behind: its requests behind the front and its place among the big
// reads given up in turn; if not, in one line with the screens and its place kept to its end.
func (l *turnLimiter) graphBehind() bool { return true }

// graphStandsBehind asks the line of rc's requests; a client with another limiter has no front to stand behind.
func graphStandsBehind(rc rest.Interface) bool {
	l, ok := rc.GetRateLimiter().(*turnLimiter)
	return !ok || l.graphBehind()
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
	w := l.arrive(time.Now(), isAskedAgain(ctx), classOf(ctx))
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
func (l *turnLimiter) arrive(now time.Time, again bool, class turnClass) *turnWaiter {
	if class == turnFront {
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
	w := &turnWaiter{again: again, class: class, since: now, ready: make(chan struct{})}
	q := l.queue(w)
	*q = append(*q, w)
	if class == turnFront {
		select {
		case l.wake <- struct{}{}:
		default:
		}
	}
	return w
}

func (l *turnLimiter) queue(w *turnWaiter) *[]*turnWaiter {
	switch {
	case w.class != turnFront:
		return &l.back[w.class-turnGraphPages]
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
	if !w.again && w.class == turnFront {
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

// next takes, of the front, the oldest request not asked again, unless the oldest check asked again came first and
// waited passOverLimit; one behind when the front does not wait or one is due, its two classes taking turns. l.mu held.
func (l *turnLimiter) next(now time.Time) *turnWaiter {
	var q *[]*turnWaiter
	if l.waitingBack() > 0 && (l.waitingFront() == 0 || l.backDue()) {
		i := l.backNext
		if len(l.back[i]) == 0 {
			i = 1 - i
		}
		q, l.backNext, l.passed = &l.back[i], 1-i, 0
	} else {
		q = &l.first
		switch {
		case len(l.again) == 0:
		case len(l.first) == 0:
			q = &l.again
		case now.Sub(l.again[0].since) >= passOverLimit && l.again[0].since.Before(l.first[0].since):
			q = &l.again
		}
		if len(*q) == 0 {
			return nil
		}
		if l.waitingBack() > 0 {
			l.passed++
		}
	}
	w := (*q)[0]
	(*q)[0] = nil
	*q = (*q)[1:]
	return w
}

func (l *turnLimiter) waitingFront() int { return len(l.first) + len(l.again) }

func (l *turnLimiter) waitingBack() int { return len(l.back[0]) + len(l.back[1]) }

func (l *turnLimiter) waiting() int { return l.waitingFront() + l.waitingBack() }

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
