package traces

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

const scopeSearchOne = `{"traces":[{"traceID":"aa","spanSets":[{"matched":1,"spans":[{"spanID":"01","name":"theirs","startTimeUnixNano":"1","durationNanos":"1"}]}]}]}`

// scopeStore serves search as the Tempo answer and jaeger(path) as the Jaeger v1 answer of a trace.
func scopeStore(t *testing.T, cfgFn func(*Config), search string, jaeger func(w http.ResponseWriter, r *http.Request)) *Store {
	t.Helper()
	t.Setenv(storeurl.AllowedHostsEnv, "127.0.0.1")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/select/jaeger/") {
			jaeger(w, r)
			return
		}
		_, _ = w.Write([]byte(search))
	}))
	t.Cleanup(srv.Close)
	cfg := installConfig(srv.URL)
	if cfgFn != nil {
		cfgFn(&cfg)
	}
	return ownStoreWith(t, cfg, map[string]*Place{"vt": {Kind: BackendVictoriaTraces, URL: srv.URL, Tenant: "12:34", Registered: true, ClusterValue: "x"}})
}

func jaegerBody(body string) func(http.ResponseWriter, *http.Request) {
	return func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(body)) }
}

func searchScope(s *Store, limit int) (SearchResult, error) {
	return s.Search(context.Background(), Scope{Cluster: "vt", Namespace: "shop"}, `{}`, winStart, winEnd, limit, 2)
}

func TestVictoriaTracesSameSpanIDWithTwoResourcesIsHidden(t *testing.T) {
	for name, spans := range map[string]string{
		"other-first": `{"spanID":"01","processID":"p2"},{"spanID":"01","processID":"p1"}`,
		"mine-first":  `{"spanID":"01","processID":"p1"},{"spanID":"01","processID":"p2"}`,
	} {
		s := scopeStore(t, nil, scopeSearchOne, jaegerBody(`{"data":[{"spans":[`+spans+`],"processes":{
			"p1":{"tags":[{"key":"k8s.cluster.name","value":"x"},{"key":"k8s.namespace.name","value":"shop"}]},
			"p2":{"tags":[{"key":"k8s.cluster.name","value":"other"},{"key":"k8s.namespace.name","value":"shop"}]}}}]}`))
		res, err := searchScope(s, 5)
		if err != nil || len(res.Traces) != 0 || res.Hidden != 1 {
			t.Errorf("%s: %v %+v", name, err, res)
		}
	}
}

func TestVictoriaTracesSameSpanIDWithTheSameResourceIsKept(t *testing.T) {
	s := scopeStore(t, nil, scopeSearchOne, jaegerBody(`{"data":[{"spans":[{"spanID":"01","processID":"p1"},{"spanID":"01","processID":"p1"}],"processes":{
		"p1":{"tags":[{"key":"k8s.cluster.name","value":"x"},{"key":"k8s.namespace.name","value":"shop"}]}}}]}`))
	res, err := searchScope(s, 5)
	if err != nil || len(res.Traces) != 1 || res.Hidden != 0 {
		t.Fatalf("%v %+v", err, res)
	}
}

func TestVictoriaTracesAKeyGivenTwoValuesIsAConflictAndAPrefixedKeyIsTheKey(t *testing.T) {
	conflict := scopeStore(t, nil, scopeSearchOne, jaegerBody(`{"data":[{"spans":[{"spanID":"01","processID":"p1"}],"processes":{"p1":{"tags":[
		{"key":"k8s.cluster.name","value":"other"},{"key":"resource_attr:k8s.cluster.name","value":"x"},{"key":"k8s.namespace.name","value":"shop"}]}}}]}`))
	if res, err := searchScope(conflict, 5); err != nil || len(res.Traces) != 0 || res.Hidden != 1 {
		t.Errorf("conflict: %v %+v", err, res)
	}
	spanTag := scopeStore(t, nil, scopeSearchOne, jaegerBody(`{"data":[{"spans":[{"spanID":"01","processID":"p1","tags":[{"key":"k8s.cluster.name","value":"other"}]}],"processes":{"p1":{"tags":[
		{"key":"k8s.cluster.name","value":"x"},{"key":"k8s.namespace.name","value":"shop"}]}}}]}`))
	if res, err := searchScope(spanTag, 5); err != nil || len(res.Traces) != 0 || res.Hidden != 1 {
		t.Errorf("span tag: %v %+v", err, res)
	}
	prefixed := scopeStore(t, nil, scopeSearchOne, jaegerBody(`{"data":[{"spans":[{"spanID":"01","processID":"p1"}],"processes":{"p1":{"tags":[
		{"key":"resource_attr:k8s.cluster.name","value":"x"},{"key":"resource_attr:k8s.namespace.name","value":"shop"}]}}}]}`))
	if res, err := searchScope(prefixed, 5); err != nil || len(res.Traces) != 1 || res.Hidden != 0 {
		t.Errorf("prefixed: %v %+v", err, res)
	}
}

func TestVictoriaTracesSpanMissingFromTheJaegerAnswerOr404IsHidden(t *testing.T) {
	missing := scopeStore(t, nil, scopeSearchOne, jaegerBody(`{"data":[{"spans":[{"spanID":"09","processID":"p1"}],"processes":{"p1":{"tags":[
		{"key":"k8s.cluster.name","value":"x"},{"key":"k8s.namespace.name","value":"shop"}]}}}]}`))
	if res, err := searchScope(missing, 5); err != nil || len(res.Traces) != 0 || res.Hidden != 1 {
		t.Errorf("missing: %v %+v", err, res)
	}
	notFound := scopeStore(t, nil, scopeSearchOne, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"data":null}`))
	})
	if res, err := searchScope(notFound, 5); err != nil || len(res.Traces) != 0 || res.Hidden != 1 {
		t.Errorf("404: %v %+v", err, res)
	}
}

func TestVictoriaTracesAFailedResourceReadFailsTheSearchWithNoSpans(t *testing.T) {
	s := scopeStore(t, nil, scopeSearchOne, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusInternalServerError) })
	res, err := searchScope(s, 5)
	if err == nil || len(res.Traces) != 0 {
		t.Fatalf("%v %+v", err, res)
	}
}

func TestVictoriaTracesAnAnswerOverTheLimitHidesThatTraceAndTheSearchGoesOn(t *testing.T) {
	search := `{"traces":[
		{"traceID":"aa","spanSets":[{"matched":1,"spans":[{"spanID":"01","name":"big","startTimeUnixNano":"1","durationNanos":"1"}]}]},
		{"traceID":"bb","spanSets":[{"matched":1,"spans":[{"spanID":"02","name":"small","startTimeUnixNano":"1","durationNanos":"1"}]}]}]}`
	pad := strings.Repeat("a", jaegerMaxBody+(1<<20))
	s := scopeStore(t, nil, search, func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "aa") {
			_, _ = w.Write([]byte(`{"data":[{"spans":[{"spanID":"01","processID":"p1","operationName":"` + pad + `"}],"processes":{"p1":{"tags":[{"key":"k8s.cluster.name","value":"x"},{"key":"k8s.namespace.name","value":"shop"}]}}}]}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"spans":[{"spanID":"02","processID":"p1"}],"processes":{"p1":{"tags":[{"key":"k8s.cluster.name","value":"x"},{"key":"k8s.namespace.name","value":"shop"}]}}}]}`))
	})
	res, err := searchScope(s, 5)
	if err != nil || len(res.Traces) != 1 || res.Traces[0].Spans[0].Name != "small" || res.Hidden != 1 {
		t.Fatalf("%v %+v", err, res)
	}
}

func TestVictoriaTracesChecksAtMostLimitTracesEachIDOnce(t *testing.T) {
	var b strings.Builder
	b.WriteString(`{"traces":[`)
	for i := 0; i < 30; i++ {
		if i > 0 {
			b.WriteString(",")
		}
		id := strconv.Itoa(i % 20) // ids repeat
		b.WriteString(`{"traceID":"` + id + `","spanSets":[{"matched":1,"spans":[{"spanID":"01","name":"s","startTimeUnixNano":"1","durationNanos":"1"}]}]}`)
	}
	b.WriteString(`]}`)
	var asked int32
	s := scopeStore(t, nil, b.String(), func(w http.ResponseWriter, _ *http.Request) {
		atomic.AddInt32(&asked, 1)
		_, _ = w.Write([]byte(`{"data":[{"spans":[{"spanID":"01","processID":"p1"}],"processes":{"p1":{"tags":[{"key":"k8s.cluster.name","value":"x"},{"key":"k8s.namespace.name","value":"shop"}]}}}]}`))
	})
	res, err := searchScope(s, 10)
	if err != nil || len(res.Traces) != 10 || atomic.LoadInt32(&asked) != 10 {
		t.Fatalf("%v traces=%d asked=%d", err, len(res.Traces), asked)
	}
	atomic.StoreInt32(&asked, 0)
	if res, err = searchScope(s, 25); err != nil || atomic.LoadInt32(&asked) != 20 || len(res.Traces) != 25 {
		t.Fatalf("%v traces=%d asked=%d", err, len(res.Traces), asked)
	}
}

func TestVictoriaTracesTracesNotCheckedInTimeAreHidden(t *testing.T) {
	search := `{"traces":[
		{"traceID":"aa","spanSets":[{"matched":1,"spans":[{"spanID":"01","name":"a","startTimeUnixNano":"1","durationNanos":"1"}]}]},
		{"traceID":"bb","spanSets":[{"matched":1,"spans":[{"spanID":"02","name":"b","startTimeUnixNano":"1","durationNanos":"1"}]}]}]}`
	var asked int32
	s := scopeStore(t, func(c *Config) { c.Timeout = 150 * time.Millisecond }, search, func(w http.ResponseWriter, _ *http.Request) {
		atomic.AddInt32(&asked, 1)
		time.Sleep(400 * time.Millisecond)
	})
	// nothing was checked in time: the search timed out, it is not an empty answer
	res, err := searchScope(s, 5)
	if !errors.Is(err, ErrTimeout) || len(res.Traces) != 0 || atomic.LoadInt32(&asked) != 1 {
		t.Fatalf("%v %+v asked=%d", err, res, asked)
	}
	// one trace checked, the other not reached: the checked one comes back and the other is hidden
	part := scopeStore(t, func(c *Config) { c.Timeout = 300 * time.Millisecond }, search, func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "aa") {
			_, _ = w.Write([]byte(`{"data":[{"spans":[{"spanID":"01","processID":"p1"}],"processes":{"p1":{"tags":[{"key":"k8s.cluster.name","value":"x"},{"key":"k8s.namespace.name","value":"shop"}]}}}]}`))
			return
		}
		time.Sleep(700 * time.Millisecond)
	})
	res, err = searchScope(part, 5)
	if err != nil || len(res.Traces) != 1 || res.Traces[0].Spans[0].Name != "a" || res.Hidden != 1 {
		t.Fatalf("%v %+v", err, res)
	}
}

func TestVictoriaTracesSameSpanIDWhereOneResourceLacksAScopeKeyIsHiddenInEitherOrder(t *testing.T) {
	procs := `"pin":{"tags":[{"key":"k8s.cluster.name","value":"x"},{"key":"k8s.namespace.name","value":"shop"}]},
		"nocluster":{"tags":[{"key":"k8s.namespace.name","value":"shop"}]},
		"empty":{"tags":[]}`
	for name, spans := range map[string]string{
		"nocluster-first":   `{"spanID":"01","processID":"nocluster"},{"spanID":"01","processID":"pin"}`,
		"nocluster-last":    `{"spanID":"01","processID":"pin"},{"spanID":"01","processID":"nocluster"}`,
		"emptyproc-first":   `{"spanID":"01","processID":"empty"},{"spanID":"01","processID":"pin"}`,
		"missingproc-first": `{"spanID":"01","processID":"p404"},{"spanID":"01","processID":"pin"}`,
		"missingproc-last":  `{"spanID":"01","processID":"pin"},{"spanID":"01","processID":"p404"}`,
	} {
		s := scopeStore(t, nil, scopeSearchOne, jaegerBody(`{"data":[{"spans":[`+spans+`],"processes":{`+procs+`}}]}`))
		res, err := searchScope(s, 5)
		if err != nil || len(res.Traces) != 0 || res.Hidden != 1 {
			t.Errorf("%s: %v %+v", name, err, res)
		}
	}
}

func TestVictoriaTracesSameSpanIDDifferingOnlyOutsideTheScopeKeysIsKept(t *testing.T) {
	procs := `"a":{"tags":[{"key":"k8s.cluster.name","value":"x"},{"key":"k8s.namespace.name","value":"shop"},{"key":"k8s.pod.name","value":"a"}]},
		"b":{"tags":[{"key":"k8s.cluster.name","value":"x"},{"key":"k8s.namespace.name","value":"shop"},{"key":"k8s.pod.name","value":"b"}]},
		"c":{"tags":[{"key":"k8s.cluster.name","value":"x"},{"key":"k8s.namespace.name","value":"other"},{"key":"k8s.pod.name","value":"a"}]}`
	for name, tc := range map[string]struct {
		spans string
		kept  int
	}{
		"pod-differs":       {`{"spanID":"01","processID":"a"},{"spanID":"01","processID":"b"}`, 1},
		"namespace-differs": {`{"spanID":"01","processID":"a"},{"spanID":"01","processID":"c"}`, 0},
		"in-in-other":       {`{"spanID":"01","processID":"a"},{"spanID":"01","processID":"b"},{"spanID":"01","processID":"c"}`, 0},
		"other-in-in":       {`{"spanID":"01","processID":"c"},{"spanID":"01","processID":"a"},{"spanID":"01","processID":"b"}`, 0},
	} {
		s := scopeStore(t, nil, scopeSearchOne, jaegerBody(`{"data":[{"spans":[`+tc.spans+`],"processes":{`+procs+`}}]}`))
		res, err := searchScope(s, 5)
		if err != nil || len(res.Traces) != tc.kept || res.Hidden != 1-tc.kept {
			t.Errorf("%s: %v %+v", name, err, res)
		}
	}
}

func TestVictoriaTracesAnAnswerOverTheLimitThroughAServiceHidesThatTrace(t *testing.T) {
	pad := strings.Repeat("a", jaegerMaxBody+(1<<20))
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Path, "/select/jaeger/") {
			_, _ = w.Write([]byte(`{"data":[{"spans":[{"spanID":"01","processID":"p1","operationName":"` + pad + `"}],"processes":{"p1":{"tags":[{"key":"k8s.cluster.name","value":"x"}]}}}]}`))
			return
		}
		_, _ = w.Write([]byte(scopeSearchOne))
	}))
	t.Cleanup(srv.Close)
	ref, err := logsearch.ParseService("obs/store:3200/base")
	if err != nil {
		t.Fatal(err)
	}
	s := ownStoreWith(t, installConfig("http://install.invalid"), map[string]*Place{"svc": {Kind: BackendVictoriaTraces, Service: &ref, ClusterValue: "x"}})
	s.ProxyClient = func(context.Context) (string, *http.Client, error) { return srv.URL, srv.Client(), nil }
	s.ProxyAllowed = func(context.Context, string, string) (bool, error) { return true, nil }
	res, err := s.Search(context.Background(), Scope{Cluster: "svc"}, `{}`, winStart, winEnd, 5, 2)
	if err != nil || len(res.Traces) != 0 || res.Hidden != 1 {
		t.Fatalf("%v %+v", err, res)
	}
}

func TestVictoriaTracesTheResourceReadCarriesTheTenant(t *testing.T) {
	var got http.Header
	s := scopeStore(t, nil, scopeSearchOne, func(w http.ResponseWriter, r *http.Request) {
		got = r.Header.Clone()
		_, _ = w.Write([]byte(`{"data":[]}`))
	})
	if _, err := searchScope(s, 5); err != nil {
		t.Fatal(err)
	}
	if got.Get("AccountID") != "12" || got.Get("ProjectID") != "34" || got.Get("X-Scope-OrgID") != "" {
		t.Fatalf("%v", got)
	}
}
