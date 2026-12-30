package api

import (
	"errors"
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
	exact   bool
	updated time.Time
}

// panels answers the stored panels of the dashboards of a cluster, and of every cluster, that read the metrics of a
// PromQL query (what an AI answer read), at most three (more: others were found, or dashboards were not looked into): one list read of the candidates the metric index names, their documents read here and
// not sent, nothing run. A panel matches when one of its Prometheus queries reads every metric name the asked query
// reads, alone or beside others (names the parser reads, so a `{__name__=~"a|b"}` of plain names counts as a and b, a recording rule is
// its name, and a query that reads no name or cannot be read matches nothing). Its labels are not a condition. A panel
// that reads those names and no other comes first, then more label names in common, then the dashboard changed last.
// The dashboards are those the caller may list, of that cluster and of scope "*". A query no metric name can be read from is
// answered unread, so an empty answer is not taken for no panel.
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
		writeJSON(w, http.StatusOK, map[string]any{"items": items, "unread": true})
		return
	}
	clusters := []string{cluster}
	if may(p, PermRead, "*") && !limitedToNone(p, "*") {
		clusters = append(clusters, "*", "") // "" is stored for "*" too (readableClusters)
	}
	hidden, open, err := a.folderTexts(r.Context(), p, levelView, false)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	rows, next, err := a.Store.List(r.Context(), store.ListQuery{FolderHidden: hidden, FolderOpen: open, Viewer: p.UserID, Clusters: store.Clusters{Only: clusters},
		Search: search.Query{Metrics: names}, Limit: panelCandidates, ByTeam: a.Teams != nil,
		Manage: clustersHolding(p, PermManage)})
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	for _, row := range rows {
		if !a.mayList(r.Context(), p, row) || !slices.Contains(clusters, row.Scope.Cluster) {
			continue
		}
		d, err := a.Store.Get(r.Context(), row.ID)
		if errors.Is(err, store.ErrNotFound) {
			continue // deleted since the list
		}
		if err != nil {
			response.InternalError(w, r, err)
			return
		}
		// the document is of the row as it is now: judged again
		if c := d.Doc.Metadata.Scope.Cluster; !a.seen(r.Context(), p, dashboardFacts(d)) || !may(p, PermRead, c) || limitedToNone(p, c) {
			continue
		}
		for name, panel := range d.Doc.Spec.Panels {
			if m, reads := panelReads(panel, names, keys); reads {
				items = append(items, panelMatch{ID: row.ID, Title: row.Title, Panel: name, PanelTitle: panel.Title, overlap: m.overlap, exact: m.exact, updated: row.UpdatedAt})
			}
		}
	}
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].exact != items[j].exact {
			return items[i].exact
		}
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
	more := len(items) > panelMax || next != "" || teamsUnread(r.Context())
	if len(items) > panelMax {
		items = items[:panelMax]
	}
	answer := map[string]any{"items": items, "more": more}
	if teamsUnread(r.Context()) {
		answer["teams_unread"] = true
	}
	writeJSON(w, http.StatusOK, answer)
}

// reading is how a panel's best query reads the asked one: exact when it reads no other metric, overlap the label
// names they share.
type reading struct {
	exact   bool
	overlap int
}

// panelReads says whether one of the panel's Prometheus queries reads every one of names, and how its best such query
// compares with the asked one (keys are the asked query's label names).
func panelReads(panel model.Panel, names, keys []string) (best reading, reads bool) {
	for _, q := range panel.Queries {
		if q.Store != model.StorePrometheus && q.Store != "" {
			continue
		}
		have, haveKeys, ok := search.ExprMetrics(q.Expr)
		if !ok || slices.ContainsFunc(names, func(n string) bool { return !slices.Contains(have, n) }) {
			continue
		}
		m := reading{exact: len(have) == len(names)}
		for _, k := range haveKeys {
			if slices.Contains(keys, k) {
				m.overlap++
			}
		}
		if !reads || m.exact && !best.exact || m.exact == best.exact && m.overlap > best.overlap {
			best = m
		}
		reads = true
	}
	return best, reads
}
