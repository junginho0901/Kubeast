package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// docOf is a dashboard of cluster whose panels p0, p1, … each hold one Prometheus query.
func docOf(name, cluster string, exprs ...string) model.Dashboard {
	d := doc(name)
	d.Metadata.Scope.Cluster = cluster
	d.Spec.Panels = map[string]model.Panel{}
	d.Spec.Layout = model.Layout{}
	for i, e := range exprs {
		p := fmt.Sprintf("p%d", i)
		d.Spec.Panels[p] = model.Panel{Title: "Panel " + p, Kind: "timeseries", Queries: []model.Query{{RefID: "A", Store: model.StorePrometheus, Expr: e}}}
		d.Spec.Layout.Items = append(d.Spec.Layout.Items, model.LayoutItem{Panel: p, X: 0, Y: 8 * i, W: 12, H: 8})
	}
	return d
}

func (hs *harness) panels(p auth.TokenPayload, cluster, expr string) (int, []panelMatch) {
	hs.t.Helper()
	rec := hs.do(p, http.MethodGet, "/panels?cluster="+url.QueryEscape(cluster)+"&expr="+url.QueryEscape(expr), nil)
	var out struct {
		Items []panelMatch `json:"items"`
	}
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			hs.t.Fatal(err)
		}
	}
	return rec.Code, out.Items
}

func panelNames(items []panelMatch) []string {
	var out []string
	for _, m := range items {
		out = append(out, m.Title+"/"+m.Panel)
	}
	slices.Sort(out)
	return out
}

// A panel matches only when one of its Prometheus queries reads every metric name the asked query reads, the
// names read by the PromQL parser: not by text, labels or functions around them.
func TestAPanelMatchesOnTheSameMetricNamesOnly(t *testing.T) {
	hs := newHarness(t)
	hs.create(writer, docOf("a", "c1",
		`sum(rate(http_requests_total{job="web"}[5m]))`, // p0: same name
		`http_requests_total_other`,                     // p1: another name
		`{__name__=~"http_requests_total"}`,             // p2: a plain-name regexp is that name
		`{__name__=~"http_.*"}`,                         // p3: reads no name
		`job:http_requests:rate5m`,                      // p4: a recording rule is its name
		`a_total + b_total`,                             // p5: two names
		`rate(http_requests_total[`,                     // p6: cannot be read
	), "shared")
	for _, c := range []struct {
		name, expr string
		want       []string
	}{
		{"by name, whatever labels and functions", `increase(http_requests_total{code="500",job="x"}[1h])`, []string{"Web a/p0", "Web a/p2"}},
		{"a regexp of plain names", `{__name__=~"http_requests_total"}`, []string{"Web a/p0", "Web a/p2"}},
		{"a recording rule", `avg(job:http_requests:rate5m)`, []string{"Web a/p4"}},
		{"two names must both be read", `a_total / http_requests_total`, nil},
		{"both names", `a_total / b_total`, []string{"Web a/p5"}},
		{"one of the two names a panel reads", `a_total`, []string{"Web a/p5"}},
		{"a regexp that is not plain names reads none", `{__name__=~"http_.*"}`, nil},
		{"a query that cannot be read", `rate(http_requests_total[`, nil},
	} {
		code, got := hs.panels(reader, "c1", c.expr)
		if code != http.StatusOK || !slices.Equal(panelNames(got), c.want) {
			t.Errorf("%s: %d %v, want %v", c.name, code, panelNames(got), c.want)
		}
	}
}

// Only what the caller may list, on the cluster asked: another cluster's dashboard, another's private one, and a caller
// with no read there get nothing.
func TestPanelMatchesAreThoseTheCallerMayListOnTheCluster(t *testing.T) {
	hs := newHarness(t)
	hs.create(writer, docOf("shared", "c1", `up`), "shared")
	hs.create(otherWriter, docOf("private", "c1", `up`), "private")
	hs.create(elsewhere, docOf("other", "c2", `up`), "shared")
	if code, got := hs.panels(reader, "c1", `up`); code != http.StatusOK || !slices.Equal(panelNames(got), []string{"Web shared/p0"}) {
		t.Errorf("reader on c1 = %d %v", code, panelNames(got))
	}
	if code, got := hs.panels(otherWriter, "c1", `up`); code != http.StatusOK || !slices.Equal(panelNames(got), []string{"Web private/p0", "Web shared/p0"}) {
		t.Errorf("the owner of a private one = %d %v", code, panelNames(got))
	}
	if code, _ := hs.panels(elsewhere, "c1", `up`); code != http.StatusForbidden {
		t.Errorf("a caller with no read on c1 = %d, want 403", code)
	}
	if code, got := hs.panels(elsewhere, "c2", `up`); code != http.StatusOK || !slices.Equal(panelNames(got), []string{"Web other/p0"}) {
		t.Errorf("c2's reader = %d %v", code, panelNames(got))
	}
	// a caller who reads both clusters is answered the cluster asked, not the other's dashboards
	both := auth.TokenPayload{UserID: "u-both", Perms: auth.PermissionMatrix{"c1": {"resource.*.read"}, "c2": {"resource.*.read"}}}
	if code, got := hs.panels(both, "c1", `up`); code != http.StatusOK || !slices.Equal(panelNames(got), []string{"Web shared/p0"}) {
		t.Errorf("a reader of c1 and c2 asking c1 = %d %v", code, panelNames(got))
	}
	if rec := hs.do(reader, http.MethodGet, "/panels?cluster=c1", nil); rec.Code != http.StatusBadRequest {
		t.Errorf("no expr = %d, want 400", rec.Code)
	}
}

// At most three panels; the ones sharing more label names with the asked query first, then the dashboard changed last.
func TestPanelMatchesAreThreeAtMostOrderedByLabelsThenRecency(t *testing.T) {
	hs := newHarness(t)
	hs.create(writer, docOf("old-two-labels", "c1", `m_total{job="a",code="5"}`), "shared")
	hs.create(writer, docOf("mid-no-labels", "c1", `m_total`), "shared")
	hs.create(writer, docOf("new-no-labels", "c1", `m_total`), "shared")
	hs.create(writer, docOf("newest-one-label", "c1", `m_total{job="a"}`, `m_total{job="a"}`), "shared")
	code, got := hs.panels(reader, "c1", `rate(m_total{job="x",code="y"}[5m])`)
	if code != http.StatusOK || len(got) != 3 {
		t.Fatalf("%d %v, want three", code, panelNames(got))
	}
	want := []string{"Web old-two-labels/p0", "Web newest-one-label/p0", "Web newest-one-label/p1"}
	for i, m := range got {
		if m.Title+"/"+m.Panel != want[i] {
			t.Fatalf("order = %v, want %v", got, want)
		}
	}
}

// A panel's best Prometheus query orders it, not its first one that reads the same metric.
func TestAPanelIsOrderedByItsBestQueryNotItsFirst(t *testing.T) {
	hs := newHarness(t)
	two := docOf("two-queries", "c1", `m_total`)
	p := two.Spec.Panels["p0"]
	p.Queries = append(p.Queries, model.Query{RefID: "B", Store: model.StorePrometheus, Expr: `m_total{job="a",code="5"}`})
	two.Spec.Panels["p0"] = p
	hs.create(writer, two, "shared")
	hs.create(writer, docOf("newer-one-label", "c1", `m_total{job="a"}`), "shared")
	code, got := hs.panels(reader, "c1", `m_total{job="x",code="y"}`)
	if code != http.StatusOK || len(got) != 2 || got[0].Title != "Web two-queries" {
		t.Fatalf("%d %v, want the two-query panel first", code, got)
	}
}

// The candidates are those of the asked cluster: newer dashboards of another cluster the caller reads do not push them out.
func TestOtherClustersDashboardsDoNotFillTheCandidates(t *testing.T) {
	hs := newHarness(t)
	both := auth.TokenPayload{UserID: "u-both", Perms: auth.PermissionMatrix{"c1": {"resource.*.read", "resource.dashboard.write"}, "c2": {"resource.*.read", "resource.dashboard.write"}}}
	c1 := hs.create(both, docOf("c1-only", "c1", `up`), "shared")
	base := time.Now()
	hs.store.rows[c1.Dashboard.Metadata.ID].UpdatedAt = base
	for i := 0; i < 20; i++ {
		e := hs.create(both, docOf(fmt.Sprintf("c2-%d", i), "c2", `up`), "shared")
		hs.store.rows[e.Dashboard.Metadata.ID].UpdatedAt = base.Add(time.Duration(i+1) * time.Minute)
	}
	code, got := hs.panels(both, "c1", `up`)
	if code != http.StatusOK || len(got) != 1 {
		t.Fatalf("%d %v, want the c1 panel", code, panelNames(got))
	}
}

// A dashboard of every cluster uses the metric on the cluster asked: it is answered to a person who may list it, a
// panel of the metric alone before one that reads another beside it.
func TestPanelMatchesHoldDashboardsOfEveryCluster(t *testing.T) {
	hs := newHarness(t)
	hs.create(admin, docOf("everywhere", "*", `up`), "shared")
	hs.create(admin, docOf("mine", "*", `up`), "private")
	hs.create(writer, docOf("ratio", "c1", `used / limit`), "shared")
	hs.create(writer, docOf("older-alone", "c1", `used`), "shared")
	hs.create(writer, docOf("newer-ratio", "c1", `used / limit`), "shared")
	all := auth.TokenPayload{UserID: "u-all", Perms: auth.PermissionMatrix{"*": {"resource.*.read"}}}
	if code, got := hs.panels(all, "c1", `up`); code != http.StatusOK || !slices.Equal(panelNames(got), []string{"Web everywhere/p0"}) {
		t.Errorf("a reader of every cluster = %d %v", code, panelNames(got))
	}
	if code, got := hs.panels(reader, "c1", `up`); code != http.StatusOK || len(got) != 0 {
		t.Errorf("a reader of c1 alone lists no dashboard of every cluster: %d %v", code, panelNames(got))
	}
	code, got := hs.panels(reader, "c1", `used`)
	if code != http.StatusOK || len(got) != 3 || got[0].Title != "Web older-alone" {
		t.Errorf("used = %d %v", code, got)
	}
}

// A query that cannot be read is answered unread, so that the screen does not say no panel reads it.
func TestAQueryThatCannotBeReadIsAnsweredUnread(t *testing.T) {
	hs := newHarness(t)
	for expr, unread := range map[string]bool{`rate(up[`: true, `up`: false} {
		rec := hs.do(reader, http.MethodGet, "/panels?cluster=c1&expr="+url.QueryEscape(expr), nil)
		if got := strings.Contains(rec.Body.String(), `"unread":true`); got != unread {
			t.Errorf("%s: %d %s", expr, rec.Code, rec.Body.String())
		}
	}
}

// An answer that left panels out says so.
func TestAnAnswerCutAtThreePanelsSaysThereAreMore(t *testing.T) {
	for n, want := range map[int]bool{3: false, 4: true} {
		hs := newHarness(t)
		exprs := make([]string, n)
		for i := range exprs {
			exprs[i] = `up`
		}
		hs.create(writer, docOf("a", "c1", exprs...), "shared")
		rec := hs.do(reader, http.MethodGet, "/panels?cluster=c1&expr=up", nil)
		var out struct {
			Items []panelMatch `json:"items"`
			More  bool         `json:"more"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		if len(out.Items) != 3 || out.More != want {
			t.Errorf("%d panels: %d answered, more = %v, want %v", n, len(out.Items), out.More, want)
		}
	}
}
