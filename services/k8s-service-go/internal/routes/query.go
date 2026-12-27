package routes

import (
	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
)

// RegisterQuery — what a server of role "query" serves: the dashboards module's query pool (SERVER_ROLE=query), which
// the gateway reaches at /api/v1/obs/ and sends on without that part, so its paths are the console's. Only the reads
// of the metrics and log stores the dashboards' panels and variables ask, behind the same token check, cluster, read
// gate and namespace middleware as the whole service's; every other route answers 404 there. The instant and range
// queries are the pool's own (handler.PoolPrometheusQuery, PoolPrometheusQueryRange: a range in whole seconds, the
// series cut), and the Prometheus reads and the log store's status take each person's minute on the pod
// (handler.QueryLimit), which the out-of-scope probe and a read of a panel query's exemplars (prometheus/query_exemplars,
// only where the cluster's signal links are on) take from too. The log reads keep the log search's own limit and audit row per read,
// in the pool's process. handler.QueryPoolOptionsFromEnv adds what the pool does past that; each is off when its
// value is 0 or unset, and the chart sets them (modules.dashboards.queryPool): a grant limited to namespaces reads its
// namespaces' series and streams with the namespace matcher in every selector (namespaceScope, off by default), a log
// read made for a dashboard the person may read takes a minute of its own and one audit row a window for a person's
// same read (logReadsPerMinute and logAuditWindowMinutes, on by default with the module), and the log store's status
// says the cluster's signal links (signalLinks, off by default) and, with ?link=, one click's link of a span or a pod
// in place of the store's health (handler.QueryPool.LogSearchStatus). The trace store's search, TraceQL metrics and
// trace by ID (?id=) are read as the log reads are: their door, their namespaces, their minute and their rows. It gives
// back the pool, whose folded rows the server writes when it stops (QueryPool.Flush).
func RegisterQuery(r chi.Router, h *handler.Handler) *handler.QueryPool {
	pool := handler.NewQueryPool(h, handler.QueryPoolOptionsFromEnv())
	prom := r.With(pool.PromLimit().Middleware)
	// the metrics reads take ?source= as the name of one of the cluster's metrics stores (the console's never do)
	stores := prom.With(h.PromSourceFromQuery)
	stores.Get("/api/v1/prometheus/status", h.GetPrometheusStatus)
	counted := stores.With(handler.QueryOrigin)
	// these two can answer many megabytes each: they also wait for room in the pod's memory
	bounded := counted.With(pool.ReadGate)
	bounded.Get("/api/v1/prometheus/query", pool.PrometheusQuery)
	bounded.Get("/api/v1/prometheus/query_range", pool.PrometheusQueryRange)
	stores.Get("/api/v1/prometheus/labels", pool.Gated(pool.PrometheusLabels))
	stores.Get("/api/v1/prometheus/metrics", pool.Gated(pool.PrometheusMetrics))
	// the status asks the log store's health each time: it takes the same minute
	prom.Get("/api/v1/logsearch/status", pool.LogSearchStatus)
	// a panel query's exemplars take the minute in the handler, only when they read the store (the cluster's signal
	// links on): an answer that they are off reads nothing
	r.With(h.PromSourceFromQuery).Get("/api/v1/prometheus/query_exemplars", pool.Gated(pool.PrometheusQueryExemplars))

	logs := r.With(handler.QueryOrigin)
	// the log, trace and profile reads wait for room too, as the store's answer comes in
	logs.Get("/api/v1/logsearch/query", pool.SharedLog(pool.Gated(pool.LogQL)))
	logs.Get("/api/v1/logsearch/logql", pool.SharedLog(pool.Gated(pool.LogQLSearch)))
	r.Get("/api/v1/logsearch/labels", pool.Gated(pool.LogLabels))
	r.Get("/api/v1/logsearch/estimate", pool.LogEstimate)

	// the trace store's reads (features.traceStore): through the log reads' door, its minute and its folded rows
	traces := r.With(handler.QueryOrigin)
	traces.Get("/api/v1/traces/search", pool.SharedLog(pool.Gated(pool.TraceSearch)))
	traces.Get("/api/v1/traces/metrics", pool.SharedLog(pool.Gated(pool.TraceMetrics)))
	traces.Get("/api/v1/traces/trace", pool.SharedLog(pool.Gated(pool.TraceByID)))

	// the profile store's reads (features.profileStore), through the same door, minute and rows; the status takes the
	// minute of the status routes
	prom.Get("/api/v1/profiles/status", pool.ProfileStatus)
	profiles := r.With(handler.QueryOrigin)
	profiles.Get("/api/v1/profiles/types", pool.Gated(pool.ProfileTypes))
	profiles.Get("/api/v1/profiles/labels", pool.Gated(pool.ProfileLabels))
	profiles.Get("/api/v1/profiles/render", pool.SharedLog(pool.Gated(pool.ProfileRender)))
	profiles.Get("/api/v1/profiles/top", pool.SharedLog(pool.Gated(pool.ProfileTop)))
	profiles.Get("/api/v1/profiles/flamechart", pool.SharedLog(pool.Gated(pool.ProfileFlameChart)))
	profiles.Get("/api/v1/profiles/series", pool.Gated(pool.ProfileSeries))
	return pool
}
