package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/connectioncheck"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// suggestBody is that the row's suggest is a PATCH's label_names the server takes as it is.
func suggestBody(t *testing.T, row connectioncheck.Row) string {
	t.Helper()
	if len(row.Suggest) == 0 {
		t.Fatalf("no suggest: %+v", row)
	}
	norm, err := cluster.NormalizeLabelNamesPatch(row.Suggest)
	if err != nil {
		t.Fatalf("the suggest %s is refused by the PATCH's own check: %v", row.Suggest, err)
	}
	return string(norm)
}

var otlpStream = heldStream{"app", map[string]string{"k8s_cluster_name": "kubeast", "k8s_namespace_name": "apps", "k8s_pod_name": "web-1", "k8s_container_name": "app"}}

func TestConnectionCheck_SuggestIsThePatchBody(t *testing.T) {
	loki := &namesLoki{streams: []heldStream{
		{"app", map[string]string{"k8s_cluster_name": "kubeast", "namespace": "apps", "pod": "web-1", "container": "app", "job": "web"}},
	}}
	row := checkRow(pressCheck(t, namesCheck(t, loki, nil)), "log_labels")
	const want = `{"logs":{"kind":"loki","namespace":"namespace","pod":"pod","container":"container"}}`
	if string(row.Suggest) != want || suggestBody(t, row) != want {
		t.Fatalf("suggest %s", row.Suggest)
	}
	// a check asks the store the label list and the health, and at most five reads more for the names
	if n := len(loki.selectors()); n > 7 {
		t.Errorf("the store was asked %d times: %v", n, loki.selectors())
	}
	for _, read := range loki.selectors() {
		if !strings.HasPrefix(read, "/loki/api/v1/labels ") {
			t.Errorf("a read that is not a label list: %s", read)
		}
	}
	// an Ok row has none, and a store that is right gives none
	ok := &namesLoki{streams: []heldStream{otlpStream}}
	if r := checkRow(pressCheck(t, namesCheck(t, ok, nil)), "log_labels"); r.State != connectioncheck.Ok || len(r.Suggest) != 0 {
		t.Errorf("a cluster that reads as the install: %+v", r)
	}
}

// A suggestion replaces the cluster's whole logs group, so what the group holds besides the names the bundle gives (the
// service label) is carried over.
func TestConnectionCheck_SuggestKeepsTheClustersServiceLabel(t *testing.T) {
	loki := &namesLoki{streams: []heldStream{
		{"app", map[string]string{"k8s_cluster_name": "kubeast", "namespace": "apps", "pod": "web-1", "container": "app", "app": "web"}},
	}}
	h := namesCheck(t, loki, nil)
	h.logSearch.Names = func(context.Context, string) *cluster.LogNames {
		return &cluster.LogNames{Kind: "loki", Service: "app"}
	}
	row := checkRow(pressCheck(t, h), "log_labels")
	const want = `{"logs":{"kind":"loki","namespace":"namespace","pod":"pod","container":"container","service":"app"}}`
	if string(row.Suggest) != want || suggestBody(t, row) != want {
		t.Fatalf("suggest %s", row.Suggest)
	}
}

// Names saved for a cluster that are not used (they would make two labels one) still hold a service label: a suggestion
// built on the bundle must not drop it.
func TestConnectionCheck_SuggestKeepsTheServiceLabelOfNamesThatAreNotUsed(t *testing.T) {
	loki := &namesLoki{streams: []heldStream{
		{"app", map[string]string{"k8s_cluster_name": "kubeast", "namespace": "apps", "pod": "web-1", "container": "app", "app": "web"}},
	}}
	h := namesCheck(t, loki, nil)
	h.logSearch.Names = func(context.Context, string) *cluster.LogNames {
		return &cluster.LogNames{Kind: "loki", Pod: "k8s_namespace_name", Service: "app"}
	}
	row := checkRow(pressCheck(t, h), "log_labels")
	if !strings.Contains(row.Detail, "saved label names are not used") {
		t.Fatalf("not said: %+v", row)
	}
	if want := `"service":"app"`; !strings.Contains(string(row.Suggest), want) || !strings.Contains(suggestBody(t, row), want) {
		t.Fatalf("the suggest drops the saved service label: %s", row.Suggest)
	}
}

// Names that would make two labels one with the install's are not used, and the row says so (an Ok row becomes a
// warning: what is saved does nothing).
func TestConnectionCheck_SavedNamesThatAreNotUsedAreSaidOnTheRow(t *testing.T) {
	loki := &namesLoki{streams: []heldStream{otlpStream}}
	h := namesCheck(t, loki, nil)
	h.logSearch.Names = func(context.Context, string) *cluster.LogNames {
		return &cluster.LogNames{Kind: "loki", Pod: "k8s_namespace_name"}
	}
	row := checkRow(pressCheck(t, h), "log_labels")
	if row.State != connectioncheck.Warn || !strings.Contains(row.Detail, "saved label names are not used") {
		t.Fatalf("logs: %+v", row)
	}
	tempo := &namesTempo{spans: []map[string]string{{"k8s.cluster.name": "kubeast", "k8s.namespace.name": "apps"}}}
	th := namesCheck(t, nil, tempo)
	th.traceStore.Names = func(context.Context, string) *cluster.TraceNames {
		return &cluster.TraceNames{Cluster: "k8s.namespace.name"}
	}
	if r := checkRow(pressCheck(t, th), "trace_attributes"); r.State != connectioncheck.Warn || !strings.Contains(r.Detail, "saved label names are not used") {
		t.Fatalf("traces: %+v", r)
	}
	// names that are used say nothing of the kind
	h.logSearch.Names = func(context.Context, string) *cluster.LogNames {
		return &cluster.LogNames{Kind: "loki", Pod: "k8s_pod_name"}
	}
	if r := checkRow(pressCheck(t, h), "log_labels"); r.State != connectioncheck.Ok || strings.Contains(r.Detail, "not used") {
		t.Fatalf("used names: %+v", r)
	}
}

// The cluster has names of its own that read nothing, and the streams carry the install's: the way out is to give the
// install's back, and nothing is to be put in chart values.
func TestConnectionCheck_SuggestClearsWhenTheBundleIsTheInstalls(t *testing.T) {
	loki := &namesLoki{streams: []heldStream{otlpStream}}
	h := namesCheck(t, loki, nil)
	h.logSearch.Names = func(context.Context, string) *cluster.LogNames {
		return &cluster.LogNames{Kind: "loki", Namespace: "nsx"}
	}
	row := checkRow(pressCheck(t, h), "log_labels")
	if row.State != connectioncheck.Warn || string(row.Suggest) != `{"logs":null}` || row.Fix != nil {
		t.Fatalf("%+v", row)
	}
	if !strings.Contains(row.Detail, "OTLP names fit") {
		t.Errorf("detail: %s", row.Detail)
	}
}

// The tag list of a trace store is read under the cluster's attribute: a cluster whose spans carry it under another name
// is shown it, with the cluster's value in the snippet as the store holds it (a store of the cluster's own gives its own
// value, which traces' AttributesOf test holds; the install's store is what a loopback stand-in can be).
func TestConnectionCheck_TraceSnippetValueIsTheStoresValue(t *testing.T) {
	tempo := &namesTempo{spans: []map[string]string{{"cluster": "kubeast", "namespace": "apps"}}}
	h := namesCheck(t, nil, tempo)
	row := checkRow(pressCheck(t, h), "trace_attributes")
	if row.State != connectioncheck.Warn || row.Fix == nil || !strings.Contains(row.Fix.Text, "value: kubeast") {
		t.Fatalf("%+v", row)
	}
	// both names are found under the usual ones: the cluster's own, and the namespace's one
	if got := suggestBody(t, row); got != `{"traces":{"cluster":"cluster","namespace":"namespace"}}` {
		t.Errorf("suggest %s", got)
	}
}

func TestConnectionCheck_TraceSuggestClearsToTheInstalls(t *testing.T) {
	tempo := &namesTempo{spans: []map[string]string{{"k8s.cluster.name": "kubeast", "k8s.namespace.name": "apps"}}}
	h := namesCheck(t, nil, tempo)
	h.traceStore.Names = func(context.Context, string) *cluster.TraceNames { return &cluster.TraceNames{Cluster: "cluster"} }
	row := checkRow(pressCheck(t, h), "trace_attributes")
	if row.State != connectioncheck.Warn || string(row.Suggest) != `{"traces":null}` {
		t.Fatalf("%+v", row)
	}
	// at most the tag list and one search
	if len(tempo.reads) > 2 {
		t.Errorf("the store was asked %d times: %q", len(tempo.reads), tempo.reads)
	}
}

// Tempo 3.1.1 listed only service.name for spans that carry the install's names: the list says the names are missing, the
// one search of the spans says they are there, so a cluster that saved a namespace name of its own is told to clear it
// ({"traces":null}), not that the spans lack the attributes.
func TestConnectionCheck_TraceTagListWithoutK8sNamesIsConfirmedBySearch(t *testing.T) {
	tempo := &namesTempo{
		spans:    []map[string]string{{"k8s.cluster.name": "kubeast", "k8s.namespace.name": "apps", "service.name": "web"}},
		listOnly: []string{"service.name"},
	}
	h := namesCheck(t, nil, tempo)
	h.traceStore.Names = func(context.Context, string) *cluster.TraceNames { return &cluster.TraceNames{Namespace: "namespace"} }
	row := checkRow(pressCheck(t, h), "trace_attributes")
	if row.State != connectioncheck.Warn || string(row.Suggest) != `{"traces":null}` {
		t.Fatalf("%+v", row)
	}
	if tempo.tagReads != 1 || tempo.searches != 1 {
		t.Errorf("tag reads %d, searches %d: %q", tempo.tagReads, tempo.searches, tempo.reads)
	}
	// without names saved of its own the same store reads as the install's names: Ok
	tempo2 := &namesTempo{spans: tempo.spans, listOnly: []string{"service.name"}}
	if r := checkRow(pressCheck(t, namesCheck(t, nil, tempo2)), "trace_attributes"); r.State != connectioncheck.Ok {
		t.Fatalf("%+v", r)
	}
	if tempo2.tagReads != 1 || tempo2.searches != 1 {
		t.Errorf("tag reads %d, searches %d", tempo2.tagReads, tempo2.searches)
	}
}

// Jaeger's tag list is a fixed one (service.name and the intrinsics): the row is not compared, not a warning that the
// spans lack the attributes, and the store is asked nothing more.
func TestConnectionCheck_JaegerTraceAttributesAreNotCompared(t *testing.T) {
	var asked atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		w.WriteHeader(http.StatusNotFound)
	}))
	t.Cleanup(srv.Close)
	h, _ := connectionCheckHandler(t, &fakeAPI{})
	s, err := traces.New(traces.Config{
		Enabled: true, Backend: traces.BackendJaeger, URL: srv.URL, ClusterAttribute: "k8s.cluster.name", NamespaceAttribute: "k8s.namespace.name",
		Clusters:     map[string]string{"c": "kubeast"},
		DefaultRange: time.Hour, MaxRange: 72 * time.Hour, MaxTraces: 20, Timeout: 2 * time.Second, PerUserPerMinute: 1000,
	})
	if err != nil {
		t.Fatal(err)
	}
	h.SetTraceStore(s)
	resp := pressCheck(t, h)
	row := checkRow(resp, "trace_attributes")
	if row.State != connectioncheck.Unchecked || row.Fix != nil || row.Suggest != nil || row.Verify == "" {
		t.Fatalf("%+v", row)
	}
	// no request was sent, so the store row is not Ok either
	if store := checkRow(resp, "trace_store"); store.State != connectioncheck.Unchecked || store.Verify == "" {
		t.Fatalf("trace_store: %+v", store)
	}
	if n := asked.Load(); n != 0 {
		t.Errorf("the store was asked %d times", n)
	}
}

// A list that holds both names is the whole answer: one read, no search.
func TestConnectionCheck_TraceCompleteTagListIsOneRead(t *testing.T) {
	tempo := &namesTempo{spans: []map[string]string{{"k8s.cluster.name": "kubeast", "k8s.namespace.name": "apps"}}}
	if r := checkRow(pressCheck(t, namesCheck(t, nil, tempo)), "trace_attributes"); r.State != connectioncheck.Ok {
		t.Fatalf("%+v", r)
	}
	if tempo.tagReads != 1 || tempo.searches != 0 {
		t.Errorf("tag reads %d, searches %d", tempo.tagReads, tempo.searches)
	}
}

// The links the console makes from a signal read the names of the cluster they are made for.
func TestAutoLinkRules_ClusterNames(t *testing.T) {
	h := namesCheck(t, &namesLoki{}, &namesTempo{})
	before := h.autoLinkRules(context.Background(), "c")
	h.logSearch.Names = func(_ context.Context, id string) *cluster.LogNames {
		if id == "c" {
			return &cluster.LogNames{Kind: "loki", Namespace: "namespace", Pod: "pod", Container: "container"}
		}
		return nil
	}
	h.traceStore.Names = func(_ context.Context, id string) *cluster.TraceNames {
		if id == "c" {
			return &cluster.TraceNames{Namespace: "namespace"}
		}
		return nil
	}
	got := h.autoLinkRules(context.Background(), "c")
	if got.NamespaceLabel != "namespace" || got.PodLabel != "pod" || got.ContainerLabel != "container" || got.NamespaceAttribute != "namespace" {
		t.Errorf("c: %+v", got)
	}
	other := h.autoLinkRules(context.Background(), "d")
	if !reflect.DeepEqual(other, before) {
		t.Errorf("a cluster with no names: %+v, want %+v", other, before)
	}
}

// versionedRegistry is a registry whose cluster c has the names and config_version it is told, as a PATCH of the names
// changes them.
type versionedRegistry struct {
	canIRegistry
	mu      sync.Mutex
	version int64
	names   string
}

func (r *versionedRegistry) Get(ctx context.Context, id cluster.ID) (*cluster.Info, error) {
	info, _ := r.canIRegistry.Get(ctx, id)
	r.mu.Lock()
	defer r.mu.Unlock()
	info.ConfigVersion, info.LabelNames = r.version, r.names
	return info, nil
}

func (r *versionedRegistry) set(names string) {
	r.mu.Lock()
	r.version++
	r.names = names
	r.mu.Unlock()
}

// What a PATCH of the names does to the next press: the bundle is rebuilt from the registry, the kept answer of the
// check is of the version before, and the log search reads the cluster's names through it.
func TestConnectionCheck_CacheKeyHasTheConfigVersion(t *testing.T) {
	loki := &namesLoki{streams: []heldStream{otlpStream}}
	lokiSrv := httptest.NewServer(loki)
	t.Cleanup(lokiSrv.Close)
	api := httptest.NewServer(&fakeAPI{})
	t.Cleanup(api.Close)
	blob := strings.Replace(middlewareKubeconfig, "https://127.0.0.1:6443", api.URL, 1)
	reg := &versionedRegistry{canIRegistry: canIRegistry{blob: blob}, version: 1, names: `{"logs":{"kind":"loki","namespace":"nsx"}}`}
	svc, err := k8s.NewService(context.Background(), reg, false, nil, k8s.ServiceOptions{})
	if err != nil {
		t.Fatal(err)
	}
	forgetConnectionChecks()
	t.Cleanup(forgetConnectionChecks)
	h := &Handler{svc: svc}
	s, err := logsearch.New(logsearch.Config{
		Enabled: true, Backend: "loki", URL: lokiSrv.URL,
		Labels:       logsearch.Labels{Cluster: "k8s_cluster_name", Namespace: "k8s_namespace_name", Pod: "k8s_pod_name", Container: "k8s_container_name"},
		Clusters:     map[string]string{"c": "kubeast"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxLines: 100, Timeout: 2 * time.Second, PerUserPerMinute: 1000,
	})
	if err != nil {
		t.Fatal(err)
	}
	s.Names = svc.LogNames
	h.SetLogSearch(s)

	ask := func() connectioncheck.Response {
		rec := askConnectionCheck(h, auth.PermClustersUpdate)
		return decodeCheck(t, rec)
	}
	first := ask()
	if r := checkRow(first, "log_labels"); r.State != connectioncheck.Warn || string(r.Suggest) != `{"logs":null}` {
		t.Fatalf("with names that read nothing: %+v", r)
	}
	// the names are given back: a new config_version, and k8s-service drops the bundle at once or by its next read
	reg.set("")
	svc.Invalidate("c")
	second := ask()
	if second.Cached {
		t.Fatal("the press after a change of the names was answered from before it")
	}
	if r := checkRow(second, "log_labels"); r.State != connectioncheck.Ok || len(r.Suggest) != 0 {
		t.Errorf("after the names are given back: %+v", r)
	}
	if third := ask(); !third.Cached {
		t.Error("a press with nothing changed was not answered from the check before")
	}
}
