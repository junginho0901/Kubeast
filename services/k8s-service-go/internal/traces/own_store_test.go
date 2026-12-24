package traces

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

type seenRequest struct {
	method, path string
	query        map[string][]string
	header       http.Header
}

// recordingStore answers with body(path) and keeps what it was sent.
func recordingStore(t *testing.T, body func(path string) string) (*httptest.Server, *[]seenRequest) {
	t.Helper()
	// a registered URL is read under storeurl's address rule: the test servers are on the loopback
	t.Setenv(storeurl.AllowedHostsEnv, "127.0.0.1")
	var seen []seenRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, seenRequest{r.Method, r.URL.Path, r.URL.Query(), r.Header.Clone()})
		_, _ = w.Write([]byte(body(r.URL.Path)))
	}))
	t.Cleanup(srv.Close)
	return srv, &seen
}

func installConfig(url string) Config {
	return Config{
		Enabled: true, URL: url, Tenant: "team-a", AuthHeader: "Bearer install",
		ClusterAttribute: "k8s.cluster.name", NamespaceAttribute: "k8s.namespace.name",
		Clusters:     map[string]string{"self": "kubeast"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxTraces: 50, Timeout: time.Second, PerUserPerMinute: 20,
	}
}

const emptySearch = `{"traces":[]}`

func ownStoreWith(t *testing.T, cfg Config, own map[string]*Place) *Store {
	t.Helper()
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	s.OwnStore = func(_ context.Context, id string) *Place { return own[id] }
	s.OwnStoreClusters = func(context.Context) []string {
		var ids []string
		for id := range own {
			ids = append(ids, id)
		}
		return ids
	}
	return s
}

func TestEachClusterReadsItsOwnStoreWithItsOwnValue(t *testing.T) {
	install, installSeen := recordingStore(t, func(string) string { return emptySearch })
	vt, vtSeen := recordingStore(t, func(string) string { return emptySearch })
	jg, jgSeen := recordingStore(t, func(string) string { return string(recorded(t, "search_basket")) })
	s := ownStoreWith(t, installConfig(install.URL+"/tempo"), map[string]*Place{
		"vt": {Kind: BackendVictoriaTraces, URL: vt.URL, Tenant: "12:34", Registered: true, ClusterValue: "kubeast-vt"},
		"jg": {Kind: BackendJaeger, URL: jg.URL + "/jaeger", AuthHeader: "Bearer own", Registered: true, ClusterValue: "demo"},
	})
	ctx := context.Background()
	for _, id := range []string{"self", "vt", "jg"} {
		if _, err := s.Search(ctx, Scope{Cluster: id}, `{ resource.service.name = "basket-api" }`, winStart, winEnd, 5, 2); err != nil && id != "jg" {
			t.Fatal(id, err)
		}
	}
	if len(*installSeen) != 1 || (*installSeen)[0].path != "/tempo/api/search" || (*installSeen)[0].header.Get("X-Scope-OrgID") != "team-a" ||
		!strings.Contains((*installSeen)[0].query["q"][0], `"kubeast"`) {
		t.Fatalf("install %+v", *installSeen)
	}
	if len(*vtSeen) != 1 {
		t.Fatalf("vt %+v", *vtSeen)
	}
	r := (*vtSeen)[0]
	if r.path != "/select/tempo/api/search" || r.header.Get("AccountID") != "12" || r.header.Get("ProjectID") != "34" ||
		r.header.Get("X-Scope-OrgID") != "" || r.header.Get("Authorization") != "" || !strings.Contains(r.query["q"][0], `"kubeast-vt"`) || strings.Contains(r.query["q"][0], `"kubeast"`) {
		t.Fatalf("vt request %s %v %v", r.path, r.query, r.header)
	}
	if len(*jgSeen) != 1 || (*jgSeen)[0].path != "/jaeger/api/v3/traces" || (*jgSeen)[0].header.Get("Authorization") != "Bearer own" || (*jgSeen)[0].query["query.service_name"][0] != "basket-api" {
		t.Fatalf("jaeger %+v", *jgSeen)
	}
}

func TestVictoriaTracesTenantWithoutProjectSendsAccountOnly(t *testing.T) {
	vt, seen := recordingStore(t, func(string) string { return emptySearch })
	s := ownStoreWith(t, installConfig(vt.URL), map[string]*Place{
		"vt": {Kind: BackendVictoriaTraces, URL: vt.URL, Tenant: "7", Registered: true, ClusterValue: "x"},
	})
	if _, err := s.Search(context.Background(), Scope{Cluster: "vt"}, `{}`, winStart, winEnd, 5, 2); err != nil {
		t.Fatal(err)
	}
	if h := (*seen)[0].header; h.Get("AccountID") != "7" || len(h.Values("ProjectID")) != 0 {
		t.Fatalf("%v", h)
	}
}

func TestVictoriaTracesIsNotSentAnOr(t *testing.T) {
	vt, seen := recordingStore(t, func(string) string { return emptySearch })
	s := ownStoreWith(t, installConfig(vt.URL), map[string]*Place{
		"vt": {Kind: BackendVictoriaTraces, URL: vt.URL, Registered: true, ClusterValue: "x"},
	})
	ctx := context.Background()
	for _, q := range []string{`{ status = error || name = "a" }`, `{ name = "a" } && { name = "b"||name="c" }`} {
		_, err := s.Search(ctx, Scope{Cluster: "vt"}, q, winStart, winEnd, 5, 2)
		if !errors.Is(err, ErrInvalidTraceQL) || !strings.Contains(err.Error(), "not sent `||`") {
			t.Fatalf("%q: %v", q, err)
		}
		if _, err := s.Metrics(ctx, Scope{Cluster: "vt"}, q+" | rate()", winStart, winEnd, time.Minute); !errors.Is(err, ErrInvalidTraceQL) {
			t.Fatalf("metrics %q: %v", q, err)
		}
	}
	if len(*seen) != 0 {
		t.Fatalf("the store was sent %d requests", len(*seen))
	}
	// an || inside a string or a comment is no OR, and Tempo is sent it as it was
	install, installSeen := recordingStore(t, func(string) string { return emptySearch })
	ts := ownStoreWith(t, installConfig(install.URL), nil)
	if _, err := ts.Search(ctx, Scope{Cluster: "self"}, `{ name = "a" || name = "b" }`, winStart, winEnd, 5, 2); err != nil || len(*installSeen) != 1 {
		t.Fatalf("tempo is sent an OR: %v %d", err, len(*installSeen))
	}
	if _, err := s.Search(ctx, Scope{Cluster: "vt"}, `{ name = "a||b" } // x || y`, winStart, winEnd, 5, 2); err != nil || len(*seen) != 1 {
		t.Fatalf("a string is no OR: %v %d", err, len(*seen))
	}
}

func TestVictoriaTracesMetricsOfSeveralNamespacesAreNotSent(t *testing.T) {
	vt, seen := recordingStore(t, func(string) string { return `{"series":[]}` })
	s := ownStoreWith(t, installConfig(vt.URL), map[string]*Place{
		"vt": {Kind: BackendVictoriaTraces, URL: vt.URL, Registered: true, ClusterValue: "x"},
	})
	ctx := context.Background()
	two := Scope{Cluster: "vt", Namespaces: []string{"shop", "billing"}}
	_, err := s.Metrics(ctx, two, `{} | rate()`, winStart, winEnd, time.Minute)
	if !errors.Is(err, ErrInvalidTraceQL) || !strings.Contains(err.Error(), "several namespaces") || len(*seen) != 0 {
		t.Fatalf("%v, %d requests", err, len(*seen))
	}
	if _, err := s.Metrics(ctx, Scope{Cluster: "vt", Namespaces: []string{"shop"}}, `{} | rate()`, winStart, winEnd, time.Minute); err != nil || len(*seen) != 1 {
		t.Fatalf("one namespace: %v, %d requests", err, len(*seen))
	}
}

func TestContainsOr(t *testing.T) {
	for q, want := range map[string]bool{
		`{ a = 1 || b = 2 }`:      true,
		`{ a = 1 ||b = 2 }`:       true,
		`{ a = "x||y" }`:          false,
		"{ a = `x||y` }":          false,
		`{ a = 1 } // p || q`:     false,
		`{ a = 1 } /* p || q */ `: false,
		`{ a = "\"||" || b }`:     true,
		`{ a | b }`:               false,
		`{ a = 1 && b = 2 }`:      false,
	} {
		if got := containsOr(q); got != want {
			t.Errorf("%q: %v", q, got)
		}
	}
}

func TestVictoriaTracesTenantRule(t *testing.T) {
	for v, want := range map[string]bool{
		"0": true, "12:34": true, "4294967295": true, "4294967295:4294967295": true,
		"4294967296": false, "1:4294967296": false, "": false, "a": false, "1:": false, ":1": false, "1:2:3": false, "-1": false, "team-a": false, "12345678901": false,
	} {
		if got := ValidVictoriaTracesTenant(v); got != want {
			t.Errorf("%q: %v", v, got)
		}
	}
}

func TestVictoriaTracesSearchLeavesOutSpansOfAnotherClusterOrNamespace(t *testing.T) {
	// the Tempo answer names no resource on its spans (as VictoriaTraces' does); the Jaeger v1 answer per trace does
	search := `{"traces":[{"traceID":"aa","spanSets":[{"matched":4,"spans":[
		{"spanID":"01","name":"mine","startTimeUnixNano":"1","durationNanos":"1"},
		{"spanID":"02","name":"other-cluster","startTimeUnixNano":"1","durationNanos":"1"},
		{"spanID":"03","name":"other-ns","startTimeUnixNano":"1","durationNanos":"1"},
		{"spanID":"05","name":"no-resource","startTimeUnixNano":"1","durationNanos":"1"}]}]},
		{"traceID":"bb","spanSets":[{"matched":1,"spans":[{"spanID":"04","name":"all-other","startTimeUnixNano":"1","durationNanos":"1"}]}]}]}`
	proc := func(cluster, ns string) string {
		return `{"tags":[{"key":"k8s.cluster.name","type":"string","value":"` + cluster + `"},{"key":"k8s.namespace.name","type":"string","value":"` + ns + `"}]}`
	}
	jaegerAnswer := map[string]string{
		"aa": `{"data":[{"spans":[{"spanID":"01","processID":"p1"},{"spanID":"02","processID":"p2"},{"spanID":"03","processID":"p3"},{"spanID":"05","processID":"p4"}],
			"processes":{"p1":` + proc("x", "shop") + `,"p2":` + proc("other", "shop") + `,"p3":` + proc("x", "billing") + `,"p4":{"tags":[]}}}]}`,
		"bb": `{"data":[{"spans":[{"spanID":"04","processID":"p1"}],"processes":{"p1":` + proc("other", "shop") + `}}]}`,
	}
	vt, _ := recordingStore(t, func(path string) string {
		if id, ok := strings.CutPrefix(path, "/select/jaeger/api/traces/"); ok {
			return jaegerAnswer[strings.TrimLeft(id, "0")]
		}
		return search
	})
	body := search
	own := map[string]*Place{"vt": {Kind: BackendVictoriaTraces, URL: vt.URL, Registered: true, ClusterValue: "x"}}
	s := ownStoreWith(t, installConfig(vt.URL), own)
	res, err := s.Search(context.Background(), Scope{Cluster: "vt", Namespace: "shop"}, `{}`, winStart, winEnd, 5, 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Traces) != 1 || len(res.Traces[0].Spans) != 1 || res.Traces[0].Spans[0].Name != "mine" || res.Hidden != 4 || res.Traces[0].Matched != 1 {
		t.Fatalf("%+v", res)
	}
	// the same answer from a Tempo is not looked through: the store holds the scope
	tempoSrv, _ := recordingStore(t, func(string) string { return body })
	ts := ownStoreWith(t, installConfig(tempoSrv.URL), map[string]*Place{"tp": {Kind: BackendTempo, URL: tempoSrv.URL, Registered: true, ClusterValue: "x"}})
	res, err = ts.Search(context.Background(), Scope{Cluster: "tp"}, `{}`, winStart, winEnd, 5, 2)
	if err != nil || len(res.Traces) != 2 || res.Hidden != 0 {
		t.Fatalf("%v %+v", err, res)
	}
}

func TestVictoriaTracesTraceByIDKeepsOnlyTheScopesSpans(t *testing.T) {
	body := `{"trace":{"resourceSpans":[
		{"resource":{"attributes":[{"key":"k8s.cluster.name","value":{"stringValue":"x"}}]},"scopeSpans":[{"spans":[{"spanId":"AAAAAAAAAAE=","name":"mine","startTimeUnixNano":"1","endTimeUnixNano":"2"}]}]},
		{"resource":{"attributes":[{"key":"k8s.cluster.name","value":{"stringValue":"other"}}]},"scopeSpans":[{"spans":[{"spanId":"AAAAAAAAAAI=","name":"theirs","startTimeUnixNano":"1","endTimeUnixNano":"2"}]}]}]}}`
	vt, seen := recordingStore(t, func(string) string { return body })
	s := ownStoreWith(t, installConfig(vt.URL), map[string]*Place{"vt": {Kind: BackendVictoriaTraces, URL: vt.URL, Tenant: "1", Registered: true, ClusterValue: "x"}})
	res, err := s.Trace(context.Background(), Scope{Cluster: "vt"}, traceA, time.Time{}, time.Time{})
	if err != nil || len(res.Spans) != 1 || res.Spans[0].Name != "mine" || res.Hidden != 1 {
		t.Fatalf("%v %+v", err, res)
	}
	if (*seen)[0].path != "/select/tempo/api/v2/traces/"+traceA {
		t.Fatal((*seen)[0].path)
	}
}

func TestATraceTheStoreMarksPartialSaysSo(t *testing.T) {
	for status, want := range map[string]bool{`"PARTIAL"`: true, `1`: true, `"COMPLETE"`: false, `0`: false} {
		body := `{"status":` + status + `,"trace":{"resourceSpans":[{"resource":{"attributes":[{"key":"k8s.cluster.name","value":{"stringValue":"x"}}]},"scopeSpans":[{"spans":[{"spanId":"AAAAAAAAAAE=","name":"a","startTimeUnixNano":"1","endTimeUnixNano":"2"}]}]}]}}`
		srv, _ := recordingStore(t, func(string) string { return body })
		s := ownStoreWith(t, installConfig(srv.URL), map[string]*Place{"tp": {Kind: BackendTempo, URL: srv.URL, Registered: true, ClusterValue: "x"}})
		res, err := s.Trace(context.Background(), Scope{Cluster: "tp"}, traceA, time.Time{}, time.Time{})
		if err != nil || res.Partial != want {
			t.Fatalf("%s: partial %v, %v", status, res.Partial, err)
		}
	}
}

func TestAnOwnStoreWithNoClusterValueIsNone(t *testing.T) {
	own, seen := recordingStore(t, func(string) string { return emptySearch })
	install, installSeen := recordingStore(t, func(string) string { return emptySearch })
	s := ownStoreWith(t, installConfig(install.URL), map[string]*Place{
		"new":  {Kind: BackendTempo, URL: own.URL, Registered: true},
		"self": {Kind: BackendTempo, URL: own.URL, Registered: true},
	})
	ctx := context.Background()
	if _, err := s.Search(ctx, Scope{Cluster: "new"}, `{}`, winStart, winEnd, 5, 2); !errors.Is(err, ErrNotConfigured) || s.Configured(ctx, "new") {
		t.Fatalf("%v", err)
	}
	// a cluster the install lists keeps reading the install's store
	if _, err := s.Search(ctx, Scope{Cluster: "self"}, `{}`, winStart, winEnd, 5, 2); err != nil || len(*seen) != 0 || len(*installSeen) != 1 {
		t.Fatalf("%v %d %d", err, len(*seen), len(*installSeen))
	}
}

func TestOwnStoreOfAnUnknownKindIsNone(t *testing.T) {
	s := ownStoreWith(t, installConfig("http://x"), map[string]*Place{"zz": {Kind: "zipkin", URL: "http://y", Registered: true, ClusterValue: "v"}})
	if _, err := s.Search(context.Background(), Scope{Cluster: "zz"}, `{}`, winStart, winEnd, 5, 2); !errors.Is(err, ErrNotConfigured) {
		t.Fatal(err)
	}
}

func TestKindConfiguredAndClustersMixTheInstallAndTheOwn(t *testing.T) {
	cfg := installConfig("http://x")
	cfg.Backend = BackendJaeger
	cfg.Tenant = ""
	s := ownStoreWith(t, cfg, map[string]*Place{
		"vt": {Kind: BackendVictoriaTraces, URL: "http://y", Registered: true, ClusterValue: "v"},
		"tp": {Kind: BackendTempo, URL: "http://z", Registered: true, ClusterValue: "t"},
	})
	ctx := context.Background()
	for id, want := range map[string]string{"self": BackendJaeger, "vt": BackendVictoriaTraces, "tp": BackendTempo, "unlisted": BackendJaeger} {
		if got := s.Kind(ctx, id); got != want {
			t.Errorf("%s: %q", id, got)
		}
	}
	if got := strings.Join(s.ClusterIDs(ctx), ","); got != "self,tp,vt" {
		t.Fatal(got)
	}
	if !s.Configured(ctx, "vt") || !s.Configured(ctx, "self") || s.Configured(ctx, "unlisted") {
		t.Fatal("configured")
	}
	var none *Store
	if none.Configured(ctx, "self") {
		t.Fatal("nil store")
	}
}

func TestAnInstallThatListsNoClusterTakesOnlyOwnStores(t *testing.T) {
	cfg := installConfig("")
	cfg.Clusters, cfg.AuthHeader, cfg.Tenant = nil, "", ""
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
	withURL := cfg
	withURL.URL = "http://x"
	if err := withURL.Validate(); err == nil || !strings.Contains(err.Error(), "TRACE_STORE_CLUSTERS lists no cluster") {
		t.Fatal(err)
	}
	onlyClusters := cfg
	onlyClusters.Clusters = map[string]string{"self": "k"}
	if err := onlyClusters.Validate(); err == nil || !strings.Contains(err.Error(), "must be an http(s) URL") {
		t.Fatal(err)
	}
	vtTenant := cfg
	vtTenant.Backend, vtTenant.Tenant = BackendVictoriaTraces, "team-a"
	if err := vtTenant.Validate(); err == nil || !strings.Contains(err.Error(), "AccountID") {
		t.Fatal(err)
	}
	vtTenant.Tenant = "12:34"
	if err := vtTenant.Validate(); err != nil {
		t.Fatal(err)
	}
}

func serviceStoreOf(t *testing.T, kind, tenant string, allowed bool) (*Store, *[]seenRequest, *[]string) {
	t.Helper()
	srv, seen := recordingStore(t, func(string) string { return emptySearch })
	ref, err := logsearch.ParseService("obs/store:3200/base")
	if err != nil {
		t.Fatal(err)
	}
	s := ownStoreWith(t, installConfig("http://install.invalid"), map[string]*Place{
		"svc": {Kind: kind, Service: &ref, Tenant: tenant, ClusterValue: "v", AuthHeader: "Bearer never"},
	})
	var asked []string
	s.ProxyClient = func(context.Context) (string, *http.Client, error) { return srv.URL, srv.Client(), nil }
	s.ProxyAllowed = func(_ context.Context, ns, name string) (bool, error) {
		asked = append(asked, ns+"/"+name)
		return allowed, nil
	}
	return s, seen, &asked
}

func TestAnOwnTempoOrVictoriaTracesServiceIsReadAsThePerson(t *testing.T) {
	for kind, want := range map[string]string{
		BackendTempo:          "/api/v1/namespaces/obs/services/store:3200/proxy/base/api/search",
		BackendVictoriaTraces: "/api/v1/namespaces/obs/services/store:3200/proxy/base/select/tempo/api/search",
	} {
		s, seen, asked := serviceStoreOf(t, kind, "7", true)
		if _, err := s.Search(context.Background(), Scope{Cluster: "svc"}, `{}`, winStart, winEnd, 5, 2); err != nil {
			t.Fatal(kind, err)
		}
		if len(*seen) != 1 || (*seen)[0].path != want || len(*asked) != 1 || (*asked)[0] != "obs/store:3200" || (*seen)[0].header.Get("Authorization") != "" {
			t.Fatalf("%s: %+v %v", kind, *seen, *asked)
		}
		if h := (*seen)[0].header; kind == BackendTempo && h.Get("X-Scope-OrgID") != "7" || kind == BackendVictoriaTraces && h.Get("AccountID") != "7" {
			t.Fatalf("%s tenant: %v", kind, h)
		}
	}
}

func TestAnOwnServiceTheCallerMayNotReadIsRefusedBeforeAnyRequest(t *testing.T) {
	for _, kind := range []string{BackendTempo, BackendVictoriaTraces, BackendJaeger} {
		s, seen, _ := serviceStoreOf(t, kind, "", false)
		if _, err := s.Search(context.Background(), Scope{Cluster: "svc"}, `{ resource.service.name = "a" }`, winStart, winEnd, 5, 2); !errors.Is(err, ErrServiceRefused) {
			t.Fatalf("%s: %v", kind, err)
		}
		if _, err := s.Tags(context.Background(), Scope{Cluster: "svc"}, "", "", winStart, winEnd); kind != BackendJaeger && !errors.Is(err, ErrServiceRefused) {
			t.Fatalf("%s tags: %v", kind, err)
		}
		if len(*seen) != 0 {
			t.Fatalf("%s: the store was asked", kind)
		}
	}
}

func TestAnOwnJaegerServiceListsNoServiceNames(t *testing.T) {
	s, seen, _ := serviceStoreOf(t, BackendJaeger, "", true)
	_, err := s.Tags(context.Background(), Scope{Cluster: "svc"}, "resource", "service.name", winStart, winEnd)
	if !errors.Is(err, ErrNotServed) || len(*seen) != 0 {
		t.Fatalf("%v %+v", err, *seen)
	}
}

func TestAnOwnJaegerServiceShowsNoSpanWithoutTheClusterAttribute(t *testing.T) {
	span := func(cluster string) string {
		attrs := `{"key":"service.name","value":{"stringValue":"a"}},{"key":"k8s.namespace.name","value":{"stringValue":"x"}}`
		if cluster != "" {
			attrs += `,{"key":"k8s.cluster.name","value":{"stringValue":"` + cluster + `"}}`
		}
		return `{"resource":{"attributes":[` + attrs + `]},"scopeSpans":[{"spans":[{"traceId":"00000000000000000000000000000001","spanId":"0000000000000001","name":"op","kind":2,"startTimeUnixNano":"1000","endTimeUnixNano":"2000","status":{}}]}]}`
	}
	for cluster, wantTraces := range map[string]int{"": 0, "other": 0, "v": 1} {
		srv, _ := recordingStore(t, func(string) string { return `{"result":{"resourceSpans":[` + span(cluster) + `]}}` })
		ref, err := logsearch.ParseService("obs/store:3200/base")
		if err != nil {
			t.Fatal(err)
		}
		s := ownStoreWith(t, installConfig("http://install.invalid"), map[string]*Place{
			"svc": {Kind: BackendJaeger, Service: &ref, ClusterValue: "v"},
		})
		s.ProxyClient = func(context.Context) (string, *http.Client, error) { return srv.URL, srv.Client(), nil }
		s.ProxyAllowed = func(context.Context, string, string) (bool, error) { return true, nil }
		res, err := s.Search(context.Background(), Scope{Cluster: "svc"}, `{ resource.service.name = "a" }`, winStart, winEnd, 5, 2)
		if err != nil || len(res.Traces) != wantTraces {
			t.Fatalf("search, span of cluster %q: %d traces, %v", cluster, len(res.Traces), err)
		}
		tr, err := s.Trace(context.Background(), Scope{Cluster: "svc"}, "00000000000000000000000000000001", winStart, winEnd)
		if wantTraces == 1 && err != nil || len(tr.Spans) != wantTraces {
			t.Fatalf("trace, span of cluster %q: %d spans, %v", cluster, len(tr.Spans), err)
		}
	}
}

func TestAnOwnJaegerServiceReadsThroughItsClustersAPIServer(t *testing.T) {
	s, seen, asked := serviceStoreOf(t, BackendJaeger, "", true)
	_, _ = s.Search(context.Background(), Scope{Cluster: "svc"}, `{ resource.service.name = "a" }`, winStart, winEnd, 5, 2)
	if len(*seen) != 1 || (*seen)[0].path != "/api/v1/namespaces/obs/services/store:3200/proxy/base/api/v3/traces" || len(*asked) != 1 {
		t.Fatalf("%+v %v", *seen, *asked)
	}
}
