package handler

import (
	"errors"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// isDRAAPINotAvailable checks if the error indicates DRA API is not installed: the API server's answer for a resource
// it does not serve, or the service's own check. An object that is not there (`… "name" not found`) is a 404 of its own.
func isDRAAPINotAvailable(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, "could not find the requested resource") ||
		strings.Contains(msg, "DRA API not available")
}

// --- GPU Dashboard ---

func (h *Handler) GetGPUDashboard(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	read := h.svc.GetGPUDashboard
	if queryParam(r, "pods_only", "") == "1" {
		read = h.svc.GetGPUPods
	}
	data, err := read(ctx)
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}

// --- GPU Metrics (Prometheus / DCGM) ---

func (h *Handler) GetGPUMetrics(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if !h.svc.PrometheusAvailable(ctx) {
		response.JSON(w, http.StatusOK, map[string]interface{}{"available": false, "gpus": []interface{}{}})
		return
	}
	if !promClusterWide(w, r) {
		return
	}
	data, err := h.svc.GetGPUMetrics(ctx)
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}

// --- Prometheus Status & Query ---

func (h *Handler) GetPrometheusStatus(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	payload, _ := auth.FromContext(ctx)
	response.JSON(w, http.StatusOK, storeStatusFor(payload, h.svc.PrometheusStatus(ctx)))
}

func (h *Handler) PrometheusQuery(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	query := r.URL.Query().Get("query")
	if query == "" {
		response.JSON(w, http.StatusBadRequest, map[string]string{"detail": "query parameter required"})
		return
	}

	if !h.svc.PrometheusAvailable(ctx) {
		response.JSON(w, http.StatusOK, map[string]interface{}{
			"available": false,
			"results":   []interface{}{},
		})
		return
	}
	if !promNamespaceRead(w, r) {
		return
	}

	cut, err := h.svc.PrometheusInstantCut(ctx, query, consolePromMaxSeries)
	if err != nil {
		h.promCutError(w, err)
		return
	}

	// Convert to serializable format
	items := make([]map[string]interface{}, 0, len(cut.Series))
	for _, r := range cut.Series {
		item := map[string]interface{}{"metric": r.Metric, "value": promJSONValue(r.Value)}
		if r.Points != nil {
			// a range-vector expression: its samples in query_range's shape, no single value
			item["value"] = nil
			item["points"] = withoutNonFinite(r.Points)
		}
		if r.Text != nil {
			item["value"] = nil
			item["text"] = *r.Text
		}
		items = append(items, item)
	}

	answer := map[string]interface{}{"available": true, "results": items}
	if cut.More > 0 {
		answer["more"] = cut.More
	}
	if len(cut.Warnings) > 0 {
		answer["warnings"] = cut.Warnings
	}
	response.JSON(w, http.StatusOK, answer)
}

// consolePromMaxSeries is how many series the console's Prometheus reads keep; the rest are counted as "more".
const consolePromMaxSeries = 200

// promCutError answers a failed cut read: an answer holding too many samples is a 422 saying so, any other error is
// handleError's.
func (h *Handler) promCutError(w http.ResponseWriter, err error) {
	if errors.Is(err, k8s.ErrAnswerTooManySamples) {
		response.JSON(w, http.StatusUnprocessableEntity, map[string]string{"detail": err.Error()})
		return
	}
	h.handleError(w, err)
}

// withoutNonFinite is points without the samples whose value is NaN or an infinity (a range answer leaves them out).
// The slice is the answer's own, which others may hold: it is returned as it is when there is nothing to leave out.
func withoutNonFinite(points []k8s.PrometheusRangePoint) []k8s.PrometheusRangePoint {
	for i, p := range points {
		if promJSONValue(p.V) != nil {
			continue
		}
		out := make([]k8s.PrometheusRangePoint, i, len(points))
		copy(out, points[:i])
		for _, q := range points[i+1:] {
			if promJSONValue(q.V) != nil {
				out = append(out, q)
			}
		}
		return out
	}
	if points == nil {
		return []k8s.PrometheusRangePoint{}
	}
	return points
}

// promJSONValue is v as JSON holds it: nil (null) for the NaN or infinity Prometheus answers for 0/0, x/0 or a quantile
// over no observations. An instant result keeps its series with a null value; a range result leaves the point out.
func promJSONValue(v float64) interface{} {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return nil
	}
	return v
}

// PrometheusQueryRange backs GET /api/v1/prometheus/query_range. Same response
// shape as the instant variant but each result has `points: [{t, v}]` instead
// of a single `value`. Used by feature detail modals (HPA scaling history,
// Node 24h CPU/Mem trend) — see refactor-plan.md.
func (h *Handler) PrometheusQueryRange(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	q := r.URL.Query().Get("query")
	if q == "" {
		response.JSON(w, http.StatusBadRequest, map[string]string{"detail": "query parameter required"})
		return
	}

	// Defaults: 24h window, 5m step.
	end := time.Now()
	start := end.Add(-24 * time.Hour)
	stepSec := 300

	if v := r.URL.Query().Get("start"); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil {
			start = time.Unix(n, 0)
		}
	}
	if v := r.URL.Query().Get("end"); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil {
			end = time.Unix(n, 0)
		}
	}
	if v := r.URL.Query().Get("step"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			stepSec = n
		}
	}

	if !h.svc.PrometheusAvailable(ctx) {
		response.JSON(w, http.StatusOK, map[string]interface{}{
			"available": false,
			"results":   []interface{}{},
		})
		return
	}
	if !promNamespaceRead(w, r) {
		return
	}

	cut, err := h.svc.PrometheusQueryRangeCut(ctx, q, start, end, stepSec, consolePromMaxSeries)
	if err != nil {
		h.promCutError(w, err)
		return
	}

	items := make([]map[string]interface{}, 0, len(cut.Series))
	for _, r := range cut.Series {
		items = append(items, map[string]interface{}{
			"metric": r.Metric,
			"points": withoutNonFinite(r.Points),
		})
	}

	answer := map[string]interface{}{"available": true, "results": items}
	if cut.More > 0 {
		answer["more"] = cut.More
	}
	if len(cut.Warnings) > 0 {
		answer["warnings"] = cut.Warnings
	}
	response.JSON(w, http.StatusOK, answer)
}

// GetClusterFeatures backs GET /api/v1/cluster/features. Returns the set of
// optional integrations the operator has enabled. The frontend reads this
// once at boot and uses it to skip e.g. all Prometheus queries when the
// integration is disabled.
func (h *Handler) GetClusterFeatures(w http.ResponseWriter, r *http.Request) {
	g := h.svc.Gitops()
	features := map[string]interface{}{
		"prometheus": map[string]interface{}{
			"enabled": k8s.PrometheusFeatureEnabled(),
			// the cluster has a Prometheus and the caller's grant on it is limited to namespaces: the drawers' metrics
			// are refused it (promClusterWide; with namespaceScopedReads on the query reads are narrowed instead, the
			// drawers still say it), which they say instead of leaving their metrics out
			"namespaceLimited": len(promScope(r)) > 0 && h.svc.PrometheusAvailable(r.Context()),
		},
		"gitops": map[string]interface{}{
			"argocd": map[string]interface{}{"enabled": g.Enabled, "mode": g.Mode, "url": g.URL, "trackingAnnotation": g.TrackingAnnotation, "instanceLabel": g.InstanceLabel},
		},
		"issues":             map[string]interface{}{"eventWindowMinutes": h.cfg.IssuesEventWindowMinutes},
		"optimization":       map[string]interface{}{"windowHours": h.cfg.OptimizationWindowHours},
		"logFiles":           map[string]interface{}{"enabled": h.cfg.LogFilesEnabled, "maxLines": h.cfg.LogFilesMaxLines, "namespaces": nonNilStrings(h.cfg.LogFilesNamespaces)},
		"logSearch":          h.logSearchFeature(r.Context()),
		"tracing":            h.tracingFeature(),
		"traceStore":         h.traceStoreFeature(r.Context()),
		"networkFlows":       h.networkFlowsFeature(),
		"networkFlowMonitor": h.networkFlowMonitorFeature(),
		"alertStore":         h.alertStoreFeature(),
		"inPlaceResize":      map[string]interface{}{"enabled": h.cfg.InPlaceResizeEnabled, "serverSupports": h.cfg.InPlaceResizeEnabled && h.svc.ServerSupportsResize(r.Context())},
		"admissionPolicies":  map[string]interface{}{"readOnly": h.cfg.AdmissionPoliciesReadOnly},
		"ai":                 h.aiFeature(),
		"cost":               map[string]interface{}{"enabled": k8s.CostFeatureEnabled()},
		"policyReports":      map[string]interface{}{"enabled": k8s.PolicyReportsFeatureEnabled()},
		"alertInvestigation": map[string]interface{}{"enabled": h.cfg.AlertInvestigationEnabled && h.cfg.AIEnabled},
		"anomalyRank":        map[string]interface{}{"enabled": h.cfg.AnomalyRankEnabled},
		"nodeNeighbors":      map[string]interface{}{"enabled": NodeNeighborsOn()},
		"callGraph":          map[string]interface{}{"enabled": h.cfg.CallGraphEnabled},
		// Where this caller's writes are refused whatever its permissions say: the buttons follow this.
		"writeGuardedNamespaces": h.writeGuardedNamespaces(r),
		// The modules on (chart modules.<name>.enabled), console first: the screens' registry opens the others' menus,
		// routes and drawer tabs by this.
		"modules": map[string]interface{}{"enabled": h.cfg.ModulesEnabled()},
	}
	// The live lists ask for their first rows only where this says so (features.sharedWatch.firstRows, with listReads);
	// absent when off, so the answer is the bytes it was.
	// Absent when off (features.timelineDiff), so the answer is the bytes it was.
	if TimelineDiffOn() {
		features["timelineDiff"] = map[string]interface{}{"enabled": true}
	}
	// Network Path (features.networkPath) is named only while on, for the same reason.
	if NetworkPathOn() {
		features["networkPath"] = map[string]interface{}{"enabled": true}
	}
	if h.firstRowsOn {
		features["sharedWatch"] = map[string]interface{}{"firstRows": true}
	}
	response.JSON(w, http.StatusOK, features)
}

// aiFeature is /cluster/features' ai: enabled, and with chart ai.attachments on the chat's file limits as attachments
// (absent when off, so the answer is the bytes it was).
func (h *Handler) aiFeature() map[string]interface{} {
	ai := map[string]interface{}{"enabled": h.cfg.AIEnabled}
	if h.cfg.AIEnabled && h.cfg.AIAttachments != nil {
		ai["attachments"] = h.cfg.AIAttachments
	}
	return ai
}

// --- DeviceClasses ---

func (h *Handler) GetDeviceClasses(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	data, err := h.svc.GetDeviceClasses(ctx)
	if err != nil {
		if isDRAAPINotAvailable(err) {
			response.JSON(w, http.StatusOK, []interface{}{})
			return
		}
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}

func (h *Handler) DescribeDeviceClass(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	name := chi.URLParam(r, "name")
	data, err := h.svc.DescribeDeviceClass(ctx, name)
	if err != nil {
		if isDRAAPINotAvailable(err) {
			response.JSON(w, http.StatusNotFound, map[string]string{"detail": "DRA API not available"})
			return
		}
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}

func (h *Handler) DeleteDeviceClass(w http.ResponseWriter, r *http.Request) {
	if err := h.requirePermissionForCluster(r, "resource.deviceclass.delete"); err != nil {
		h.handleError(w, err)
		return
	}
	ctx := r.Context()
	name := chi.URLParam(r, "name")
	err := h.svc.DeleteDeviceClass(ctx, name)
	h.recordAudit(r, "k8s.deviceclass.delete", "deviceclass", name, "", err)
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]interface{}{"deleted": true})
}

// --- ResourceClaims ---

func (h *Handler) GetAllResourceClaims(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	data, err := h.svc.GetAllResourceClaims(ctx)
	if err != nil {
		if isDRAAPINotAvailable(err) {
			response.JSON(w, http.StatusOK, []interface{}{})
			return
		}
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}

func (h *Handler) GetResourceClaims(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	namespace := chi.URLParam(r, "namespace")
	data, err := h.svc.GetResourceClaims(ctx, namespace)
	if err != nil {
		if isDRAAPINotAvailable(err) {
			response.JSON(w, http.StatusOK, []interface{}{})
			return
		}
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}

func (h *Handler) DescribeResourceClaim(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	namespace := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")
	data, err := h.svc.DescribeResourceClaim(ctx, namespace, name)
	if err != nil {
		if isDRAAPINotAvailable(err) {
			response.JSON(w, http.StatusNotFound, map[string]string{"detail": "DRA API not available"})
			return
		}
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}

func (h *Handler) DeleteResourceClaim(w http.ResponseWriter, r *http.Request) {
	if err := h.requirePermissionForCluster(r, "resource.resourceclaim.delete"); err != nil {
		h.handleError(w, err)
		return
	}
	ctx := r.Context()
	namespace := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")
	err := h.svc.DeleteResourceClaim(ctx, namespace, name)
	h.recordAudit(r, "k8s.resourceclaim.delete", "resourceclaim", name, namespace, err)
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]interface{}{"deleted": true})
}

// --- ResourceClaimTemplates ---

func (h *Handler) GetAllResourceClaimTemplates(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	data, err := h.svc.GetAllResourceClaimTemplates(ctx)
	if err != nil {
		if isDRAAPINotAvailable(err) {
			response.JSON(w, http.StatusOK, []interface{}{})
			return
		}
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}

func (h *Handler) GetResourceClaimTemplates(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	namespace := chi.URLParam(r, "namespace")
	data, err := h.svc.GetResourceClaimTemplates(ctx, namespace)
	if err != nil {
		if isDRAAPINotAvailable(err) {
			response.JSON(w, http.StatusOK, []interface{}{})
			return
		}
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}

func (h *Handler) DescribeResourceClaimTemplate(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	namespace := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")
	data, err := h.svc.DescribeResourceClaimTemplate(ctx, namespace, name)
	if err != nil {
		if isDRAAPINotAvailable(err) {
			response.JSON(w, http.StatusNotFound, map[string]string{"detail": "DRA API not available"})
			return
		}
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}

func (h *Handler) DeleteResourceClaimTemplate(w http.ResponseWriter, r *http.Request) {
	if err := h.requirePermissionForCluster(r, "resource.resourceclaimtemplate.delete"); err != nil {
		h.handleError(w, err)
		return
	}
	ctx := r.Context()
	namespace := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")
	err := h.svc.DeleteResourceClaimTemplate(ctx, namespace, name)
	h.recordAudit(r, "k8s.resourceclaimtemplate.delete", "resourceclaimtemplate", name, namespace, err)
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]interface{}{"deleted": true})
}

// --- ResourceSlices ---

func (h *Handler) GetResourceSlices(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	data, err := h.svc.GetResourceSlices(ctx)
	if err != nil {
		if isDRAAPINotAvailable(err) {
			response.JSON(w, http.StatusOK, []interface{}{})
			return
		}
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}

func (h *Handler) DescribeResourceSlice(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	name := chi.URLParam(r, "name")
	data, err := h.svc.DescribeResourceSlice(ctx, name)
	if err != nil {
		if isDRAAPINotAvailable(err) {
			response.JSON(w, http.StatusNotFound, map[string]string{"detail": "DRA API not available"})
			return
		}
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}

func (h *Handler) DeleteResourceSlice(w http.ResponseWriter, r *http.Request) {
	if err := h.requirePermissionForCluster(r, "resource.resourceslice.delete"); err != nil {
		h.handleError(w, err)
		return
	}
	ctx := r.Context()
	name := chi.URLParam(r, "name")
	err := h.svc.DeleteResourceSlice(ctx, name)
	h.recordAudit(r, "k8s.resourceslice.delete", "resourceslice", name, "", err)
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]interface{}{"deleted": true})
}
