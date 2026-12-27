package handler

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"os"
	"slices"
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
	if queryParam(r, "dra_publication", "") == "1" {
		read = h.svc.GetGPUDashboardAndDRAPublication
	}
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
	status := storeStatusFor(payload, h.svc.PrometheusStatus(ctx))
	h.markSharedStore(status)
	// a Service read although its registration names a cluster value or a tenant may hold other clusters' series too
	if _, said := status["shared"]; said && h.svc.PrometheusValueUnapplied(ctx) {
		status["shared"] = true
	}
	response.JSON(w, http.StatusOK, status)
}

// markSharedStore adds "shared" to a metrics store's status with the dashboards module on: true when the store holds
// other clusters' series too (the cluster has a label value there), false for a store of its own. A status that names no
// store (source none) gets no key, so the screens read it as unknown. With the module off the answer is the bytes it was.
func (h *Handler) markSharedStore(status map[string]interface{}) {
	if !h.ModuleOn("dashboards") {
		return
	}
	switch status["source"] {
	case "external":
		label, _ := status["cluster_label"].(string)
		status["shared"] = label != ""
	case "proxy":
		status["shared"] = false
	}
}

// PrometheusQuery backs GET /api/v1/prometheus/query: an instant query, at the store's now, or at time when the request
// names one in a form Prometheus's HTTP API takes (instantTime), refused with a 400 in the API's words otherwise; with a
// time, a scalar or a string answer is read with a time or without (instantItems at a time, queryResultItems without).
// A request without time is sent without one.
func (h *Handler) PrometheusQuery(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	query := r.URL.Query().Get("query")
	if query == "" {
		response.JSON(w, http.StatusBadRequest, map[string]string{"detail": "query parameter required"})
		return
	}
	at, atGiven, err := instantTime(r.URL.Query())
	if err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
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
	cut, err := h.svc.PrometheusInstantCut(ctx, query, at, atGiven, consolePromMaxSeries)
	if err != nil {
		h.promCutError(w, r, err)
		return
	}
	total := 0
	for _, s := range cut.Series {
		total += len(s.Points)
	}
	if !h.promWithinBudget(w, r, total) {
		return
	}

	var items []map[string]interface{}
	if atGiven {
		items = instantItems(cut.Series)
	} else {
		results := make([]k8s.PrometheusQueryResult, len(cut.Series))
		for i, s := range cut.Series {
			results[i] = k8s.PrometheusQueryResult(s)
		}
		items = queryResultItems(results)
	}
	capOwnHistograms(items)

	answer := map[string]interface{}{"available": true, "results": items}
	if cut.More > 0 {
		answer["more"] = cut.More
	}
	withWarnings(answer, cut.Warnings)
	withInfos(answer, cut.Infos)
	response.JSON(w, http.StatusOK, answer)
}

// consolePromMaxSeries is how many series the console's Prometheus reads keep; the rest are counted as "more".
const consolePromMaxSeries = 200

// consolePromMaxSamples is how many samples the series a console read keeps may hold together; the store's answer is
// read up to k8s.ErrTooManySamples (the query pool's bound) and then held to this.
const consolePromMaxSamples = 250000

const consoleTooManySamples = "the answer holds more than 250,000 samples: take a longer step or a narrower query"

// dashboardRead is whether a read says a dashboard, Explore or the editor made it (QueryOriginHeader). These reads reach
// the console's routes where the dashboards module runs without its query pool (the gateway sends /api/v1/obs/ to
// k8s-service's pods), and they are held to the decoder's bound, as the pool holds them, not to the console's 250,000.
// The console's own screens and the AI send no such origin and keep the console's budget. The header only widens a
// read up to the bound the decoder already holds, so a client that sets it holds no more than the pool's reads do.
func dashboardRead(r *http.Request) bool {
	screen, _, caller := queryOriginOf(r.Header.Get(QueryOriginHeader))
	return caller == "human" && screen != "other"
}

// promWithinBudget answers 422 and returns false when the series a console read keeps hold more samples than the
// console's budget (consolePromMaxSamples); a dashboard read (dashboardRead) has no budget but the decoder's.
func (h *Handler) promWithinBudget(w http.ResponseWriter, r *http.Request, total int) bool {
	if total > consolePromMaxSamples && !(h.ModuleOn("dashboards") && dashboardRead(r)) {
		response.Error(w, http.StatusUnprocessableEntity, consoleTooManySamples)
		return false
	}
	return true
}

// promCutError answers a failed cut read: an answer holding too many samples is a 422 saying so (the console's budget
// for the console's reads, the decoder's own words for a dashboard read), any other error is handleError's.
func (h *Handler) promCutError(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, k8s.ErrTooManySamples) && !(h.ModuleOn("dashboards") && dashboardRead(r)) {
		response.Error(w, http.StatusUnprocessableEntity, consoleTooManySamples)
		return
	}
	h.handleError(w, err)
}

// promJSONValue is v as JSON holds it: nil (null) for the NaN or infinity Prometheus answers for 0/0, x/0 or a quantile
// over no observations. An instant result keeps its series with a null value; a range result leaves the point out.
func promJSONValue(v float64) interface{} {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return nil
	}
	return v
}

// instantTimeLimit is the largest number of Unix seconds instantTime takes, past which the milliseconds overflow.
const instantTimeLimit = 1 << 53

// instantTime reads an instant query's time as Prometheus's HTTP API reads it (parseTime): Unix seconds, with a fraction
// or not, or RFC 3339, to the millisecond it evaluates at (a fraction rounded as Prometheus rounds it). given is false
// when the request names none; anything else, a number that is not finite or past instantTimeLimit too, is the API's
// own refusal: `invalid parameter "time": cannot parse "…" to a valid timestamp`.
func instantTime(q url.Values) (at time.Time, given bool, err error) {
	v := q.Get("time")
	if v == "" {
		return time.Time{}, false, nil
	}
	if f, perr := strconv.ParseFloat(v, 64); perr == nil {
		if !math.IsNaN(f) && !math.IsInf(f, 0) && math.Abs(f) <= instantTimeLimit {
			sec, frac := math.Modf(f)
			return time.UnixMilli(int64(sec)*1000 + int64(math.Round(frac*1000))), true, nil
		}
	} else if t, terr := time.Parse(time.RFC3339Nano, v); terr == nil {
		return time.UnixMilli(t.UnixMilli()), true, nil
	}
	return time.Time{}, true, fmt.Errorf("invalid parameter %q: cannot parse %q to a valid timestamp", "time", v)
}

// instantItems is an instant query's series as the instant routes answer them: an instant vector's value (null for NaN
// or an infinity), or a range vector's samples as points, as query_range answers them (such a sample left out). A
// scalar answer is one series of no labels with its value, as an instant vector of one sample is answered (and as a
// range query answers a scalar expression), and a string answer one series of no labels whose value is null and whose
// text is the string's.
func instantItems(series []k8s.PrometheusInstantSeries) []map[string]interface{} {
	items := make([]map[string]interface{}, 0, len(series))
	for _, s := range series {
		if s.Text != nil {
			items = append(items, map[string]interface{}{"metric": s.Metric, "value": nil, "text": *s.Text})
			continue
		}
		if s.Histogram != nil {
			item := map[string]interface{}{"metric": s.Metric}
			withHistograms(item, s.Histogram, nil)
			items = append(items, item)
			continue
		}
		if s.Points == nil {
			items = append(items, map[string]interface{}{"metric": s.Metric, "value": promJSONValue(s.Value)})
			continue
		}
		item := map[string]interface{}{"metric": s.Metric, "points": withoutNonFinite(s.Points)}
		withHistograms(item, nil, s.Histograms)
		items = append(items, item)
	}
	return items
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
		h.promCutError(w, r, err)
		return
	}

	total := 0
	for _, s := range cut.Series {
		total += len(s.Points)
	}
	if !h.promWithinBudget(w, r, total) {
		return
	}
	items := make([]map[string]interface{}, 0, len(cut.Series))
	for _, r := range cut.Series {
		item := map[string]interface{}{
			"metric": r.Metric,
			"points": withoutNonFinite(r.Points),
		}
		withHistograms(item, nil, r.Histograms)
		items = append(items, item)
	}
	capOwnHistograms(items)

	answer := map[string]interface{}{"available": true, "results": items}
	if cut.More > 0 {
		answer["more"] = cut.More
	}
	withWarnings(answer, cut.Warnings)
	withInfos(answer, cut.Infos)
	response.JSON(w, http.StatusOK, answer)
}

// multiClusterFeature is what the screens hold a panel over several clusters to: the most clusters it is asked of and,
// with the query pool on (the chart gives this server the pool's limit), a person's metrics reads a minute on a pod.
func (h *Handler) multiClusterFeature() map[string]interface{} {
	if !slices.Contains(h.cfg.ModulesEnabled(), "dashboards") {
		return nil
	}
	n := h.cfg.MaxClustersPerPanel
	if n < 1 {
		n = 10
	}
	out := map[string]interface{}{"maxClustersPerPanel": n}
	if os.Getenv("QUERY_POOL_PER_PERSON_PER_MINUTE") != "" {
		out["perPersonPerMinute"] = QueryPerPersonPerMinute()
	}
	return out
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
		"podDebug":           map[string]interface{}{"enabled": h.cfg.PodDebugEnabled, "images": nonNilStrings(h.cfg.PodDebugImages)},
		"nodeShell":          map[string]interface{}{"enabled": h.cfg.NodeShellEnabled},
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
	// The cluster's registered metrics stores, by name, for the dashboards module's pickers: absent with the module off or
	// for a cluster that registered none, so the answer is the bytes it was.
	if stores := h.promStoresFeature(r.Context()); stores != nil {
		features["prometheus"].(map[string]interface{})["stores"] = stores
	}
	// by source, for the module's $__rate_interval and smallest step; absent while none is set
	if every := h.svc.PromScrapeIntervals(r.Context()); every != nil && slices.Contains(h.cfg.ModulesEnabled(), "dashboards") {
		features["prometheus"].(map[string]interface{})["scrapeIntervals"] = every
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
	if ServiceKnowledgeOn() {
		// the names too: a window reads the context again when what it holds under one of them changes
		features["serviceKnowledge"] = map[string]interface{}{"enabled": true, "keys": serviceKnowledgeKeys().Named()}
	}
	if h.firstRowsOn {
		features["sharedWatch"] = map[string]interface{}{"firstRows": true}
	}
	// A dashboard panel over several clusters (dashboards module): the key is absent with the module off.
	if mc := h.multiClusterFeature(); mc != nil {
		features["multiCluster"] = mc
	}
	// Absent in mode a (alerting.mode), so the answer is the bytes it was.
	if m := h.cfg.AlertingMode; m == "b" || m == "c" {
		features["alerting"] = h.alertingFeature(r.Context(), m)
	}
	// The profile store (dashboards module, chart features.profileStore): the key is absent with the module or the store off.
	if pf := h.profileStoreFeature(r.Context()); pf != nil {
		features["profileStore"] = pf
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

// queryResultItems is a time-less instant query's results as the console and the query pool answer them.
func queryResultItems(results []k8s.PrometheusQueryResult) []map[string]interface{} {
	items := make([]map[string]interface{}, 0, len(results))
	for _, r := range results {
		item := map[string]interface{}{"metric": r.Metric, "value": promJSONValue(r.Value)}
		if r.Points != nil {
			item["value"] = nil
			item["points"] = withoutNonFinite(r.Points)
		}
		withHistograms(item, r.Histogram, r.Histograms)
		if r.Text != nil {
			item["value"] = nil
			item["text"] = *r.Text
		}
		items = append(items, item)
	}
	return items
}

// promStoresFeature is /cluster/features' prometheus.stores: the cluster's metrics stores as the log and trace stores
// are listed (storeFeature), with the dashboards module on only. nil for none.
func (h *Handler) promStoresFeature(ctx context.Context) []map[string]interface{} {
	if !slices.Contains(h.cfg.ModulesEnabled(), "dashboards") {
		return nil
	}
	stores := h.svc.PromStores(ctx)
	if len(stores) == 0 {
		return nil
	}
	list := make([]map[string]interface{}, 0, len(stores))
	for _, s := range stores {
		list = append(list, storeFeature(s.Name, s.DisplayName, s.Kind, s.Default, s.Shared, false, false))
	}
	return list
}
