package routes

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
)

// RegisterGPU — GPU dashboard / metrics, Prometheus integration (until
// the obs-service split per [13]), and DRA (Dynamic Resource
// Allocation) resources. DRA lives here because the GPU UI is its
// primary consumer.
func RegisterGPU(r chi.Router, h *handler.Handler) {
	// GPU
	r.Get("/api/v1/gpu/dashboard", h.GetGPUDashboard)
	r.Get("/api/v1/gpu/metrics", h.GetGPUMetrics)

	// Prometheus integration. The reads the dashboards' /api/v1/obs/ reaches with the query pool off refuse ?source=:
	// only the pool reads a named store.
	nostore := r.With(handler.RefuseStoreChoice, h.ConsoleReadRoom)
	r.With(handler.RefuseStoreChoice).Get("/api/v1/prometheus/status", h.GetPrometheusStatus)
	nostore.With(handler.QueryOriginAI).Get("/api/v1/prometheus/query", h.PrometheusQuery)
	nostore.With(handler.QueryOriginAI).Get("/api/v1/prometheus/query_range", h.PrometheusQueryRange)
	nostore.Get("/api/v1/prometheus/metrics", h.PrometheusMetrics)
	nostore.Get("/api/v1/prometheus/labels", h.PrometheusLabels)
	// the dashboards' /api/v1/obs/ with the query pool off: no signal links here, so an answer that exemplars are off
	if h.ModuleOn("dashboards") {
		nostore.Get("/api/v1/prometheus/query_exemplars", h.PrometheusQueryExemplars)
	}
	r.With(h.ConsoleReadRoom).Get("/api/v1/prometheus/rules", h.PrometheusRules)
	r.With(h.ConsoleReadRoom).Get("/api/v1/prometheus/targets", h.PrometheusTargets)
	r.With(h.ConsoleReadRoom).Get("/api/v1/prometheus/tsdb", h.PrometheusTSDBStatus)
	// The AI's alerts_list (features.alertStore): the cluster's alerts and the silences on them.
	r.Get("/api/v1/alertstore/alerts", h.AlertStoreAlerts)
	// The AI's alerts_list routing=true (ai.alertRouting): the store's route tree and receivers by name and kind.
	r.Get("/api/v1/alertstore/routing", h.AlertStoreRouting)
	// Silences on the cluster's alerts (the Alerts page): read, preview, and with features.alertStore.silences make / expire.
	r.Get("/api/v1/alertstore/silences", h.AlertStoreSilences)
	r.Get("/api/v1/alertstore/silences/preview", h.AlertStoreSilencePreview)
	r.Post("/api/v1/alertstore/silences", h.CreateAlertSilence)
	r.Delete("/api/v1/alertstore/silences/{silenceID}", h.ExpireAlertSilence)

	// DRA (resource.k8s.io): lists answer "not installed" on a cluster that does not serve the kind
	dra := func(resource string) func(http.Handler) http.Handler {
		return h.ListIfServed("resource.k8s.io", resource)
	}

	// DRA - DeviceClasses (cluster-scoped)
	r.With(dra("deviceclasses")).Get("/api/v1/deviceclasses", h.GetDeviceClasses)
	r.Get("/api/v1/deviceclasses/{name}/describe", h.DescribeDeviceClass)
	r.Delete("/api/v1/deviceclasses/{name}", h.DeleteDeviceClass)

	// DRA - ResourceClaims (namespace-scoped)
	r.With(dra("resourceclaims")).Get("/api/v1/resourceclaims/all", h.GetAllResourceClaims)
	r.With(dra("resourceclaims")).Get("/api/v1/namespaces/{namespace}/resourceclaims", h.GetResourceClaims)
	r.Get("/api/v1/namespaces/{namespace}/resourceclaims/{name}/describe", h.DescribeResourceClaim)
	r.Delete("/api/v1/namespaces/{namespace}/resourceclaims/{name}", h.DeleteResourceClaim)

	// DRA - ResourceClaimTemplates (namespace-scoped)
	r.With(dra("resourceclaimtemplates")).Get("/api/v1/resourceclaimtemplates/all", h.GetAllResourceClaimTemplates)
	r.With(dra("resourceclaimtemplates")).Get("/api/v1/namespaces/{namespace}/resourceclaimtemplates", h.GetResourceClaimTemplates)
	r.Get("/api/v1/namespaces/{namespace}/resourceclaimtemplates/{name}/describe", h.DescribeResourceClaimTemplate)
	r.Delete("/api/v1/namespaces/{namespace}/resourceclaimtemplates/{name}", h.DeleteResourceClaimTemplate)

	// DRA - ResourceSlices (cluster-scoped)
	r.With(dra("resourceslices")).Get("/api/v1/resourceslices", h.GetResourceSlices)
	r.Get("/api/v1/resourceslices/{name}/describe", h.DescribeResourceSlice)
	r.Delete("/api/v1/resourceslices/{name}", h.DeleteResourceSlice)
}
