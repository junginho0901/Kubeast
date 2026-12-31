package routes

import (
	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
)

// RegisterPods — Pod list / detail / logs. The followed logs and the terminal are streams (streams.go).
func RegisterPods(r chi.Router, h *handler.Handler) {
	r.Get("/api/v1/pods/all", h.GetAllPods)
	r.Get("/api/v1/pods/page", h.GetPodPage)
	r.Get("/api/v1/pods/nodes", h.GetPodNodeSummary)
	r.Get("/api/v1/pods/on-node", h.GetPodsOnNode)
	r.Get("/api/v1/pods/map", h.GetPodMap)
	r.Get("/api/v1/pods/labels", h.GetPodLabels)
	r.Get("/api/v1/namespaces/{namespace}/pods", h.GetPods)
	r.Get("/api/v1/namespaces/{namespace}/pods/{name}/describe", h.DescribePod)
	r.Get("/api/v1/namespaces/{namespace}/pods/{name}/yaml", h.GetPodYAML)
	r.Get("/api/v1/namespaces/{namespace}/pods/{name}/logs", h.GetPodLogs)
	// Log files inside the container (features.logFiles): fixed ls / tail through pods/exec. Following one is a stream (streams.go).
	r.Get("/api/v1/namespaces/{namespace}/pods/{name}/logfiles", h.ListLogFiles)
	r.Get("/api/v1/namespaces/{namespace}/pods/{name}/logfiles/content", h.GetLogFileContent)
	r.Get("/api/v1/namespaces/{namespace}/pods/{name}/rbac", h.GetPodRBAC)
	// Log store search (features.logSearch): one namespace, or every namespace for an unscoped grant.
	// the AI's reads of the stores say so in a header and are counted as the pool's are (handler.QueryOriginAI)
	// a read of a store that answers much waits for room in the server's memory (handler.ConsoleReadRoom)
	stores := r.With(h.ConsoleReadRoom)
	ai := stores.With(handler.QueryOriginAI)
	ai.Get("/api/v1/namespaces/{namespace}/logsearch", h.LogSearchNamespace)
	ai.Get("/api/v1/logsearch", h.LogSearchAll)
	r.Get("/api/v1/logsearch/status", h.LogSearchStatus)
	ai.Get("/api/v1/namespaces/{namespace}/logsearch/query", h.LogQLNamespace)
	ai.Get("/api/v1/logsearch/query", h.LogQLAll)
	// The AI's logs_* tools, through the structured search's door: labels, patterns, LogQL (lines or series).
	stores.Get("/api/v1/namespaces/{namespace}/logsearch/labels", h.LogLabelsNamespace)
	stores.Get("/api/v1/logsearch/labels", h.LogLabelsAll)
	r.Get("/api/v1/namespaces/{namespace}/logsearch/estimate", h.LogEstimateNamespace)
	r.Get("/api/v1/logsearch/estimate", h.LogEstimateAll)
	stores.Get("/api/v1/namespaces/{namespace}/logsearch/patterns", h.LogPatternsNamespace)
	stores.Get("/api/v1/logsearch/patterns", h.LogPatternsAll)
	ai.Get("/api/v1/namespaces/{namespace}/logsearch/logql", h.LogQLSearchNamespace)
	ai.Get("/api/v1/logsearch/logql", h.LogQLSearchAll)
	// The drawers' "Recent Flows" and "Network Drops" and the AI's network_flows and network_drops.
	r.Get("/api/v1/namespaces/{namespace}/networkflows", h.NetworkFlows)
	r.Get("/api/v1/namespaces/{namespace}/networkdrops", h.NetworkDrops)
	r.Get("/api/v1/namespaces/{namespace}/networktopflows", h.NetworkTopFlows)
	// The AI's traces_* tools (features.traceStore), through the same door: TraceQL with the scope in every filter.
	ai.Get("/api/v1/namespaces/{namespace}/traces/search", h.TraceSearchNamespace)
	ai.Get("/api/v1/traces/search", h.TraceSearchAll)
	ai.Get("/api/v1/namespaces/{namespace}/traces/metrics", h.TraceMetricsNamespace)
	ai.Get("/api/v1/traces/metrics", h.TraceMetricsAll)
	ai.Get("/api/v1/namespaces/{namespace}/traces/compare", h.TraceCompareNamespace)
	ai.Get("/api/v1/traces/compare", h.TraceCompareAll)
	stores.Get("/api/v1/namespaces/{namespace}/traces/tags", h.TraceTagsNamespace)
	stores.Get("/api/v1/traces/tags", h.TraceTagsAll)
	ai.Get("/api/v1/namespaces/{namespace}/traces/trace/{traceID}", h.TraceGetNamespace)
	ai.Get("/api/v1/traces/trace/{traceID}", h.TraceGetAll)
	// the same read with the ID in the query: the dashboards' traces panel through the gateway's /api/v1/obs/
	if h.ModuleOn("dashboards") {
		stores.Get("/api/v1/traces/trace", h.TraceGetByQuery)
		// the guided checks' route step: one workload's Services, HTTPRoutes, Ingresses and Gateways, read when pressed
		r.Get("/api/v1/namespaces/{namespace}/route-check", h.RouteCheck)
		// the profile store's reads (features.profileStore), which the gateway sends here while the pool is off
		r.Get("/api/v1/profiles/status", h.ProfileStatus)
		stores.Get("/api/v1/profiles/types", h.ProfileTypes)
		stores.Get("/api/v1/profiles/labels", h.ProfileLabels)
		ai.Get("/api/v1/profiles/render", h.ProfileRender)
		ai.Get("/api/v1/profiles/top", h.ProfileTop)
		stores.Get("/api/v1/profiles/series", h.ProfileSeries)
		stores.Get("/api/v1/profiles/flamechart", h.ProfileFlameChart)
	}
	r.Delete("/api/v1/namespaces/{namespace}/pods/{pod_name}", h.DeletePod)
	r.Post("/api/v1/namespaces/{namespace}/pods/{name}/evict", h.EvictPod)
}
