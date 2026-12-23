package handler

import (
	"net/http"
	"sort"
)

// The query pool's trace reads (features.traceStore): the dashboards' TraceQL search (a table panel), TraceQL metrics
// (the panels of numbers) and a trace by ID (the traces panel and the trace drawer), the console's trace reads
// (traceReadIn) with the pool's options. A grant limited to namespaces, with NamespaceScope, reads the spans of those of
// its namespaces the cluster lets it read pod logs in, every spanset filter asking one of them (traces.InjectScope with
// traces.Matcher.Any); without it such a grant is refused with the console's words. A read made for a dashboard the
// person may read takes the pool's log minute and folds its rows, as a log read; any other takes the trace store's
// minute and writes a row a read. Past the store's own caps (its traces a search, 300 spans a trace, the step floor of
// 15 s and its range), the pool holds a trace's attributes to a size.
const (
	// poolTraceValueBytes is the most of one span attribute value or status message the pool answers.
	poolTraceValueBytes = 1024
	// poolTraceAttributeBytes is the most of a trace's attribute names and values the pool answers; the spans past it
	// come without their attributes.
	poolTraceAttributeBytes = 1 << 20
)

// TraceSearch backs the pool's GET /api/v1/traces/search: a TraceQL search (q, start, end, limit, spss).
func (p *QueryPool) TraceSearch(w http.ResponseWriter, r *http.Request) {
	p.h.serveTraceSearchIn(w, r, "", p.forLogRead(r))
}

// TraceMetrics backs the pool's GET /api/v1/traces/metrics: a TraceQL metrics query over a range (q, start, end, step
// in seconds).
func (p *QueryPool) TraceMetrics(w http.ResponseWriter, r *http.Request) {
	p.h.serveTraceMetricsIn(w, r, "", p.forLogRead(r))
}

// TraceByID backs the pool's GET /api/v1/traces/trace?id=: one trace's spans in the reader's scope.
func (p *QueryPool) TraceByID(w http.ResponseWriter, r *http.Request) {
	p.h.serveTraceGetIn(w, r, "", r.URL.Query().Get("id"), p.forLogRead(r))
}

// withNamespaces is counts with the namespaces a read was held to, sorted, for its audit row.
func withNamespaces(counts map[string]interface{}, names []string) map[string]interface{} {
	out := make(map[string]interface{}, len(counts)+1)
	for k, v := range counts {
		out[k] = v
	}
	sorted := append([]string(nil), names...)
	sort.Strings(sorted)
	out["namespaces"] = sorted
	return out
}
