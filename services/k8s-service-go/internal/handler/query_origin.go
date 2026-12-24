package handler

import (
	"net/http"
	"strings"

	"github.com/prometheus/client_golang/prometheus"
)

// QueryOriginHeader says where a read of the query pool comes from: "<screen>/<panel kind>" from the console
// ("dashboard/timeseries", "explore/logs") or "ai" from the AI's own reads. Only the names below are counted and
// anything else is "other", so a client cannot make a series: the counts are by screen, panel kind and caller, never by
// person, cluster or query.
const QueryOriginHeader = "X-Kubeast-Query-Origin"

var queryOriginScreens = []string{"dashboard", "explore", "editor", "other"}

var queryOriginKinds = []string{
	"timeseries", "stat", "gauge", "bargauge", "table", "logs", "traces", "text", "heatmap", "statetimeline", "statushistory",
	"barchart", "piechart", "histogram", "xychart", "trend", "candlestick", "nodegraph", "flamegraph", "none", "other",
}

var queryOriginReads = prometheus.NewCounterVec(prometheus.CounterOpts{
	Name:        "kubeast_query_origin_reads_total",
	Help:        "Reads the query pool (SERVER_ROLE=query) took, by the screen they were made for (dashboard, explore, editor, other), the kind of panel and the caller (human, ai); never by person, cluster or query.",
	ConstLabels: prometheus.Labels{"service": "k8s"},
}, []string{"screen", "panel_kind", "caller"})

func init() {
	for _, s := range queryOriginScreens {
		for _, k := range queryOriginKinds {
			queryOriginReads.WithLabelValues(s, k, "human")
		}
	}
	queryOriginReads.WithLabelValues("other", "none", "ai")
}

func oneOf(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

// queryOriginOf reads the header: the screen, the panel kind and the caller, each from its fixed list.
func queryOriginOf(v string) (screen, kind, caller string) {
	if v == "ai" {
		return "other", "none", "ai"
	}
	screen, kind, _ = strings.Cut(v, "/")
	if !oneOf(queryOriginScreens, screen) {
		screen = "other"
	}
	if !oneOf(queryOriginKinds, kind) {
		kind = "other"
	}
	return screen, kind, "human"
}

// QueryOriginCollectors is the origin count alone, for a server of role all or api: the AI's reads come to its routes.
func QueryOriginCollectors() []prometheus.Collector {
	return []prometheus.Collector{queryOriginReads}
}

// QueryOriginAI counts a read that says it is the AI's (QueryOriginHeader "ai") and nothing else, for the routes of a
// server that is not the query pool: the console's reads there are not the pool's, so they are not counted.
func QueryOriginAI(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(QueryOriginHeader) == "ai" {
			queryOriginReads.WithLabelValues("other", "none", "ai").Inc()
		}
		next.ServeHTTP(w, r)
	})
}

// QueryOrigin counts each read it passes by where the read says it comes from (QueryOriginHeader).
func QueryOrigin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		screen, kind, caller := queryOriginOf(r.Header.Get(QueryOriginHeader))
		queryOriginReads.WithLabelValues(screen, kind, caller).Inc()
		next.ServeHTTP(w, r)
	})
}
