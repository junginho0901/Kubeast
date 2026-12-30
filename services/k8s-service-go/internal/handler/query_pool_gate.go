package handler

import (
	"cmp"
	"context"
	"math"
	"net/http"
	"runtime/debug"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/promscope"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/readroom"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
	"github.com/prometheus/prometheus/promql/parser"
)

// The minute of QueryLimit counts reads, not how much they hold at once: a person's whole minute may be asked at the
// same moment, and ten answers near the size cap pass the pod's memory limit. So each instant and range read also
// reserves the memory its answer may take before the store is asked, raises it while the answer grows past that, lets
// the rest go once the answer is read, and gives it all back once the answer is written.
const (
	// queryPoolBytesPerSample is the heap one sample of an answer takes from the store's answer to the written one
	// (measured: TestTheMemoryOfOneAnswerNearTheSizeCap), rounded up.
	queryPoolBytesPerSample = 200
	// queryPoolBytesPerHeldSample is the heap a sample takes to turn an answer already held (kept, or another caller's
	// read) into the written one: twice what was measured (TestFortyOfOneLargeAnswerStayInMemory).
	queryPoolBytesPerHeldSample = 64
	// queryPoolBytesPerHistogram is the heap a native histogram sample or bucket takes, held or fresh (measured:
	// TestWhatEachAnswerCostsAgainstWhatTheGateCounts), rounded up.
	queryPoolBytesPerHistogram = 200
	// queryPoolSmallBytes is the largest held answer (without queryPoolReadBytes) that is written without waiting.
	queryPoolSmallBytes = 640 << 10
	// queryPoolReadBytes is what a read takes besides its samples.
	queryPoolReadBytes = 2 << 20
	// queryPoolHeldSamples is the most samples an answer keeps (k8s maxHeldSamples).
	queryPoolHeldSamples = 500000
	// queryPoolHeapPerStoreByte is the heap a byte of a log, trace or profile store's answer takes on its way to the
	// written one (measured: TestLogReadsAtOnceStayInMemory), rounded up.
	queryPoolHeapPerStoreByte = 3
	// The answers that grow more: a profile's flame graph (measured 5.9), a log store's metric query (6.0 to 6.3) and
	// a profile's top list (7.8), each rounded up.
	queryPoolHeapPerFlameByte  = 6
	queryPoolHeapPerMetricByte = 7
	// A log read with sources=true keeps each line's labels (6.5 to 7.3 with lines at 60 names, under
	// TestWhatEachAnswerCostsAgainstWhatTheGateCounts).
	queryPoolHeapPerSourcesByte = 7
	queryPoolHeapPerTopByte     = 8
	// A byte of a flame chart's read, the body and what the Arrow reader makes of it (measured: 0.3 to 1.3, under
	// TestWhatEachAnswerCostsAgainstWhatTheGateCounts), rounded up with room.
	queryPoolHeapPerChartByte = 3
	// A byte of a profile store's label or type list, and of a split, which decodes such a list (measured 5.6 on a
	// Parca store's label values).
	queryPoolHeapPerProfileListByte = 6
	// A byte of a metrics store's names or metadata, and of its exemplars (measured:
	// TestTheMemoryOfNameAndExemplarReads), rounded up.
	queryPoolHeapPerNameByte     = 5
	queryPoolHeapPerExemplarByte = 12
	// A byte of a log store's label names or values (measured: TestWhatEachAnswerCostsAgainstWhatTheGateCounts).
	queryPoolHeapPerLabelByte = 6
	// queryPoolSeriesGuess is the series a range read is taken to answer before its answer says.
	queryPoolSeriesGuess = 20
	// queryPoolInFlightDefault is the budget where the process has no memory limit to take half of.
	queryPoolInFlightDefault = 256 << 20
	// queryPoolGateWait is how long a read waits for room before it is refused.
	queryPoolGateWait = 10 * time.Second
	// queryPoolLateShare: a read that ran out of time counts as busy where it waited for room at least this part (1/n)
	// of the time since the store was asked.
	queryPoolLateShare = 10
)

var retryAfterBusy = strconv.Itoa(int(queryPoolGateWait / time.Second))

// byteGate holds the reservations of the reads under way at budget bytes, one person's at half of it (one read of a
// person with none under way is always within their half). Waiting reads are served in the order they came, passing
// over those held only by their own person's half. A read whose answer grows waits ahead of new ones; one of them at a
// time (over) may pass the limits, so that reads which all grow cannot stop one another.
type byteGate struct {
	budget int64

	mu      sync.Mutex
	used    int64
	held    map[string]int64
	waiting []*gateWaiter
	growing []*gateWaiter
	over    *reservation
}

type reservation struct {
	g        *byteGate
	person   string
	n        int64
	released bool
	pins     int  // reads under way for others that use this room
	left     bool // released while pinned: given back at the last unpin
	holding  bool // its answer is already in memory, uncounted until admitted
	// waited is how long the room for an answer under way was waited for, summed over the times it did not come at once
	waited time.Duration
}

// noteWait, where w was not granted as it was asked, gives what adds the time from now to r.waited; g.mu is held, and
// is not held when the returned func runs.
func (r *reservation) noteWait(w *gateWaiter) (done func()) {
	select {
	case <-w.granted:
		return func() {}
	default:
	}
	from := time.Now()
	return func() {
		r.g.mu.Lock()
		defer r.g.mu.Unlock()
		r.waited += time.Since(from)
	}
}

// pin keeps the room of r, taken or still to be taken, until unpin, whether or not its request has ended.
func (r *reservation) pin() (unpin func()) {
	g := r.g
	g.mu.Lock()
	defer g.mu.Unlock()
	if r.released {
		r.released, r.left = false, true
	}
	r.pins++
	return func() {
		g.mu.Lock()
		r.pins--
		over := r.pins == 0 && r.left
		if over {
			r.left = false
		}
		g.mu.Unlock()
		if over {
			r.release()
		}
	}
}

type gateWaiter struct {
	r       *reservation
	bytes   int64
	granted chan struct{}
}

func newByteGate(budget int64) *byteGate {
	return &byteGate{budget: budget, held: map[string]int64{}}
}

// inFlightBudget is half of the process's Go memory limit (GOMEMLIMIT, set from the pod's limit).
func inFlightBudget() int64 {
	if limit := debug.SetMemoryLimit(-1); limit > 0 && limit < math.MaxInt64 {
		return limit / 2
	}
	return queryPoolInFlightDefault
}

// acquire reserves n bytes for person, waiting for room; ctx done: nothing is reserved and its error is returned.
func (g *byteGate) acquire(ctx context.Context, person string, n int64) (release func(), err error) {
	r, err := g.reserve(ctx, person, n)
	if err != nil {
		return nil, err
	}
	return r.release, nil
}

func (g *byteGate) reserve(ctx context.Context, person string, n int64) (*reservation, error) {
	r := &reservation{g: g, person: person}
	if err := r.admit(ctx, n); err != nil {
		return nil, err
	}
	return r, nil
}

// admit makes r its first n bytes, waiting in the line; a released r takes nothing. One whose answer is already in
// memory stands ahead of those that would read one more.
func (r *reservation) admit(ctx context.Context, n int64) error {
	g := r.g
	g.mu.Lock()
	if r.released || r.n > 0 {
		g.mu.Unlock()
		return nil
	}
	w := &gateWaiter{r: r, bytes: min(n, g.budget), granted: make(chan struct{})}
	at := len(g.waiting)
	if r.holding {
		if i := slices.IndexFunc(g.waiting, func(w *gateWaiter) bool { return !w.r.holding }); i >= 0 {
			at = i
		}
	}
	g.waiting = slices.Insert(g.waiting, at, w)
	g.serve()
	g.mu.Unlock()
	select {
	case <-w.granted:
		return nil
	case <-ctx.Done():
	}
	g.mu.Lock()
	i := slices.Index(g.waiting, w)
	if i >= 0 {
		g.waiting = slices.Delete(g.waiting, i, i+1)
		g.serve() // the one behind may fit where this one did not
	}
	g.mu.Unlock()
	if i < 0 {
		r.release() // granted while it left
	}
	return ctx.Err()
}

func (r *reservation) release() {
	g := r.g
	g.mu.Lock()
	defer g.mu.Unlock()
	if r.released {
		return
	}
	if r.pins > 0 {
		r.left = true
		return
	}
	r.released = true
	g.add(r, -r.n)
	if g.over == r {
		g.over = nil
	}
	gone := func(w *gateWaiter) bool {
		if w.r == r {
			close(w.granted)
		}
		return w.r == r
	}
	g.growing = slices.DeleteFunc(g.growing, gone)
	g.waiting = slices.DeleteFunc(g.waiting, gone)
	g.serve()
}

// add counts delta more bytes for r; g.mu is held.
func (g *byteGate) add(r *reservation, delta int64) {
	r.n += delta
	g.used += delta
	if g.held[r.person] += delta; g.held[r.person] <= 0 {
		delete(g.held, r.person)
	}
}

// grow raises r to n bytes, waiting for room at most wait.
func (r *reservation) grow(ctx context.Context, n int64, wait time.Duration) error {
	g := r.g
	g.mu.Lock()
	n = min(n, g.budget)
	if r.released || n <= r.n {
		g.mu.Unlock()
		return nil
	}
	w := &gateWaiter{r: r, bytes: n, granted: make(chan struct{})}
	g.growing = append(g.growing, w)
	g.serve()
	// deferred before the lock is taken again below, so it runs after that unlock
	defer r.noteWait(w)()
	g.mu.Unlock()
	timer := time.NewTimer(wait)
	defer timer.Stop()
	var err error
	select {
	case <-w.granted:
		return nil
	case <-ctx.Done():
		err = ctx.Err()
	case <-timer.C:
		err = k8s.ErrReadRoom
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	i := slices.Index(g.growing, w)
	if i < 0 {
		return nil // granted while it left
	}
	g.growing = slices.Delete(g.growing, i, i+1)
	g.serve()
	return err
}

// settle makes r n bytes, without waiting: what the answer read came to.
func (r *reservation) settle(n int64) {
	g := r.g
	g.mu.Lock()
	defer g.mu.Unlock()
	if r.released {
		return
	}
	g.add(r, min(n, g.budget)-r.n)
	g.serve()
}

// shrink gives back what r holds past n, its passing of the limits too.
func (r *reservation) shrink(n int64) {
	g := r.g
	g.mu.Lock()
	defer g.mu.Unlock()
	if r.released || r.n <= n {
		return
	}
	g.add(r, n-r.n)
	if g.over == r {
		g.over = nil
	}
	g.serve()
}

// serve grants the growing reads and then the waiting reads that fit; g.mu is held. A read that does not fit the
// budget stops the line, so a large one is not passed by smaller ones for ever. The growing reads that hold the most are
// served first: they are the nearest to their end, and room spread over all of them would let none finish.
func (g *byteGate) serve() {
	slices.SortStableFunc(g.growing, func(a, b *gateWaiter) int { return cmp.Compare(b.r.n, a.r.n) })
	full := false
	for i := 0; i < len(g.growing); {
		w := g.growing[i]
		delta := w.bytes - w.r.n
		fits := g.used+delta <= g.budget && g.held[w.r.person]+delta <= g.budget/2
		if !fits && (g.over == nil || g.over == w.r) {
			g.over, fits = w.r, true
		}
		if !fits {
			full = full || g.used+delta > g.budget
			i++
			continue
		}
		g.add(w.r, delta)
		g.growing = slices.Delete(g.growing, i, i+1)
		close(w.granted)
	}
	if full {
		return
	}
	for i := 0; i < len(g.waiting); {
		w := g.waiting[i]
		person := w.r.person
		if held := g.held[person]; held > 0 && held+w.bytes > g.budget/2 {
			i++
			continue
		}
		if g.used+w.bytes > g.budget {
			return
		}
		g.add(w.r, w.bytes)
		g.waiting = slices.Delete(g.waiting, i, i+1)
		close(w.granted)
	}
}

// poolSamplesCost is what an answer of samples samples may take.
func poolSamplesCost(samples int64) int64 {
	return queryPoolReadBytes + min(samples, queryPoolHeldSamples)*queryPoolBytesPerSample
}

// poolReadCost is what an instant or range read's answer is taken to hold before the store is asked, from the request
// alone: a range read by its points and a guess of its series, an instant read as large only when its answer is a
// range value.
func poolReadCost(r *http.Request) int64 {
	q := r.URL.Query()
	samples := int64(queryPoolMaxSeries)
	if strings.HasSuffix(r.URL.Path, "query_range") {
		start, _, err1 := wholeSeconds(q, "start")
		end, _, err2 := wholeSeconds(q, "end")
		step, _, err3 := wholeSeconds(q, "step")
		if err1 == nil && err2 == nil && err3 == nil && step > 0 && end >= start {
			samples = queryPoolSeriesGuess * (min((end-start)/step, queryPoolHeldSamples) + 1)
		}
	} else if answersRangeValue(q.Get("query")) {
		samples = queryPoolHeldSamples // many samples a series
	}
	return poolSamplesCost(samples)
}

// answersRangeValue says an instant query answers a range value: a range selector or a subquery, not one inside a
// function. A query the parser does not read (a store's own language) is judged by how it ends.
func answersRangeValue(query string) bool {
	if expr, err := promscope.Parser.ParseExpr(query); err == nil {
		return expr.Type() == parser.ValueTypeMatrix
	}
	end := strings.TrimRight(query, " \t\r\n)")
	if i := strings.LastIndexByte(end, ']'); i >= 0 {
		rest := strings.Fields(end[i+1:])
		return len(rest) == 0 || rest[0] == "offset" || strings.HasPrefix(rest[0], "@")
	}
	return false
}

// ReadGate holds a read's answer to the room the pod has, until the answer is written: an instant or range read of
// the metrics takes its room before the store is asked (past the permission check and the kept answers), a read of
// logs, traces or profiles as the store's answer comes in; a list of metric names, exemplars or a profile store's labels
// or types only past poolFreeBytes. One that waited queryPoolGateWait is answered 503 with a Retry-After.
func (p *QueryPool) ReadGate(next http.Handler) http.Handler {
	return p.gate.middleware(queryPoolGateWait, next)
}

// Gated is next behind ReadGate. A shared read takes it inside the sharing, so the room is the run's and those who
// wait for its answer take none.
func (p *QueryPool) Gated(next http.HandlerFunc) http.HandlerFunc {
	return p.ReadGate(next).ServeHTTP
}

// InFlightBytes is what the reads under way hold.
func (p *QueryPool) InFlightBytes() int64 {
	p.gate.mu.Lock()
	defer p.gate.mu.Unlock()
	return p.gate.used
}

// gateRoom is one request's reservation as its reads tell it (k8s.ReadRoom, readroom.Room).
type gateRoom struct {
	r       *reservation
	wait    time.Duration
	first   int64 // what an instant or range read takes before the store is asked
	perByte int64 // the heap a byte of a store's answer takes, as it is read
	free    int64 // the heap of a store's answer that is taken without room
	// lazy: no room is taken before the store is asked, and an answer within free takes none at all (the console's reads)
	lazy bool
	read atomic.Int64
	busy atomic.Bool
	// asked is when the request's first read got its first room and asked the store (the request's start before that);
	// guarded by r.g.mu
	asked    time.Time
	admitted bool
}

// refused counts err where it is the room not coming in time, not the caller leaving.
func (g *gateRoom) refused(ctx context.Context, err error) error {
	if err == nil || ctx.Err() != nil {
		return err
	}
	g.busy.Store(true)
	g.countRefusal()
	return k8s.ErrReadRoom
}

func (g *gateRoom) Admit(ctx context.Context) error {
	if g.lazy {
		return nil
	}
	wait, cancel := context.WithTimeout(ctx, g.wait)
	defer cancel()
	err := g.r.admit(wait, g.first)
	g.r.g.mu.Lock()
	if err == nil && !g.admitted {
		g.asked, g.admitted = time.Now(), true
	}
	g.r.g.mu.Unlock()
	return g.refused(ctx, err)
}

func (g *gateRoom) Grow(ctx context.Context, samples int) error {
	cost := poolSamplesCost(int64(samples))
	if g.lazy && cost <= g.free {
		return nil
	}
	return g.refused(ctx, g.r.grow(ctx, cost, g.wait))
}

// countRefusal adds a read refused for being busy to its server's count.
func (g *gateRoom) countRefusal() {
	if g.lazy {
		consoleReadRefusals.Inc()
		return
	}
	queryPoolRefusals.WithLabelValues("busy").Inc()
}

// Hold settles the room of the read this request made. One whose answer was already held (kept, or another caller's
// read) holds nothing yet: a large one waits for its room, holding nothing while it waits.
func (g *gateRoom) Hold(ctx context.Context, samples, histogram int) error {
	g.r.g.mu.Lock()
	held := g.r.n
	g.r.g.mu.Unlock()
	samples = min(samples, queryPoolHeldSamples)
	histogram = min(histogram, samples)
	if held > 0 {
		cost := poolSamplesCost(int64(samples)) + int64(histogram)*(queryPoolBytesPerHistogram-queryPoolBytesPerSample)
		if cost > held {
			return g.refused(ctx, g.r.grow(ctx, cost, g.wait))
		}
		g.r.settle(cost)
		return nil
	}
	bytes := int64(samples-histogram)*queryPoolBytesPerHeldSample + int64(histogram)*queryPoolBytesPerHistogram
	small := int64(queryPoolSmallBytes)
	if g.lazy {
		small = g.free
	}
	if bytes <= small {
		return nil
	}
	wait, cancel := context.WithTimeout(ctx, g.wait)
	defer cancel()
	g.r.g.mu.Lock()
	g.r.holding = true
	g.r.g.mu.Unlock()
	return g.refused(ctx, g.r.admit(wait, queryPoolReadBytes+bytes))
}

func (g *gateRoom) Pin() func() { return g.r.pin() }

func (g *gateRoom) Late() bool {
	g.r.g.mu.Lock()
	// busy only where the waits took a real share of the time since the store was asked: a store that used all but a
	// tenth of it is slow whether or not the room came at once, and asking again would not help
	waited := g.r.waited > 0 && g.r.waited*queryPoolLateShare >= time.Since(g.asked)
	g.r.g.mu.Unlock()
	if waited && !g.busy.Swap(true) {
		g.countRefusal()
	}
	return waited
}

func (g *gateRoom) During() func() {
	unpin := g.r.pin()
	g.r.g.mu.Lock()
	before := g.r.n
	g.r.g.mu.Unlock()
	read := g.read.Load()
	return func() {
		g.r.shrink(before)
		g.read.Store(read)
		unpin()
	}
}

func (g *gateRoom) Bytes(ctx context.Context, n int) error {
	total := g.read.Add(int64(n))
	if total*g.perByte <= g.free {
		return nil
	}
	return g.refused(ctx, g.r.grow(ctx, queryPoolReadBytes+total*g.perByte, g.wait))
}

// poolHeapPerByte is what a byte of the store's answer to r takes on its way to the written one.
func poolHeapPerByte(r *http.Request) int64 {
	switch path := r.URL.Path; {
	case strings.HasSuffix(path, "/profiles/render"):
		return queryPoolHeapPerFlameByte
	case strings.HasSuffix(path, "/profiles/flamechart"):
		return queryPoolHeapPerChartByte
	case strings.HasSuffix(path, "/profiles/top"):
		return queryPoolHeapPerTopByte
	case isProfileList(path), strings.HasSuffix(path, "/profiles/series"):
		return queryPoolHeapPerProfileListByte
	case strings.HasSuffix(path, "/prometheus/labels"), strings.HasSuffix(path, "/prometheus/metrics"):
		return queryPoolHeapPerNameByte
	case strings.HasSuffix(path, "/prometheus/query_exemplars"):
		return queryPoolHeapPerExemplarByte
	case strings.HasSuffix(path, "/logsearch/labels"):
		return queryPoolHeapPerLabelByte
	case strings.Contains(path, "/logsearch/"):
		if queryParamBool(r, "sources", false) {
			return queryPoolHeapPerSourcesByte
		}
		// a LogQL query that does not start at a stream selector answers numbers
		if q := strings.TrimSpace(r.URL.Query().Get("q")); q != "" && !strings.HasPrefix(q, "{") {
			return queryPoolHeapPerMetricByte
		}
	}
	return queryPoolHeapPerStoreByte
}

// isProfileList says path is a profile store's list of label names, label values or types.
func isProfileList(path string) bool {
	return strings.HasSuffix(path, "/profiles/labels") || strings.HasSuffix(path, "/profiles/types")
}

// poolFreeBytes is the heap a read of names or exemplars may take without room: an ordinary store's list, asked as a
// person types, does not wait behind the large answers.
func poolFreeBytes(r *http.Request) int64 {
	if isProfileList(r.URL.Path) || strings.HasSuffix(r.URL.Path, "/logsearch/labels") {
		return queryPoolSmallBytes
	}
	if strings.HasPrefix(r.URL.Path, "/api/v1/prometheus/") {
		switch poolHeapPerByte(r) {
		case queryPoolHeapPerNameByte, queryPoolHeapPerExemplarByte:
			return queryPoolSmallBytes
		}
	}
	return 0
}

// busyWriter answers 503 for whatever fault a handler makes of a read refused its room.
type busyWriter struct {
	http.ResponseWriter
	room    *gateRoom
	replace bool
}

func (w *busyWriter) WriteHeader(code int) {
	if code < 400 || !w.room.busy.Load() {
		w.ResponseWriter.WriteHeader(code)
		return
	}
	w.replace = true
	w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(w.room.wait.Seconds()))))
	response.Error(w.ResponseWriter, http.StatusServiceUnavailable, k8s.ErrReadRoom.Error())
}

func (w *busyWriter) Write(b []byte) (int, error) {
	if w.replace {
		return len(b), nil
	}
	return w.ResponseWriter.Write(b)
}

func (w *busyWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (g *byteGate) middleware(wait time.Duration, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		payload, _ := auth.FromContext(r.Context())
		res := &reservation{g: g, person: payload.UserID}
		defer res.release()
		room := &gateRoom{r: res, wait: wait, first: poolReadCost(r), perByte: poolHeapPerByte(r), free: poolFreeBytes(r), asked: time.Now()}
		serveInRoom(room, next, w, r)
	})
}

func serveInRoom(room *gateRoom, next http.Handler, w http.ResponseWriter, r *http.Request) {
	ctx := readroom.With(k8s.WithReadRoom(r.Context(), room), room)
	next.ServeHTTP(&busyWriter{ResponseWriter: w, room: room}, r.WithContext(ctx))
}
