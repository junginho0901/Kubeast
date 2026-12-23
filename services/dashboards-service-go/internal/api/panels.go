package api

import (
	"net/http"
	"slices"
	"sort"
	"strconv"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/search"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

const (
	panelExprMax    = 4000
	panelCandidates = 20 // dashboards looked into, the newest first
	panelMax        = 3  // panels answered
)

// panelMatch is one stored panel that reads the same metric as the asked query.
type panelMatch struct {
	ID         string `json:"dashboard_id"`
	Title      string `json:"dashboard_title"`
	Panel      string `json:"panel"`
	PanelTitle string `json:"panel_title"`

	overlap int
	updated time.Time
}

// panels answers the stored panels of a cluster's dashboards that read the same metric as a PromQL query (what an AI
// answer read), at most three: one list read of the candidates the metric index names, their documents read here and
// not sent, nothing run. A panel matches when one of its Prometheus queries reads exactly the metric names the asked
// query reads (names the parser reads, so a `{__name__=~"a|b"}` of plain names counts as a and b, a recording rule is
// its name, and a query that reads no name or cannot be read matches nothing). Its labels are not a condition; they
// order the panels: more label names in common first, then the dashboard changed last. The dashboards are those the
// caller may list, of that cluster alone.
func (a *API) panels(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	qv := r.URL.Query()
	cluster, expr := qv.Get("cluster"), qv.Get("expr")
	if cluster == "" || expr == "" || len(expr) > panelExprMax {
		writeError(w, http.StatusBadRequest, "cluster and expr (at most "+strconv.Itoa(panelExprMax)+" bytes) are required")
		return
	}
	if !may(p, PermRead, cluster) || limitedToNone(p, cluster) {
		writeError(w, http.StatusForbidden, "You do not hold "+PermRead+" on "+describeCluster(cluster))
		return
	}
	names, keys, ok := search.ExprMetrics(expr)
	items := []panelMatch{}
	if !ok || len(names) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"items": items})
		return
	}
	rows, _, err := a.Store.List(r.Context(), store.ListQuery{Viewer: p.UserID, Clusters: store.Clusters{Only: []string{cluster}},
		Search: search.Query{Metrics: names}, Limit: panelCandidates, ByTeam: a.Teams != nil})
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	for _, row := range rows {
		if !a.mayList(r.Context(), p, row) || row.Scope.Cluster != cluster {
			continue
		}
		d, err := a.Store.Get(r.Context(), row.ID)
		if err != nil {
			continue
		}
		for name, panel := range d.Doc.Spec.Panels {
			if overlap, same := panelReads(panel, names, keys); same {
				items = append(items, panelMatch{ID: row.ID, Title: row.Title, Panel: name, PanelTitle: panel.Title, overlap: overlap, updated: row.UpdatedAt})
			}
		}
	}
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].overlap != items[j].overlap {
			return items[i].overlap > items[j].overlap
		}
		if !items[i].updated.Equal(items[j].updated) {
			return items[i].updated.After(items[j].updated)
		}
		if items[i].ID != items[j].ID {
			return items[i].ID < items[j].ID
		}
		return items[i].Panel < items[j].Panel
	})
	if len(items) > panelMax {
		items = items[:panelMax]
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

// panelReads says whether one of the panel's Prometheus queries reads exactly names, and how many label names the
// best such query shares with keys.
func panelReads(panel model.Panel, names, keys []string) (overlap int, same bool) {
	for _, q := range panel.Queries {
		if q.Store != model.StorePrometheus && q.Store != "" {
			continue
		}
		have, haveKeys, ok := search.ExprMetrics(q.Expr)
		if !ok || !slices.Equal(have, names) {
			continue
		}
		n := 0
		for _, k := range haveKeys {
			if slices.Contains(keys, k) {
				n++
			}
		}
		if !same || n > overlap {
			overlap = n
		}
		same = true
	}
	return overlap, same
}
