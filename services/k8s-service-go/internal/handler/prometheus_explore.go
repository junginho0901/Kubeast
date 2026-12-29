package handler

import (
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// Finding what the cluster's Prometheus holds (the AI's discovery tools read
// these): GET /api/v1/prometheus/{metrics,labels,rules,targets}. Reads like the
// queries — no audit row, the caller's identity on an in-cluster Prometheus.

const (
	promNamesDefault  = 50
	promNamesMax      = 200
	promNameStartsMax = 8
	// namespaces one read of metric names may put first
	promNameNamespacesMax = 5
	promValuesMax         = 200
	promMaxWindow         = 7 * 24 * time.Hour
)

// a Kubernetes namespace name
var namespaceName = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$`)

// A label name as Prometheus writes it, plus the dots of untranslated OTel names.
var promLabelName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$`)

func boundedInt(raw string, def, max int) int {
	n, err := strconv.Atoi(raw)
	if err != nil || n <= 0 {
		return def
	}
	if n > max {
		return max
	}
	return n
}

// promUnavailable answers (and returns true) for a cluster without a Prometheus or a caller refused the cluster's
// (promClusterWide). In that order: a cluster with no store has nothing to refuse, and the screens say no permission
// for a refusal.
func (h *Handler) promUnavailable(w http.ResponseWriter, r *http.Request) bool {
	return h.promUnavailableWith(w, r, promClusterWide)
}

// promNamespaceUnavailable is promUnavailable for the reads a grant limited to namespaces may make, narrowed to those
// namespaces (promNamespaceRead): the metric names and the label values.
func (h *Handler) promNamespaceUnavailable(w http.ResponseWriter, r *http.Request) bool {
	return h.promUnavailableWith(w, r, promNamespaceRead)
}

func (h *Handler) promUnavailableWith(w http.ResponseWriter, r *http.Request, allowed func(http.ResponseWriter, *http.Request) bool) bool {
	if !h.svc.PrometheusAvailable(r.Context()) {
		response.JSON(w, http.StatusOK, map[string]interface{}{"available": false})
		return true
	}
	return !allowed(w, r)
}

// PrometheusMetrics — metric names seen in the last hour containing ?pattern=,
// up to ?limit= (default 50, max 200), with type, help and unit when the store
// keeps metadata. ?prefer= puts the names that hold it first. ?namespace=a,b lists the names of those namespaces' series first ("namespace_names" says how many of
// the listed ones they are) and ?spread=1 has a cut list take each first word in turn.
func (h *Handler) PrometheusMetrics(w http.ResponseWriter, r *http.Request) {
	if h.promNamespaceUnavailable(w, r) {
		return
	}
	h.prometheusMetrics(w, r)
}

// prometheusMetrics is PrometheusMetrics past its door (the query pool's has its own, QueryPool.PrometheusMetrics).
func (h *Handler) prometheusMetrics(w http.ResponseWriter, r *http.Request) {
	h.prometheusMetricsOf(w, r, nil)
}

// prometheusMetricsOf is prometheusMetrics saying the namespaces the read is held to (none: the whole cluster).
func (h *Handler) prometheusMetricsOf(w http.ResponseWriter, r *http.Request, namespaces []string) {
	limit := boundedInt(r.URL.Query().Get("limit"), promNamesDefault, promNamesMax)
	q := r.URL.Query()
	var parts []string
	if v := q.Get("parts"); v != "" {
		parts = strings.Split(v, ",")
	}
	startsMax := 0
	if q.Get("unlisted") == "1" {
		startsMax = promNameStartsMax
	}
	ctx, partial := k8s.WithPartialNote(r.Context())
	order := k8s.PromNameOrder{Spread: q.Get("spread") == "1", Prefer: q.Get("prefer")}
	// these only order the list, so what is not a namespace name is left out rather than refused
	for _, ns := range strings.Split(q.Get("namespace"), ",") {
		if ns = strings.TrimSpace(ns); namespaceName.MatchString(ns) && len(order.Namespaces) < promNameNamespacesMax {
			order.Namespaces = append(order.Namespaces, ns)
		}
	}
	metrics, total, starts, inside, err := h.svc.PrometheusMetricNamesOrdered(ctx, q.Get("pattern"), parts, limit, startsMax, order)
	if err != nil {
		h.handleError(w, err)
		return
	}
	answer := map[string]interface{}{
		"available": true, "metrics": metrics, "total": total, "truncated": total > len(metrics),
	}
	// how many of the listed names, the first ones, the asked namespaces' series have
	if len(order.Namespaces) > 0 && inside >= 0 {
		answer["namespace_names"] = inside
	}
	if starts != nil {
		answer["unlisted"] = starts
	}
	if warnings := partial(); warnings != nil {
		answer["warnings"] = warnings
	}
	// the names of a read held to namespaces are those namespaces' only, and the answer says which, as a query's does
	if len(namespaces) > 0 {
		answer["namespaces"] = namespaces
	}
	response.JSON(w, http.StatusOK, answer)
}

// PrometheusLabels — label names on the series ?selector= matches, or the
// values of ?label=, within ?since= (default 1h, max 7d), up to ?limit=
// (default and max 200).
func (h *Handler) PrometheusLabels(w http.ResponseWriter, r *http.Request) {
	if h.promNamespaceUnavailable(w, r) {
		return
	}
	h.prometheusLabels(w, r)
}

// prometheusLabels is PrometheusLabels past its door (the query pool's has its own, QueryPool.PrometheusLabels).
func (h *Handler) prometheusLabels(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	label := strings.TrimSpace(q.Get("label"))
	if label != "" && !promLabelName.MatchString(label) {
		response.Error(w, http.StatusBadRequest, "label: not a label name")
		return
	}
	since := time.Hour
	if v := q.Get("since"); v != "" {
		d, err := time.ParseDuration(v)
		if err != nil || d <= 0 {
			response.Error(w, http.StatusBadRequest, "since must be a positive duration")
			return
		}
		since = min(d, promMaxWindow)
	}
	start, end, ok := labelsRange(q)
	if !ok {
		response.Error(w, http.StatusBadRequest, "start and end must both be Unix seconds, end after start")
		return
	}
	limit := boundedInt(q.Get("limit"), promValuesMax, promValuesMax)
	ctx, partial := k8s.WithPartialNote(r.Context())
	var vals []string
	var err error
	if end.IsZero() {
		vals, err = h.svc.PrometheusLabels(ctx, label, q.Get("selector"), since, limit)
	} else {
		since = end.Sub(start)
		vals, err = h.svc.PrometheusLabelsBetween(ctx, label, q.Get("selector"), start, end, limit)
	}
	if err != nil {
		h.handleError(w, err)
		return
	}
	truncated := len(vals) > limit
	if truncated {
		vals = vals[:limit]
	}
	key := "names"
	if label != "" {
		key = "values"
	}
	answer := map[string]interface{}{
		"available": true, "label": label, key: vals, "truncated": truncated, "since": since.String(),
	}
	if warnings := partial(); warnings != nil {
		answer["warnings"] = warnings
	}
	response.JSON(w, http.StatusOK, answer)
}

// labelsRange is the start and end of a label read over a range that is not "since back from now": both zero when
// neither was sent, not ok for one alone or a range that is none. A range past promMaxWindow keeps its end.
func labelsRange(q url.Values) (start, end time.Time, ok bool) {
	from, to := q.Get("start"), q.Get("end")
	if from == "" && to == "" {
		return start, end, true
	}
	a, errA := strconv.ParseInt(from, 10, 64)
	b, errB := strconv.ParseInt(to, 10, 64)
	if errA != nil || errB != nil || a < 0 || b <= a {
		return start, end, false
	}
	a = max(a, b-int64(promMaxWindow/time.Second))
	return time.Unix(a, 0), time.Unix(b, 0), true
}

// PrometheusRules — alerting and recording rules (?type=alert|record, ?rule=
// part of the name) with their active alerts; on a shared store the alerts are
// this cluster's only, as are the rules (PrometheusRules), and "shared" says so.
// "unlabelled" is there only when a shared store holds rules of no cluster.
func (h *Handler) PrometheusRules(w http.ResponseWriter, r *http.Request) {
	if h.promUnavailable(w, r) {
		return
	}
	ruleType := r.URL.Query().Get("type")
	if ruleType != "" && ruleType != "alert" && ruleType != "record" {
		response.Error(w, http.StatusBadRequest, "type must be alert or record")
		return
	}
	list, err := h.svc.PrometheusRules(r.Context(), ruleType, r.URL.Query().Get("rule"))
	if err != nil {
		h.handleError(w, err)
		return
	}
	answer := map[string]interface{}{"available": true, "rules": list.Rules, "shared": list.Shared}
	if list.Unlabelled > 0 {
		answer["unlabelled"] = list.Unlabelled
	}
	response.JSON(w, http.StatusOK, answer)
}

// PrometheusTSDBStatus — the store's heaviest metric and label names (one read in five minutes). A store shared with
// other clusters would show theirs, so it answers "shared" and no list; the door already refuses a grant limited to
// namespaces.
func (h *Handler) PrometheusTSDBStatus(w http.ResponseWriter, r *http.Request) {
	if h.promUnavailable(w, r) {
		return
	}
	status, shared, err := h.svc.PrometheusTSDBStatus(r.Context())
	if err != nil {
		h.handleError(w, err)
		return
	}
	if shared {
		response.JSON(w, http.StatusOK, map[string]interface{}{"available": true, "shared": true})
		return
	}
	response.JSON(w, http.StatusOK, map[string]interface{}{"available": true, "shared": false, "status": status})
}

// PrometheusTargets — scrape targets and their health; source says whether
// they came from the targets API or from the `up` series.
func (h *Handler) PrometheusTargets(w http.ResponseWriter, r *http.Request) {
	if h.promUnavailable(w, r) {
		return
	}
	targets, source, err := h.svc.PrometheusTargets(r.Context())
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]interface{}{"available": true, "targets": targets, "source": source})
}
