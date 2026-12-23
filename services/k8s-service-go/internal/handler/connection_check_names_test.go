package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/connectioncheck"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// namesLoki is a Loki that answers label names from streams, as Loki matches label matchers (selected), and records the
// selector of every read.
type namesLoki struct {
	mu      sync.Mutex
	streams []heldStream
	reads   []string
}

func (l *namesLoki) selectors() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.reads...)
}

func (l *namesLoki) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("query")
	l.mu.Lock()
	l.reads = append(l.reads, r.URL.Path+" "+q)
	l.mu.Unlock()
	picked := l.streams
	if q != "" {
		var err error
		if picked, err = selected(l.streams, q); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
	}
	names := map[string]bool{}
	for _, s := range picked {
		for k := range s.labels {
			names[k] = true
		}
	}
	out := []string{}
	for k := range names {
		out = append(out, k)
	}
	sort.Strings(out)
	_ = json.NewEncoder(w).Encode(map[string]interface{}{"status": "success", "data": out})
}

// namesTempo is a Tempo that answers the resource tag names of the spans a `{resource.a="v" && ...}` filter matches.
//
// listOnly, when set, is all the tag list ever says (Tempo 3.1.1 listing `["service.name"]` for spans that carry more);
// /api/search answers from the spans whatever the list says: a span any `||` condition of the filter matches, with the
// attributes `select(...)` names. searches counts the searches, tagReads the tag lists.
type namesTempo struct {
	mu       sync.Mutex
	spans    []map[string]string
	listOnly []string
	reads    []string
	searches int
	tagReads int
	// searchStatus, when set, is the status every search answers with; searchCap, when set, is the most traces a search gives
	searchStatus int
	searchCap    int
}

var resourceCond = regexp.MustCompile(`resource\.([A-Za-z0-9_.\-]+)\s*=\s*("(?:[^"\\]|\\.)*")`)

var selectList = regexp.MustCompile(`select\(([^)]*)\)`)

func (t *namesTempo) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	t.mu.Lock()
	t.reads = append(t.reads, q)
	if strings.HasSuffix(r.URL.Path, "/search/tags") {
		t.tagReads++
	}
	if r.URL.Path == "/api/search" {
		t.searches++
	}
	t.mu.Unlock()
	if r.URL.Path == "/api/search" {
		t.serveSearch(w, q)
		return
	}
	if !strings.HasSuffix(r.URL.Path, "/search/tags") {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	names := map[string]bool{}
	for _, span := range t.spans {
		ok := true
		for _, m := range resourceCond.FindAllStringSubmatch(q, -1) {
			v, _ := strconv.Unquote(m[2])
			ok = ok && span[m[1]] == v
		}
		if ok {
			for k := range span {
				names[k] = true
			}
		}
	}
	tags := []string{}
	for k := range names {
		tags = append(tags, k)
	}
	if t.listOnly != nil {
		tags = t.listOnly
	}
	sort.Strings(tags)
	_ = json.NewEncoder(w).Encode(map[string]interface{}{"scopes": []map[string]interface{}{{"name": "resource", "tags": tags}}})
}

func (t *namesTempo) serveSearch(w http.ResponseWriter, q string) {
	if t.searchStatus != 0 {
		w.WriteHeader(t.searchStatus)
		return
	}
	filter, _, _ := strings.Cut(q, "| select")
	var selected []string
	if m := selectList.FindStringSubmatch(q); m != nil {
		for _, s := range strings.Split(m[1], ",") {
			selected = append(selected, strings.TrimPrefix(strings.TrimSpace(s), "resource."))
		}
	}
	var out []map[string]interface{}
	for i, span := range t.spans {
		match := false
		for _, m := range resourceCond.FindAllStringSubmatch(filter, -1) {
			v, _ := strconv.Unquote(m[2])
			match = match || span[m[1]] == v
		}
		if !match {
			continue
		}
		if t.searchCap > 0 && len(out) >= t.searchCap {
			break
		}
		var attrs []map[string]interface{}
		for _, k := range selected {
			if v, ok := span[k]; ok {
				attrs = append(attrs, map[string]interface{}{"key": k, "value": map[string]string{"stringValue": v}})
			}
		}
		out = append(out, map[string]interface{}{"traceID": strconv.Itoa(i + 1), "spanSets": []map[string]interface{}{{"matched": 1, "spans": []map[string]interface{}{{
			"spanID": strconv.Itoa(i + 1), "startTimeUnixNano": "1", "durationNanos": "1", "attributes": attrs,
		}}}}})
	}
	_ = json.NewEncoder(w).Encode(map[string]interface{}{"traces": out})
}

// namesCheck is the connection check of cluster "c" (value kubeast in the install's log and trace stores) with the
// install's OTLP names, a Loki and a Tempo answering from what they hold.
func namesCheck(t *testing.T, loki *namesLoki, tempo *namesTempo) *Handler {
	t.Helper()
	h, _ := connectionCheckHandler(t, &fakeAPI{})
	if loki != nil {
		srv := httptest.NewServer(loki)
		t.Cleanup(srv.Close)
		s, err := logsearch.New(logsearch.Config{
			Enabled: true, Backend: "loki", URL: srv.URL,
			Labels:       logsearch.Labels{Cluster: "k8s_cluster_name", Namespace: "k8s_namespace_name", Pod: "k8s_pod_name", Container: "k8s_container_name"},
			Clusters:     map[string]string{"c": "kubeast"},
			DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxLines: 100, Timeout: 2 * time.Second, PerUserPerMinute: 1000,
		})
		if err != nil {
			t.Fatal(err)
		}
		h.SetLogSearch(s)
	}
	if tempo != nil {
		srv := httptest.NewServer(tempo)
		t.Cleanup(srv.Close)
		s, err := traces.New(traces.Config{
			Enabled: true, URL: srv.URL, ClusterAttribute: "k8s.cluster.name", NamespaceAttribute: "k8s.namespace.name",
			Clusters:     map[string]string{"c": "kubeast"},
			DefaultRange: time.Hour, MaxRange: 72 * time.Hour, MaxTraces: 20, Timeout: 2 * time.Second, PerUserPerMinute: 1000,
		})
		if err != nil {
			t.Fatal(err)
		}
		h.SetTraceStore(s)
	}
	return h
}

func pressCheck(t *testing.T, h *Handler) connectioncheck.Response {
	t.Helper()
	forgetConnectionChecks()
	return decodeCheck(t, askConnectionCheck(h, auth.PermClustersUpdate))
}

// D1: a cluster whose streams carry the cluster label of the install and the namespace, pod and container names of
// Alloy and Promtail. The label list is read with the cluster's matcher and the install's namespace label, which no
// stream has, so it comes back empty and the row said "no streams" (unchecked) where the Alloy names fit.
func TestConnectionCheck_LogLabelsFindsPromtailNamesUnderAnOTLPInstall(t *testing.T) {
	loki := &namesLoki{streams: []heldStream{
		{"app", map[string]string{"k8s_cluster_name": "kubeast", "namespace": "apps", "pod": "web-1", "container": "app", "job": "web"}},
		{"other", map[string]string{"k8s_cluster_name": "kubeast-b", "k8s_namespace_name": "apps", "k8s_pod_name": "web-9", "k8s_container_name": "app"}},
	}}
	row := checkRow(pressCheck(t, namesCheck(t, loki, nil)), "log_labels")
	if row.State != connectioncheck.Warn || !strings.Contains(row.Detail, "Alloy or Promtail") {
		t.Fatalf("log_labels: %+v", row)
	}
	if row.Fix == nil || !strings.Contains(row.Fix.Text, "namespace: namespace") || !strings.Contains(row.Fix.Text, "container: container") {
		t.Fatalf("the values fix: %+v", row.Fix)
	}
}

// D2: spans that carry the cluster in an attribute named cluster. The tag list is read with the install's cluster
// attribute, which no span has, so it comes back empty and the row said "no attributes" (unchecked) where the cluster
// attribute is not on the spans.
func TestConnectionCheck_TraceClusterAttributeFound(t *testing.T) {
	tempo := &namesTempo{spans: []map[string]string{
		{"cluster": "kubeast", "k8s.namespace.name": "apps", "service.name": "web"},
		{"cluster": "kubeast-b", "k8s.namespace.name": "apps", "service.name": "api"},
	}}
	row := checkRow(pressCheck(t, namesCheck(t, nil, tempo)), "trace_attributes")
	if row.State != connectioncheck.Warn || !strings.Contains(row.Detail, "k8s.cluster.name") {
		t.Fatalf("trace_attributes: %+v", row)
	}
	if row.Fix == nil {
		t.Fatalf("no fix: %+v", row)
	}
}

// A tag list that names the cluster attribute in use stands: a sample of spans that carries another name does not turn
// into a suggestion to rename it.
func TestConnectionCheck_TraceListedClusterAttributeIsNotRenamedByTheSample(t *testing.T) {
	spans := make([]map[string]string, 0, 22)
	for i := 0; i < 21; i++ {
		spans = append(spans, map[string]string{"cluster": "kubeast", "k8s.namespace.name": "x"})
	}
	spans = append(spans, map[string]string{"k8s.cluster.name": "kubeast"})
	tempo := &namesTempo{spans: spans, listOnly: []string{"k8s.cluster.name", "service.name"}, searchCap: 20}
	row := checkRow(pressCheck(t, namesCheck(t, nil, tempo)), "trace_attributes")
	if strings.Contains(string(row.Suggest), `"cluster":"cluster"`) || strings.Contains(row.Detail, "under the attribute cluster") {
		t.Fatalf("the listed name was renamed: %+v", row)
	}
	if row.State != connectioncheck.Warn || row.Suggest != nil || !strings.Contains(row.Detail, "not on the spans: k8s.namespace.name") {
		t.Fatalf("want the Warn for the namespace attribute and no suggestion: %+v", row)
	}
	if tempo.tagReads != 1 || tempo.searches != 1 {
		t.Errorf("tag reads %d, searches %d", tempo.tagReads, tempo.searches)
	}
}

// VictoriaTraces is sent no span search, so its row never says a search failed, and no search request goes out.
func TestConnectionCheck_VictoriaTracesDetailHasNoSearchFailure(t *testing.T) {
	var searches atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/api/search") {
			searches.Add(1)
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"scopes": []map[string]interface{}{{"name": "resource", "tags": []string{"service.name"}}}})
	}))
	t.Cleanup(srv.Close)
	s, err := traces.New(traces.Config{
		Enabled: true, Backend: traces.BackendVictoriaTraces, URL: srv.URL, ClusterAttribute: "k8s.cluster.name", NamespaceAttribute: "k8s.namespace.name",
		Clusters:     map[string]string{"c": "kubeast"},
		DefaultRange: time.Hour, MaxRange: 72 * time.Hour, MaxTraces: 20, Timeout: 2 * time.Second, PerUserPerMinute: 1000,
	})
	if err != nil {
		t.Fatal(err)
	}
	h, _ := connectionCheckHandler(t, &fakeAPI{})
	h.SetTraceStore(s)
	row := checkRow(pressCheck(t, h), "trace_attributes")
	if strings.Contains(row.Detail, "span search failed") {
		t.Errorf("a search that was never sent is said to have failed: %+v", row)
	}
	if n := searches.Load(); n != 0 {
		t.Errorf("%d span searches were sent", n)
	}
}

// A search that fails (400, 5xx, a gateway timeout) leaves the row the tag list gave: never Ok, one read each.
func TestConnectionCheck_TraceFailedSearchKeepsTheListRow(t *testing.T) {
	for _, status := range []int{http.StatusBadRequest, http.StatusInternalServerError, http.StatusGatewayTimeout} {
		tempo := &namesTempo{
			spans:    []map[string]string{{"k8s.cluster.name": "kubeast", "k8s.namespace.name": "apps"}},
			listOnly: []string{"service.name"}, searchStatus: status,
		}
		row := checkRow(pressCheck(t, namesCheck(t, nil, tempo)), "trace_attributes")
		if row.State != connectioncheck.Warn {
			t.Errorf("status %d: want the list's Warn, got %+v", status, row)
		}
		if !strings.Contains(row.Detail, "span search failed") {
			t.Errorf("status %d: the failed search is not in the detail: %+v", status, row)
		}
		if tempo.tagReads != 1 || tempo.searches != 1 {
			t.Errorf("status %d: tag reads %d, searches %d", status, tempo.tagReads, tempo.searches)
		}
	}
}
