package handler

import (
	"context"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/signallinks"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// The exemplars of a dashboard panel's Prometheus query (signal link ⑥, decision D-10: from a metric's point to its
// trace), the query pool's GET /api/v1/prometheus/query_exemplars. A panel reads them only for a query whose exemplar
// toggle is on, with the range and step of its series read, and only where the cluster's signal links are on and the
// kind exemplarToTrace is not turned off: otherwise the answer says why, reads nothing and takes nothing of the
// person's minute. A read takes one of the person's Prometheus reads a minute (QueryLimit), is held to the grant's
// namespaces as the other reads (promRead, the matchers in every selector of the query), ends after
// exemplarReadTimeout, and keeps at most one exemplar a step of each series (the highest), exemplarsPerSeries a series
// and exemplarsMax in all, saying how many it left out ("more"). Like the other Prometheus reads it leaves no audit row.
const (
	// exemplarsPerSeries is the most points a series keeps: one a step, and past this many steps one a wider slot.
	exemplarsPerSeries = 100
	// exemplarsMax is the most points an answer keeps, the series taken in the order of their labels.
	exemplarsMax = 500
)

// exemplarReadTimeout is how long an exemplar read may take (a test shortens it): it is a layer over a drawing the
// series read has already drawn, and the store's own read of a series takes up to 15 s.
var exemplarReadTimeout = 10 * time.Second

// exemplarTraceLabels are the labels an exemplar's trace ID is read from, in this order: OpenTelemetry's trace_id (the
// span metrics connector, the OpenTelemetry SDKs), Tempo's metrics-generator traceID, and two other spellings.
var exemplarTraceLabels = []string{"trace_id", "traceID", "traceId", "TraceID"}

var exemplarTraceID = regexp.MustCompile(signallinks.IDPattern)

// exemplarsOff is why the cluster's exemplars are not read, or "" when they are: no pool (the console's route), the
// cluster's signal link mode off, or the kind turned off.
func (p *QueryPool) exemplarsOff(clusterID string) string {
	if p == nil {
		return "exemplars are read through the dashboards' query pool with the cluster's signal links on (modules.dashboards.queryPool, modules.dashboards.signalLinks)"
	}
	if p.opts.SignalLinks.ModeOf(clusterID) == signallinks.ModeOff {
		return "the cluster's signal links are off (modules.dashboards.signalLinks)"
	}
	if on, named := p.opts.SignalLinks.Kinds[signallinks.KindExemplarToTrace]; named && !on {
		return "turned off (modules.dashboards.signalLinks.kinds.exemplarToTrace)"
	}
	return ""
}

// PrometheusQueryExemplars backs the pool's GET /api/v1/prometheus/query_exemplars.
func (p *QueryPool) PrometheusQueryExemplars(w http.ResponseWriter, r *http.Request) {
	p.h.poolPrometheusQueryExemplars(w, r, p)
}

// PrometheusQueryExemplars backs k8s-service's own GET /api/v1/prometheus/query_exemplars, which the gateway's
// /api/v1/obs/ reaches with the query pool off: it has no signal links, so it answers off and reads nothing.
func (h *Handler) PrometheusQueryExemplars(w http.ResponseWriter, r *http.Request) {
	h.poolPrometheusQueryExemplars(w, r, nil)
}

func (h *Handler) poolPrometheusQueryExemplars(w http.ResponseWriter, r *http.Request, p *QueryPool) {
	q := r.URL.Query()
	query := q.Get("query")
	if query == "" {
		response.JSON(w, http.StatusBadRequest, map[string]string{"detail": "query parameter required"})
		return
	}
	start, end, step, ok := poolRange(w, q)
	if !ok {
		return
	}
	id, _ := cluster.FromContext(r.Context())
	if off := p.exemplarsOff(string(id)); off != "" {
		response.JSON(w, http.StatusOK, map[string]interface{}{"off": off, "results": []interface{}{}})
		return
	}
	if !h.svc.PrometheusAvailable(r.Context()) {
		response.JSON(w, http.StatusOK, map[string]interface{}{"available": false, "results": []interface{}{}})
		return
	}
	ctx, scope, ok := p.promRead(w, r)
	if !ok {
		return
	}
	person, _ := auth.FromContext(ctx)
	if !p.promLimit.allow(w, person.UserID) {
		return
	}
	read, cancel := context.WithTimeout(ctx, exemplarReadTimeout)
	defer cancel()
	series, err := h.svc.PrometheusQueryExemplars(read, query, time.Unix(start, 0), time.Unix(end, 0))
	if err != nil {
		h.handleError(w, err)
		return
	}
	answer := exemplarAnswer(series, start, end, step)
	if len(scope) > 0 {
		answer["namespaces"] = scope
	}
	response.JSON(w, http.StatusOK, answer)
}

// exemplarPoint is one exemplar as an answer gives it.
type exemplarPoint struct {
	T       float64           `json:"t"`
	V       float64           `json:"v"`
	Labels  map[string]string `json:"labels"`
	TraceID string            `json:"traceId,omitempty"`
}

// exemplarAnswer is the answer of the store's series: each series' exemplars of the range, one a slot (the highest
// value; the earliest of equal ones), the slot a step or, past exemplarsPerSeries steps, the range in exemplarsPerSeries
// slots; then exemplarsMax points in all, the series in the order of their labels so a refresh keeps the same ones.
// read is how many exemplars the store answered, more how many of those the slots kept that the cap left out. A value
// that is NaN or an infinity has no place on the axis and is left out.
func exemplarAnswer(series []k8s.PrometheusExemplarSeries, start, end, step int64) map[string]interface{} {
	width := float64(step)
	if span := float64(end - start); span/width > exemplarsPerSeries {
		width = math.Ceil(span / exemplarsPerSeries)
	}
	type kept struct {
		key    string
		metric map[string]string
		points []exemplarPoint
	}
	read := 0
	all := make([]kept, 0, len(series))
	for _, s := range series {
		slots := map[int]exemplarPoint{}
		for _, e := range s.Exemplars {
			read++
			if math.IsNaN(e.V) || math.IsInf(e.V, 0) {
				continue
			}
			slot := int(math.Floor((e.T - float64(start)) / width))
			slot = max(0, min(slot, exemplarsPerSeries-1))
			if was, taken := slots[slot]; taken && (was.V > e.V || (was.V == e.V && was.T <= e.T)) {
				continue
			}
			slots[slot] = exemplarPoint{T: e.T, V: e.V, Labels: e.Labels, TraceID: traceIDOf(e.Labels)}
		}
		points := make([]exemplarPoint, 0, len(slots))
		for _, pt := range slots {
			points = append(points, pt)
		}
		sort.Slice(points, func(i, j int) bool { return points[i].T < points[j].T })
		all = append(all, kept{key: stringLabelsKey(s.Metric), metric: s.Metric, points: points})
	}
	sort.SliceStable(all, func(i, j int) bool { return all[i].key < all[j].key })
	results := make([]map[string]interface{}, 0, len(all))
	room, more := exemplarsMax, 0
	for _, s := range all {
		if len(s.points) == 0 {
			continue
		}
		take := min(room, len(s.points))
		more += len(s.points) - take
		room -= take
		if take == 0 {
			continue
		}
		results = append(results, map[string]interface{}{"metric": s.metric, "exemplars": s.points[:take]})
	}
	answer := map[string]interface{}{"available": true, "results": results, "read": read}
	if more > 0 {
		answer["more"] = more
	}
	return answer
}

// traceIDOf is the trace ID an exemplar's labels hold (exemplarTraceLabels), lower-cased, when it is one as the
// console reads one (signallinks.IDPattern), else "".
func traceIDOf(labels map[string]string) string {
	for _, name := range exemplarTraceLabels {
		if v := strings.ToLower(strings.TrimSpace(labels[name])); v != "" {
			if exemplarTraceID.MatchString(v) {
				return v
			}
			return ""
		}
	}
	return ""
}

// stringLabelsKey is a label set as one string in the order of its names.
func stringLabelsKey(m map[string]string) string {
	names := make([]string, 0, len(m))
	for name := range m {
		names = append(names, name)
	}
	sort.Strings(names)
	var b strings.Builder
	for _, name := range names {
		b.WriteString(name)
		b.WriteByte('=')
		b.WriteString(m[name])
		b.WriteByte(0)
	}
	return b.String()
}
