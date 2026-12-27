package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// SetLogSearch turns on log search (chart features.logSearch).
func (h *Handler) SetLogSearch(s *logsearch.Searcher) { h.logSearch = s }

// LogSearchNamespace handles GET /api/v1/namespaces/{namespace}/logsearch.
func (h *Handler) LogSearchNamespace(w http.ResponseWriter, r *http.Request) {
	h.serveLogSearch(w, r, chi.URLParam(r, "namespace"))
}

// LogSearchAll handles GET /api/v1/logsearch (/api/v1/cluster/logsearch at the
// gateway) — every namespace, for a grant not limited to namespaces.
func (h *Handler) LogSearchAll(w http.ResponseWriter, r *http.Request) {
	h.serveLogSearch(w, r, "")
}

// hiddenLogNamespace is the namespace a read across namespaces leaves out: a node shell pod's log is everything its
// terminal printed, so it stays with those who may open a node shell on this cluster, whatever the store collected.
// A read of one namespace goes by the rule on that namespace's route.
func (h *Handler) hiddenLogNamespace(r *http.Request, namespace string) string {
	if namespace != "" {
		return ""
	}
	id, _ := cluster.FromContext(r.Context())
	payload, _ := auth.FromContext(r.Context())
	if payload.HasPermissionForCluster("resource.node.shell", string(id)) {
		return ""
	}
	return h.cfg.NodeShellNamespace
}

// serveLogSearch searches the log store for the request's cluster. The store
// is not Kubernetes, so the cluster is asked as the user whether they may read
// pod logs there (get pods/log) before anything is read.
func (h *Handler) serveLogSearch(w http.ResponseWriter, r *http.Request, namespace string) {
	id, _ := cluster.FromContext(r.Context())
	if !h.logSearch.Configured(r.Context(), string(id)) {
		h.logNotConfigured(w, r, id)
		return
	}
	if err := h.requirePermissionForCluster(r, "resource.pod.read"); err != nil {
		h.handleError(w, err)
		return
	}
	payload, _ := auth.FromContext(r.Context())
	if namespace == "" && len(payload.Namespaces[string(id)]) > 0 {
		response.Error(w, http.StatusForbidden, "your grant on this cluster is limited to namespaces: search one of them ("+strings.Join(payload.Namespaces[string(id)], ", ")+")")
		return
	}

	req, err := logSearchRequest(r, string(id), namespace)
	if err == nil {
		err = h.logSearch.Config().Normalize(&req, time.Now())
	}
	if err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	req.HiddenNamespace = h.hiddenLogNamespace(r, namespace)

	allowed, err := h.canReadPodLogs(r.Context(), namespace)
	if err != nil {
		h.handleError(w, err)
		return
	}
	if !allowed {
		denied := fmt.Errorf("forbidden: the cluster does not let you read pod logs in %s", namespaceOrAll(namespace))
		_ = h.recordAuditWithPayload(r, "k8s.pod.logs.search", "namespace", namespace, namespace, denied, nil, withSource(r, logSearchAudit(req, nil)))
		response.Error(w, http.StatusForbidden, denied.Error())
		return
	}
	if !h.logSearch.Allow(payload.UserID) {
		limited := fmt.Errorf("too many log searches: %d per minute", h.logSearch.Config().PerUserPerMinute)
		_ = h.recordAuditWithPayload(r, "k8s.pod.logs.search", "namespace", namespace, namespace, limited, nil, withSource(r, logSearchAudit(req, nil)))
		response.Error(w, http.StatusTooManyRequests, limited.Error())
		return
	}
	// A sensitive read: not served while the audit store cannot record it.
	if rerr := h.auditReady(r); rerr != nil {
		h.refuseUnaudited(w, r, rerr)
		return
	}

	res, serr := h.logSearch.Search(r.Context(), req)
	if werr := h.recordAuditWithPayload(r, "k8s.pod.logs.search", "namespace", namespace, namespace, serr, nil, withSource(r, logSearchAudit(req, &res))); werr != nil {
		h.refuseUnaudited(w, r, werr)
		return
	}
	if serr != nil {
		status := http.StatusBadGateway
		if errors.Is(serr, logsearch.ErrTimeout) {
			status = http.StatusGatewayTimeout
		}
		logStoreError(w, status, serr)
		return
	}
	response.JSON(w, http.StatusOK, res)
}

// logStoreError answers a failed read of the log store with status, but a
// store Service whose cluster had no free place for the whole wait (503 and
// when to ask again) or that the cluster does not let the person read (403),
// which every read answers alike.
func logStoreError(w http.ResponseWriter, status int, err error) {
	var busy *logsearch.BusyError
	if errors.As(err, &busy) {
		w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(busy.RetryAfter.Seconds()))))
	}
	response.Error(w, logAnswerStatus(status, err), response.Public(err))
}

// logAnswerStatus is the status a failed log read is answered, and the outcome its audit row is folded under: status,
// but 503 for a busy store or unreadable settings and 403 for a Service the person may not read.
func logAnswerStatus(status int, err error) int {
	var busy *logsearch.BusyError
	switch {
	case errors.As(err, &busy), errors.Is(err, logsearch.ErrNamesUnreadable):
		return http.StatusServiceUnavailable
	case errors.Is(err, logsearch.ErrServiceRefused):
		return http.StatusForbidden
	case errors.Is(err, cluster.ErrSharedStoreNoValue):
		return http.StatusConflict
	}
	return status
}

// canReadPodLogs asks the cluster, as the signed-in user, for get pods/log in
// namespace ("" = every namespace), the answer remembered up to a minute.
func (h *Handler) canReadPodLogs(ctx context.Context, namespace string) (bool, error) {
	if h.logSearchCanI != nil {
		return h.logSearchCanI(ctx, namespace)
	}
	return h.svc.MayReadPodLogs(ctx, namespace)
}

// logSearchRequest reads the query string; ranges are RFC 3339 or a "since" duration.
func logSearchRequest(r *http.Request, clusterID, namespace string) (logsearch.Request, error) {
	q := r.URL.Query()
	req := logsearch.Request{
		Cluster:      clusterID,
		Namespace:    namespace,
		Pod:          q.Get("pod"),
		Container:    q.Get("container"),
		WorkloadKind: q.Get("workload_kind"),
		WorkloadName: q.Get("workload_name"),
		Text:         q.Get("q"),
		IgnoreCase:   queryParamBool(r, "ignore_case", false),
		Limit:        queryParamInt(r, "limit", 0),
		Forward:      q.Get("direction") == "forward",
	}
	switch q.Get("match") {
	case "", "contains":
	case "regex":
		req.Regex = true
	default:
		return req, fmt.Errorf("match must be contains or regex")
	}
	if d := q.Get("direction"); d != "" && d != "forward" && d != "backward" {
		return req, fmt.Errorf("direction must be forward or backward")
	}
	for key, dst := range map[string]*time.Time{"start": &req.Start, "end": &req.End} {
		if v := q.Get(key); v != "" {
			t, err := time.Parse(time.RFC3339Nano, v)
			if err != nil {
				return req, fmt.Errorf("%s must be RFC 3339", key)
			}
			*dst = t
		}
	}
	if v := q.Get("since"); v != "" {
		if q.Get("start") != "" {
			return req, fmt.Errorf("since and start are exclusive")
		}
		d, err := time.ParseDuration(v)
		if err != nil || d <= 0 {
			return req, fmt.Errorf("since must be a positive duration")
		}
		end := req.End
		if end.IsZero() {
			end = time.Now()
			req.End = end
		}
		req.Start = end.Add(-d)
	}
	return req, nil
}

// logSearchAudit is the after payload: the filters and how much came back, never the lines.
func logSearchAudit(req logsearch.Request, res *logsearch.Result) json.RawMessage {
	text := req.Text
	if r := []rune(text); len(r) > 200 {
		text = string(r[:200])
	}
	match := "contains"
	if req.Regex {
		match = "regex"
	}
	workload := ""
	if req.WorkloadKind != "" {
		workload = req.WorkloadKind + "/" + req.WorkloadName
	}
	after := map[string]interface{}{
		"q": text, "match": match, "ignore_case": req.IgnoreCase,
		"pod": req.Pod, "container": req.Container, "workload": workload,
		"range_seconds": int64(req.End.Sub(req.Start).Seconds()), "limit": req.Limit,
	}
	if req.HiddenNamespace != "" {
		after["hidden_namespace"] = req.HiddenNamespace
	}
	if res != nil {
		after["lines"] = len(res.Lines)
		after["truncated"] = res.Truncated
		after["bytes"] = res.Bytes
	}
	b, _ := json.Marshal(after)
	return b
}

func namespaceOrAll(ns string) string {
	if ns == "" {
		return "every namespace"
	}
	return "namespace " + ns
}

// logSearchFeature is features.logSearch for GET /api/v1/cluster/features.
// LogSearchStatus handles GET /api/v1/logsearch/status: where the request's
// cluster reads its logs from (its own store or the deployment-wide one) and
// whether that store answers.
func (h *Handler) LogSearchStatus(w http.ResponseWriter, r *http.Request) {
	// ?link= asks a signal link of the dashboards module's query pool (modules.dashboards.signalLinks), which reaches
	// this route when the pool is off: every link is off here, and no store is read for one. With the module off the
	// parameter is not read and the route answers its status, as before the module.
	if link := r.URL.Query().Get("link"); link != "" && h.ModuleOn("dashboards") {
		(&QueryPool{h: h}).serveLink(w, r, link)
		return
	}
	response.JSON(w, http.StatusOK, h.logSearchStatus(r))
}

// logSearchStatus is LogSearchStatus's answer.
func (h *Handler) logSearchStatus(r *http.Request) map[string]interface{} {
	if h.logSearch == nil {
		return map[string]interface{}{"available": false, "source": "none", "message": "log search is off (features.logSearch.enabled=false)"}
	}
	id, _ := cluster.FromContext(r.Context())
	payload, _ := auth.FromContext(r.Context())
	return storeStatusFor(payload, h.logSearch.Status(r.Context(), string(id)))
}

func (h *Handler) logSearchFeature(ctx context.Context) map[string]interface{} {
	if h.logSearch == nil {
		return map[string]interface{}{"enabled": false, "clusters": []string{}}
	}
	c := h.logSearch.Config()
	listCtx, unread := k8s.WithListMark(ctx)
	out := map[string]interface{}{
		"enabled":             true,
		"clusters":            h.logSearch.ClusterIDs(listCtx),
		"logql":               c.LogQLEnabled,
		"defaultRangeMinutes": int(c.DefaultRange.Minutes()),
		"maxRangeMinutes":     int(c.MaxRange.Minutes()),
		"maxLines":            c.MaxLines,
	}
	// only when the registry was not read: "clusters" may then leave out clusters that have a store
	if unread() {
		out["clustersUnread"] = true
	}
	id, _ := cluster.FromContext(ctx)
	if kind := h.logSearch.BackendOf(ctx, string(id)); kind != "" {
		out["backend"] = kind
	}
	if c.VictoriaLogs() {
		out["defaultBackend"] = "victorialogs"
	}
	// The cluster's registered stores, by name; absent for a cluster that registered none, so its answer is as before.
	// nodeGraph is a trace store's alone: a log store has no node graph to draw.
	// With the dashboards module off the list is not shown: only that module's pickers read it.
	if stores := h.logSearch.Stores(ctx, string(id)); len(stores) > 0 && h.ModuleOn("dashboards") {
		list := make([]map[string]interface{}, 0, len(stores))
		for _, s := range stores {
			list = append(list, storeFeature(s.Name, s.DisplayName, s.Kind, s.Default, s.Shared, s.Install, false))
		}
		out["stores"] = list
	}
	// The label names a screen writes a log query of this cluster with: names only, never a value. "" where no selector
	// may be written with it (the cluster's settings cannot be read, or the pod is structured metadata, not a stream
	// label). With the dashboards module off no screen writes such a query and the answer stays as it was.
	if h.ModuleOn("dashboards") {
		out["labels"] = h.logLabelNames(ctx, string(id))
	}
	return out
}

func (h *Handler) logLabelNames(ctx context.Context, id string) map[string]string {
	names := map[string]string{"namespace": "", "pod": "", "container": ""}
	if unreadable := h.logSearch.NamesUnreadable; unreadable != nil && unreadable(ctx, id) {
		return names
	}
	l := h.logSearch.ConfigOf(ctx, id).Labels
	names["namespace"] = l.Namespace
	names["container"] = l.Container
	if !l.PodInMetadata {
		names["pod"] = l.Pod
	} else {
		// no selector may use it: a screen writes it as a label filter after the selector
		names["pod_metadata"] = l.Pod
	}
	return names
}
