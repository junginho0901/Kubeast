package handler

import (
	"context"
	"encoding/json"
	"log/slog"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/junginho0901/kubeast/services/pkg/audit"
)

// The query pool's audit rows of the log reads (decision Q6): a dashboard's logs panel refreshed every 10 s would write
// a k8s.pod.logs.logql row every 10 s for as long as it stays open. On the pool, for a read that names a dashboard the
// person may read (QueryPool.forLogRead; any other read writes a row each, as the console's), one person's same reads
// with one outcome make one row a window (QUERY_POOL_LOG_AUDIT_WINDOW_MINUTES, chart
// modules.dashboards.queryPool.logAuditWindowMinutes): the first read of the window writes its row as every read did,
// saying the window in after.window_seconds and the range it read in after.start and after.end; the same reads after
// it in the window write none. When the window ends with reads folded into it, a row of its own says how many
// (after.summary, after.folded, when the first and the last of them came and the range the last one read), written at
// the window's end and, for the windows still open, when the server stops; a next read of the same key before that row
// is written says them in its own row instead. A read whose row could not be written is refused as before, and the
// window stays shut, so the next read writes again. The audit store's readiness is asked before every read, a folded
// one too. The fold is kept in the process (per pod: with n pods a person's reads make at most n rows a window).

// logReadFoldMax is how many open windows the fold keeps; past it a new key writes its row every read, as without
// the fold, until the sweep frees some.
const logReadFoldMax = 10000

// foldSummaryWait bounds the write of a window's summary row made at its end, outside any request.
const foldSummaryWait = 5 * time.Second

var (
	queryPoolLogReadsFolded = prometheus.NewCounter(prometheus.CounterOpts{
		Name:        "kubeast_query_pool_log_reads_folded_total",
		Help:        "Log reads of the query pool (SERVER_ROLE=query) whose audit row the row of the same person's same read earlier in the window stands for, since start-up.",
		ConstLabels: prometheus.Labels{"service": "k8s"},
	})
	queryPoolLogFoldSummaries = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name:        "kubeast_query_pool_log_fold_summaries_total",
		Help:        "Audit rows the query pool (SERVER_ROLE=query) wrote at a window's end, or when it stopped, for the log reads folded into the window, by whether the row was written, since start-up.",
		ConstLabels: prometheus.Labels{"service": "k8s"},
	}, []string{"outcome"})
)

func init() {
	for _, o := range []string{"written", "failed"} {
		queryPoolLogFoldSummaries.WithLabelValues(o)
	}
}

// logRead is a log read as the fold tells reads apart (key): the same person, cluster, route, namespaces, dashboard,
// query as written, limit and direction, over the same range.
type logRead struct {
	person, cluster, route, dashboard string
	namespaces                        []string
	query                             string
	start, end                        time.Time
	limit                             int
	forward                           bool
	// source is the store the read named, so reads of two stores never fold into one row.
	source string
}

// key is the fold's key of the read with its outcome. A read whose end is within a window of now reads the latest
// lines — a panel's "last hour" sent again on every refresh, its start and end moving with the clock each time — and
// is the same read for each length of range; any other read is of a fixed stretch of time and is the same read only
// for the same start and end, to the second. The range is not aligned to a step: the screen's refresh moves both ends
// by its interval, which no step the server knows matches, and two fixed stretches that differ by a second read
// different lines.
func (l logRead) key(now time.Time, window time.Duration, outcome string) string {
	when := strconv.FormatInt(l.start.Unix(), 10) + "-" + strconv.FormatInt(l.end.Unix(), 10)
	if latest(l.end, now, window) {
		when = "last " + strconv.FormatInt(int64(l.end.Sub(l.start)/time.Second), 10)
	}
	parts := []string{l.person, l.cluster, l.route, strings.Join(l.namespaces, ","), l.dashboard, when,
		strconv.Itoa(l.limit), strconv.FormatBool(l.forward), l.query, outcome}
	if l.source != "" {
		parts = append(parts, l.source)
	}
	return strings.Join(parts, "\x00")
}

// latest: end is within window of now, before or after it.
func latest(end, now time.Time, window time.Duration) bool {
	d := now.Sub(end)
	if d < 0 {
		d = -d
	}
	return d < window
}

type foldWindow struct {
	until time.Time
	// row is the window's first row, the base of its summary row.
	row audit.Record
	// folded reads, when the first and the last came, and the range the last one read.
	folded             int
	first, last        time.Time
	lastStart, lastEnd time.Time
}

// foldCount is what a window folded, for the row that says it.
type foldCount struct {
	n                  int
	first, last        time.Time
	lastStart, lastEnd time.Time
}

// logReadFold keeps the open windows by key.
type logReadFold struct {
	window time.Duration
	now    func() time.Time
	// after runs f once d from now (time.AfterFunc); write stores a summary row.
	after func(d time.Duration, f func())
	write func(ctx context.Context, rec audit.Record) error

	mu    sync.Mutex
	open  map[string]*foldWindow
	swept time.Time
}

func newLogReadFold(window time.Duration, write func(ctx context.Context, rec audit.Record) error) *logReadFold {
	return &logReadFold{window: window, now: time.Now, write: write, open: map[string]*foldWindow{},
		after: func(d time.Duration, f func()) { time.AfterFunc(d, f) }}
}

// take says whether the read of key writes a row: true for the first read of a window (and then what the window before
// folded and no summary row has said yet), false for one inside an open window, which it counts. A row that is to be
// written opens its window at once with row as its base, so two reads at the same moment write one row; drop shuts it
// again when the row could not be written.
func (f *logReadFold) take(key string, row audit.Record, start, end time.Time) (bool, foldCount) {
	return f.takeN(key, row, start, end, 1)
}

// takeN is take for a run that stands for n reads (more than one when the callers of one shared read waited for it,
// Shared): the first of them is the one that may write the row and the others fold into the window, each as a read of
// its own.
func (f *logReadFold) takeN(key string, row audit.Record, start, end time.Time, n int) (bool, foldCount) {
	if n < 1 {
		n = 1
	}
	now := f.now()
	f.mu.Lock()
	defer f.mu.Unlock()
	if now.Sub(f.swept) >= f.window {
		for k, w := range f.open {
			// a window past its end and the one after it: its summary row, if it folded reads, was due at its end
			if now.Sub(w.until) >= f.window {
				delete(f.open, k)
			}
		}
		f.swept = now
	}
	w, ok := f.open[key]
	if ok && now.Before(w.until) {
		f.fold(key, w, n, now, start, end)
		return false, foldCount{}
	}
	var prior foldCount
	if ok {
		prior = w.count()
	} else if len(f.open) >= logReadFoldMax {
		if n > 1 {
			// no window to count the others in: the row that is written says them, as a window's summary would
			return true, foldCount{n: n - 1, first: now, last: now, lastStart: start, lastEnd: end}
		}
		return true, foldCount{}
	}
	nw := &foldWindow{until: now.Add(f.window), row: row}
	f.open[key] = nw
	if n > 1 {
		f.fold(key, nw, n-1, now, start, end)
	}
	return true, prior
}

// fold counts n reads into w, key's open window, the first of them starting the timer of its summary row: f.mu is held.
func (f *logReadFold) fold(key string, w *foldWindow, n int, now, start, end time.Time) {
	w.folded += n
	if w.folded == n {
		w.first = now
		f.after(w.until.Sub(now), func() { f.summarize(key, w) })
	}
	w.last, w.lastStart, w.lastEnd = now, start, end
	queryPoolLogReadsFolded.Add(float64(n))
}

// count takes the window's folded reads, which no other row says after this one: f.mu is held.
func (w *foldWindow) count() foldCount {
	c := foldCount{n: w.folded, first: w.first, last: w.last, lastStart: w.lastStart, lastEnd: w.lastEnd}
	w.folded = 0
	return c
}

// drop shuts key's window: its row was not written.
func (f *logReadFold) drop(key string) {
	f.mu.Lock()
	delete(f.open, key)
	f.mu.Unlock()
}

// summarize writes the summary row of w, key's window, at its end: none when no read folded into it or a later row
// said them already.
func (f *logReadFold) summarize(key string, w *foldWindow) {
	f.mu.Lock()
	c := w.count()
	if f.open[key] == w {
		delete(f.open, key)
	}
	row := w.row
	f.mu.Unlock()
	if c.n == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), foldSummaryWait)
	defer cancel()
	f.writeSummary(ctx, row, c)
}

// flush writes the summary row of every window that folded reads not yet said, open or not: the server is stopping.
func (f *logReadFold) flush(ctx context.Context) {
	if f == nil {
		return
	}
	type due struct {
		row audit.Record
		c   foldCount
	}
	var rows []due
	f.mu.Lock()
	for _, w := range f.open {
		if c := w.count(); c.n > 0 {
			rows = append(rows, due{w.row, c})
		}
	}
	f.mu.Unlock()
	for _, d := range rows {
		f.writeSummary(ctx, d.row, d.c)
	}
}

func (f *logReadFold) writeSummary(ctx context.Context, row audit.Record, c foldCount) {
	row.After = summaryAfter(row.After, f.window, c)
	if f.write == nil {
		return
	}
	if err := f.write(ctx, row); err != nil {
		queryPoolLogFoldSummaries.WithLabelValues("failed").Inc()
		slog.Warn("audit: the summary row of folded log reads was not written", "action", row.Action, "actor", row.ActorUserID, "folded", c.n, "error", err)
		return
	}
	queryPoolLogFoldSummaries.WithLabelValues("written").Inc()
}

// foldedFields are a row's words of what the window before it folded.
func foldedFields(m map[string]interface{}, c foldCount) {
	m["folded"] = c.n
	m["folded_first"] = c.first.UTC().Format(time.RFC3339)
	m["folded_last"] = c.last.UTC().Format(time.RFC3339)
	m["folded_last_start"] = c.lastStart.UTC().Format(time.RFC3339)
	m["folded_last_end"] = c.lastEnd.UTC().Format(time.RFC3339)
}

// withFold adds to an after payload the window, the range read and, when the window before folded reads no row has
// said, what it folded; dashboard names the dashboard the read was made for.
func withFold(after json.RawMessage, window time.Duration, read logRead, prior foldCount) json.RawMessage {
	var m map[string]interface{}
	if json.Unmarshal(after, &m) != nil || m == nil {
		m = map[string]interface{}{}
	}
	m["window_seconds"] = int64(window / time.Second)
	m["start"] = read.start.UTC().Format(time.RFC3339)
	m["end"] = read.end.UTC().Format(time.RFC3339)
	if read.dashboard != "" {
		m["dashboard"] = read.dashboard
	}
	if prior.n > 0 {
		foldedFields(m, prior)
	}
	b, _ := json.Marshal(m)
	return b
}

// summaryAfter is the after payload of a window's summary row: what the window's first row says of the read (the
// query, the namespaces, the dashboard, the limit and the window), without what that read alone got back, and what the
// window folded.
func summaryAfter(first json.RawMessage, window time.Duration, c foldCount) json.RawMessage {
	var m map[string]interface{}
	if json.Unmarshal(first, &m) != nil || m == nil {
		m = map[string]interface{}{}
	}
	for _, k := range []string{"effective", "lines", "truncated", "bytes", "series", "patterns", "estimated_bytes", "kind", "start", "end"} {
		delete(m, k)
	}
	m["summary"] = true
	m["window_seconds"] = int64(window / time.Second)
	foldedFields(m, c)
	b, _ := json.Marshal(m)
	return b
}
