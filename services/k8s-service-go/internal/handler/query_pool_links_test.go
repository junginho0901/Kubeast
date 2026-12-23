package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/signallinks"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// linkLoki answers the label names of the store and, for any other path, one line; it counts both.
type linkLoki struct {
	labels  atomic.Int64
	queries atomic.Int64
	names   []string
}

func (l *linkLoki) serve(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/loki/api/v1/labels" {
		l.labels.Add(1)
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"status": "success", "data": l.names})
		return
	}
	l.queries.Add(1)
	lokiAnswers("line")(w, r)
}

func newLinkPool(t *testing.T, raw string, scope bool) (*logSearchFixture, *QueryPool, *linkLoki) {
	t.Helper()
	loki := &linkLoki{names: []string{"k8s_cluster_name", "k8s_namespace_name", "k8s_pod_name", "k8s_container_name", "service_name"}}
	f := newLogQLFixture(t, loki.serve)
	// the cluster's answer about pod logs, safe for clicks at once
	f.h.logSearchCanI = func(_ context.Context, ns string) (bool, error) { return ns != "secret-team", nil }
	links, err := signallinks.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	return f, NewQueryPool(f.h, QueryPoolOptions{SignalLinks: links, NamespaceScope: scope}), loki
}

// withTraces gives the handler a trace store of cluster self, never asked here: the pool reads that cluster's traces.
func withTraces(t *testing.T, h *Handler) {
	t.Helper()
	s, err := traces.New(traces.Config{Enabled: true, URL: "http://127.0.0.1:9", ClusterAttribute: "k8s.cluster.name", NamespaceAttribute: "k8s.namespace.name",
		Clusters: map[string]string{"self": "kubeast"}, DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxTraces: 10, Timeout: time.Second, PerUserPerMinute: 5})
	if err != nil {
		t.Fatal(err)
	}
	h.SetTraceStore(s)
}

// spanQuery is a span of ten minutes ago, inside the log store's range, so the click's query runs as it is.
func spanQuery(kind, namespace, pod string, extra ...string) string {
	start := time.Now().Add(-10 * time.Minute).UTC().Truncate(time.Second).Format(time.RFC3339Nano)
	v := url.Values{"link": {kind}, "traceId": {strings.Repeat("ab12", 8)}, "spanId": {strings.Repeat("cd34", 4)}, "name": {"GET /"},
		"service": {"web"}, "namespace": {namespace}, "pod": {pod}, "start": {start}, "durationMs": {"150"}}
	for i := 0; i+1 < len(extra); i += 2 {
		v.Add(extra[i], extra[i+1])
	}
	return "/api/v1/logsearch/status?" + v.Encode()
}

type linkAnswer struct {
	Link struct {
		Mode string
		Kind string
		Logs *struct {
			On, Approximate       bool
			Query, Reason, Filter string
			Start, End            time.Time
			Dropped               []string
		}
		Metrics *struct {
			On      bool
			Reason  string
			Queries []struct{ Name, Store, Query string }
			Off     []struct{ Name, Reason string }
		}
		Pod *struct {
			On                     bool
			Namespace, Pod, Reason string
		}
		Traces *struct {
			On            bool
			Query, Reason string
			RangeSeconds  int
		}
	}
}

func askLink(t *testing.T, p *QueryPool, target string, who auth.TokenPayload) linkAnswer {
	t.Helper()
	w := poolLog(p.LogSearchStatus, target, who)
	if w.Code != http.StatusOK {
		t.Fatalf("%s: %d %s", target, w.Code, w.Body)
	}
	var a linkAnswer
	if err := json.Unmarshal(w.Body.Bytes(), &a); err != nil {
		t.Fatal(err)
	}
	return a
}

// One click of a span's logs: the link of the span's namespace and pod in its time, filtered by nothing the console
// reads here (it reads no trace IDs), so approximate; the store's label names are read once for every click within
// their minute, whoever clicks and whichever span, and once more after it. No audit row.
func TestTheLabelNamesAreReadOncePerMinuteForEveryClick(t *testing.T) {
	f, pool, loki := newLinkPool(t, `{"mode":"auto"}`, false)
	now := time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)
	pool.linkNames.now = func() time.Time { return now }
	for i := 0; i < 50; i++ {
		who := logqlUser
		if i%2 == 1 {
			who = otherLogReader
		}
		a := askLink(t, pool, spanQuery("spanToLogs", "apps", fmt.Sprintf("web-%d", i)), who)
		l := a.Link.Logs
		if !l.On || !l.Approximate || l.Filter != "none" || l.Query != fmt.Sprintf(`{k8s_namespace_name="apps", k8s_pod_name="web-%d", service_name="web"}`, i) {
			t.Fatalf("click %d: %+v", i, l)
		}
	}
	if n := loki.labels.Load(); n != 1 {
		t.Fatalf("label reads in a minute: %d, want 1", n)
	}
	now = now.Add(labelNamesTTL)
	askLink(t, pool, spanQuery("spanToLogs", "apps", "web-1"), logqlUser)
	if n := loki.labels.Load(); n != 2 {
		t.Fatalf("label reads after the minute: %d, want 2", n)
	}
	// clicks at once: still one read
	now = now.Add(labelNamesTTL)
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			w := poolLog(pool.LogSearchStatus, spanQuery("spanToLogs", "apps", "web-2"), logqlUser)
			if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"on":true`) {
				t.Errorf("%d %s", w.Code, w.Body)
			}
		}()
	}
	wg.Wait()
	if n := loki.labels.Load(); n != 3 {
		t.Fatalf("label reads of 20 clicks at once: %d, want 3 in all", n)
	}
	if loki.queries.Load() != 0 || len(f.store.rows) != 0 {
		t.Fatalf("a link read lines (%d) or wrote rows (%d)", loki.queries.Load(), len(f.store.rows))
	}
}

// The label names are kept for the readers of one scope: every reader of the whole cluster shares a read, a grant
// limited to namespaces shares one with the same namespaces only (in any order), and the two kinds never share. Names
// only: what a link is made of stays each person's.
func TestTheLabelNamesAreSharedOnlyByReadersOfOneScope(t *testing.T) {
	_, pool, loki := newLinkPool(t, `{"mode":"auto"}`, true)
	now := time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)
	pool.linkNames.now = func() time.Time { return now }
	appsThenWeb := auth.TokenPayload{UserID: "l3", Perms: auth.PermissionMatrix{"*": {"resource.pod.read"}}, Namespaces: map[string][]string{"self": {"apps", "web"}}}
	click := func(who auth.TokenPayload) {
		t.Helper()
		if a := askLink(t, pool, spanQuery("spanToLogs", "apps", "web-1"), who); !a.Link.Logs.On {
			t.Fatalf("%s: %+v", who.UserID, a.Link.Logs)
		}
	}
	for _, who := range []auth.TokenPayload{logqlUser, otherLogReader, logqlUser} {
		click(who)
	}
	if n := loki.labels.Load(); n != 1 {
		t.Fatalf("readers of the whole cluster: %d reads, want 1", n)
	}
	click(logsHeldToAppsWeb)
	click(appsThenWeb)
	click(logsHeldToAppsWeb)
	if n := loki.labels.Load(); n != 2 {
		t.Fatalf("one namespace set in two orders: %d reads in all, want 2", n)
	}
	click(logsWithSecret)
	click(logsWithSecret)
	if n := loki.labels.Load(); n != 3 {
		t.Fatalf("another namespace set: %d reads in all, want 3", n)
	}
	click(logqlUser)
	if n := loki.labels.Load(); n != 3 {
		t.Fatalf("the whole cluster again: %d reads in all, want 3", n)
	}
}

// The logs panels' links (link=lines) and every kind that is off read no store at all.
func TestALinkThatIsOffOrOfTheLinesReadsNoStore(t *testing.T) {
	_, pool, loki := newLinkPool(t, `{"mode":"auto","kinds":{"spanToLogs":false},"clusters":{"beta":"off"}}`, false)
	w := poolLog(pool.LogSearchStatus, "/api/v1/logsearch/status?link=lines", logqlUser)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"signalLinks":{"mode":"auto"`) || strings.Contains(w.Body.String(), `"available"`) {
		t.Fatalf("lines: %d %s", w.Code, w.Body)
	}
	if a := askLink(t, pool, spanQuery("spanToLogs", "apps", "web-1"), logqlUser); a.Link.Logs.On || !strings.Contains(a.Link.Logs.Reason, "kinds.spanToLogs") {
		t.Fatalf("turned off: %+v", a.Link.Logs)
	}
	beta := httptest.NewRecorder()
	pool.LogSearchStatus(beta, logSearchRequestAs(spanQuery("spanToLogs", "apps", "web-1"), "beta", "", logqlUser))
	if !strings.Contains(beta.Body.String(), "signal links are off for this cluster") {
		t.Fatalf("beta: %s", beta.Body)
	}
	if n := loki.labels.Load() + loki.queries.Load(); n != 0 {
		t.Fatalf("store reads: %d", n)
	}
}

// A grant limited to namespaces: without the pool's namespaceScope no log link, with it only of its own namespaces;
// a namespace or pod written to escape is no name, so no query and no drawer.
func TestAGrantLimitedToNamespacesLinksOnlyItsOwn(t *testing.T) {
	_, off, _ := newLinkPool(t, `{"mode":"auto"}`, false)
	if a := askLink(t, off, spanQuery("spanToLogs", "apps", "web-1"), logsHeldToAppsWeb); a.Link.Logs.On || !strings.Contains(a.Link.Logs.Reason, "namespaceScope") {
		t.Fatalf("scope off: %+v", a.Link.Logs)
	}
	_, pool, loki := newLinkPool(t, `{"mode":"auto"}`, true)
	if a := askLink(t, pool, spanQuery("spanToLogs", "apps", "web-1"), logsHeldToAppsWeb); !a.Link.Logs.On {
		t.Fatalf("its own: %+v", a.Link.Logs)
	}
	for _, ns := range []string{"secret-team", "kube-system"} {
		a := askLink(t, pool, spanQuery("spanToLogs", ns, "x-1"), logsHeldToAppsWeb)
		if a.Link.Logs.On || !strings.Contains(a.Link.Logs.Reason, "outside your grant") || a.Link.Logs.Query != "" {
			t.Fatalf("%s: %+v", ns, a.Link.Logs)
		}
		if p := askLink(t, pool, spanQuery("spanToPod", ns, "x-1"), logsHeldToAppsWeb).Link.Pod; p.On || !strings.Contains(p.Reason, "outside your grant") {
			t.Fatalf("%s pod: %+v", ns, p)
		}
	}
	for _, escape := range [][2]string{
		{`apps"} or {k8s_namespace_name=~".+`, "web-1"},
		{"apps", `web-1"} | {k8s_namespace_name="secret-team`},
		{"apps,secret-team", "web-1"},
	} {
		a := askLink(t, pool, spanQuery("spanToLogs", escape[0], escape[1]), logsHeldToAppsWeb)
		if a.Link.Logs.On && strings.Contains(a.Link.Logs.Query, "secret-team") {
			t.Fatalf("%v: %+v", escape, a.Link.Logs)
		}
		if a.Link.Logs.On && strings.Count(a.Link.Logs.Query, "{") != 1 {
			t.Fatalf("%v: a second selector: %s", escape, a.Link.Logs.Query)
		}
		if p := askLink(t, pool, spanQuery("spanToPod", escape[0], escape[1]), logsHeldToAppsWeb).Link.Pod; p.On {
			t.Fatalf("%v pod: %+v", escape, p)
		}
	}
	// the cluster's own answer about pod logs stands for a whole-cluster grant too
	if a := askLink(t, pool, spanQuery("spanToLogs", "secret-team", "s-1"), logqlUser); a.Link.Logs.On || !strings.Contains(a.Link.Logs.Reason, "does not let you read pod logs") {
		t.Fatalf("pods/log: %+v", a.Link.Logs)
	}
	if loki.queries.Load() != 0 {
		t.Fatalf("lines read: %d", loki.queries.Load())
	}
}

// A click opens one query, which runs through the pool's LogQL route as the person: the log search's caps and minute
// stand (the link took none of them), and a grant limited to namespaces reads its namespaces only.
func TestAClickRunsOneQueryUnderTheLogCaps(t *testing.T) {
	_, pool, loki := newLinkPool(t, `{"mode":"auto"}`, true)
	var l *struct {
		On, Approximate       bool
		Query, Reason, Filter string
		Start, End            time.Time
		Dropped               []string
	}
	for i := 0; i < 10; i++ {
		l = askLink(t, pool, spanQuery("spanToLogs", "apps", "web-1"), logsHeldToAppsWeb).Link.Logs
	}
	if !l.On || loki.queries.Load() != 0 {
		t.Fatalf("ten links: %+v, lines read %d", l, loki.queries.Load())
	}
	run := func() *httptest.ResponseRecorder {
		v := url.Values{"q": {l.Query}, "start": {l.Start.Format(time.RFC3339Nano)}, "end": {l.End.Format(time.RFC3339Nano)}, "limit": {"100"}}
		return poolLog(pool.LogQL, "/api/v1/logsearch/query?"+v.Encode(), logsHeldToAppsWeb)
	}
	if w := run(); w.Code != http.StatusOK || loki.queries.Load() != 1 {
		t.Fatalf("the click's query: %d %s, store queries %d", w.Code, w.Body, loki.queries.Load())
	}
	// the fixture's minute is 5 reads a person: four more go, the sixth is refused
	for i := 0; i < 4; i++ {
		run()
	}
	if w := run(); w.Code != http.StatusTooManyRequests {
		t.Fatalf("past the minute: %d %s", w.Code, w.Body)
	}
	if !(l.End.Sub(l.Start) == 150*time.Millisecond+4*time.Second) {
		t.Fatalf("window %s", l.End.Sub(l.Start))
	}
}

// ⑦ and ①: with the pool reading the cluster's traces the pod's link is a TraceQL search of its service in its
// namespace, and a log line's trace opens in Kubeast's view; without, both say why.
func TestThePodsTracesAndTheLinesTraceView(t *testing.T) {
	f, pool, _ := newLinkPool(t, `{"mode":"auto"}`, false)
	pod := "/api/v1/logsearch/status?link=podToTraces&namespace=apps&pod=web-1&service=web"
	if tr := askLink(t, pool, pod, logqlUser).Link.Traces; tr.On || !strings.Contains(tr.Reason, "features.traceStore") {
		t.Fatalf("no trace reads: %+v", tr)
	}
	withTraces(t, f.h)
	tr := askLink(t, pool, pod, logqlUser).Link.Traces
	if !tr.On || tr.Query != `{resource.service.name = "web" && resource.k8s.namespace.name = "apps"}` || tr.RangeSeconds != 3600 {
		t.Fatalf("%+v", tr)
	}
	if tr := askLink(t, pool, pod, logsHeldToAppsWeb).Link.Traces; tr.On || !strings.Contains(tr.Reason, "namespaceScope") {
		t.Fatalf("a grant limited to namespaces with namespaceScope off: %+v", tr)
	}
	_, scoped, _ := newLinkPool(t, `{"mode":"auto"}`, true)
	withTraces(t, scoped.h)
	if tr := askLink(t, scoped, pod, logsHeldToAppsWeb).Link.Traces; !tr.On {
		t.Fatalf("its own namespace: %+v", tr)
	}
	if tr := askLink(t, scoped, strings.Replace(pod, "namespace=apps", "namespace=secret-team", 1), logsHeldToAppsWeb).Link.Traces; tr.On || !strings.Contains(tr.Reason, "outside your grant") {
		t.Fatalf("another namespace: %+v", tr)
	}
	w := poolLog(pool.LogSearchStatus, "/api/v1/logsearch/status?link=lines", logqlUser)
	if !strings.Contains(w.Body.String(), `"podToTraces":{"on":true}`) {
		t.Fatalf("lines: %s", w.Body)
	}
}

// ④ on the pool: no Prometheus for the cluster leaves the cAdvisor and span metric queries out with why, and the
// TraceQL metrics need the pool's trace reads.
func TestASpansMetricsOnThePool(t *testing.T) {
	f, pool, _ := newLinkPool(t, `{"mode":"auto"}`, false)
	m := askLink(t, pool, spanQuery("spanToMetrics", "apps", "web-1"), logqlUser).Link.Metrics
	if m.On || len(m.Off) != 2 || !strings.Contains(m.Reason, "features.prometheus") || !strings.Contains(m.Reason, "features.traceStore") {
		t.Fatalf("%+v", m)
	}
	withTraces(t, f.h)
	m = askLink(t, pool, spanQuery("spanToMetrics", "apps", "web-1", "attr", "http.route=/x"), logqlUser).Link.Metrics
	if !m.On || len(m.Queries) != 3 || m.Queries[0].Store != "tempo" || m.Queries[0].Query != `{resource.service.name = "web" && span.http.route = "/x"} | rate()` {
		t.Fatalf("%+v", m)
	}
}

// Input that makes no span or pod is a 400, before anything is read.
func TestALinkOfInputThatMakesNoSpanIsRefused(t *testing.T) {
	_, pool, loki := newLinkPool(t, `{"mode":"auto"}`, false)
	many := []string{}
	for i := 0; i < maxLinkAttributes+1; i++ {
		many = append(many, "attr", fmt.Sprintf("a%d=v", i))
	}
	for target, words := range map[string]string{
		"/api/v1/logsearch/status?link=nope":                                                            "link must be lines",
		"/api/v1/logsearch/status?link=spanToLogs&namespace=apps":                                       "start must be RFC 3339",
		spanQuery("spanToLogs", "apps", "web-1", "attr", "no-value"):                                    "attr must be",
		spanQuery("spanToLogs", "apps", "web-1", "attr", `a"}=x`):                                       "attr must be",
		spanQuery("spanToLogs", "apps", "web-1", "end", "2026-12-04T09:00:00Z"):                         "exclusive",
		strings.Replace(spanQuery("spanToLogs", "apps", "web-1"), "durationMs=150", "durationMs=-1", 1): "durationMs must be",
		spanQuery("spanToLogs", "apps", "web-1", many...):                                               "at most 32 attr",
		"/api/v1/logsearch/status?link=podToTraces&service=" + strings.Repeat("s", 600):                 "longer than",
	} {
		w := poolLog(pool.LogSearchStatus, target, logqlUser)
		if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), words) {
			t.Errorf("%s: %d %s, want %q", target, w.Code, w.Body, words)
		}
	}
	if loki.labels.Load()+loki.queries.Load() != 0 {
		t.Fatal("a refused link read the store")
	}
}

// With the pool off the gateway's /api/v1/obs/ reaches k8s-service's own route, which has no signal links: a link asked
// there is off, without a store read, in the pool's shape.
func TestTheConsolesStatusAnswersALinkOff(t *testing.T) {
	f, _, loki := newLinkPool(t, `{"mode":"auto"}`, false)
	// with the module off the parameter is not read: the route answers its status, as before the module
	off, _, _ := newLinkPool(t, `{"mode":"auto"}`, false)
	if w := poolLog(off.h.LogSearchStatus, "/api/v1/logsearch/status?link=lines", logqlUser); w.Code != http.StatusOK || strings.Contains(w.Body.String(), "signalLinks") || !strings.Contains(w.Body.String(), `"available"`) {
		t.Fatalf("module off, link=lines: %d %s", w.Code, w.Body)
	}
	f.h.SetModulesOn("dashboards")
	for target, want := range map[string]string{
		"/api/v1/logsearch/status?link=lines":                                  `{"signalLinks":{"mode":"off"}}`,
		spanQuery("spanToLogs", "apps", "web-1"):                               `"reason":"signal links are off for this cluster (modules.dashboards.signalLinks.mode)"`,
		"/api/v1/logsearch/status?link=podToTraces&namespace=apps&service=web": `"kind":"podToTraces"`,
	} {
		w := poolLog(f.h.LogSearchStatus, target, logqlUser)
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), want) {
			t.Fatalf("%s: %d %s", target, w.Code, w.Body)
		}
	}
	if loki.labels.Load()+loki.queries.Load() != 0 {
		t.Fatal("a link read the store")
	}
}

// linkNames: a failure is kept by no one, so the next click reads again; at its room it reads without keeping.
func TestTheKeptNamesKeepNoFailure(t *testing.T) {
	l := newLinkNames()
	fail := true
	read := func(context.Context) ([]string, error) {
		if fail {
			return nil, fmt.Errorf("down")
		}
		return []string{"a"}, nil
	}
	if _, err := l.get(context.Background(), "k", time.Minute, read); err == nil {
		t.Fatal("want the failure")
	}
	fail = false
	if names, err := l.get(context.Background(), "k", time.Minute, read); err != nil || len(names) != 1 {
		t.Fatal(names, err)
	}
	if _, _ = l.get(context.Background(), "k", time.Minute, read); l.readCount() != 2 {
		t.Fatalf("reads %d, want 2", l.readCount())
	}
}
