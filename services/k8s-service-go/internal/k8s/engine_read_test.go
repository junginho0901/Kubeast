package k8s

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

const engineCluster = cluster.ID("prod")

type engineCall struct {
	method, path, user string
	groups             []string
	query              url.Values
}

// engineFake is an API server and an external store in one handler each, keeping what reached them.
type engineFake struct {
	mu           sync.Mutex
	api, store   []engineCall
	answer       string // the store's and the proxy's answer
	status       int
	proxyRefused bool
	partial      bool          // the proxied store answers with part of the data unless it is told not to
	redirect     string        // where the proxied store sends a query
	services     string        // the answer of an unfiltered list of Services
	stall        chan struct{} // the answer stops after what is in answer, until this is closed
	eventPages   func(w http.ResponseWriter, r *http.Request)
}

func (f *engineFake) send(w http.ResponseWriter) {
	fmt.Fprint(w, f.answer)
	if f.stall != nil {
		w.(http.Flusher).Flush()
		<-f.stall
	}
}

const engineVector = `{"status":"success","data":{"resultType":"vector","result":[{"metric":{"pod":"a"},"value":[1,"2"]}]}}`

func (f *engineFake) note(to *[]engineCall, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	_ = r.ParseForm()
	*to = append(*to, engineCall{r.Method, r.URL.Path, r.Header.Get("Impersonate-User"), r.Header.Values("Impersonate-Group"), r.Form})
}

func (f *engineFake) cluster(w http.ResponseWriter, r *http.Request) {
	f.note(&f.api, r)
	w.Header().Set("Content-Type", "application/json")
	switch {
	case r.URL.Path == "/api/v1/events" && f.eventPages != nil:
		f.eventPages(w, r)
	case r.URL.Path == "/api/v1/events":
		page := r.URL.Query().Get("continue")
		next := map[string]string{"": "2", "2": "3"}[page]
		fmt.Fprintf(w, `{"kind":"EventList","apiVersion":"v1","metadata":{"continue":%q},"items":[{"metadata":{"name":"a%s"}},{"metadata":{"name":"b%s"}}]}`, next, page, page)
	case f.proxyRefused:
		w.WriteHeader(http.StatusForbidden)
		fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403,"message":"services is forbidden"}`)
	case f.services != "" && strings.HasSuffix(r.URL.Path, "/services"):
		if r.URL.Query().Get("labelSelector") != "" {
			fmt.Fprint(w, `{"kind":"ServiceList","apiVersion":"v1","items":[]}`)
			return
		}
		fmt.Fprint(w, f.services)
	case f.redirect != "" && strings.HasSuffix(r.URL.Path, "/proxy/api/v1/query"):
		w.Header().Set("Location", f.redirect)
		w.WriteHeader(http.StatusFound)
	case f.partial && (r.URL.Query().Get("partial_response") != "false" || r.URL.Query().Get("deny_partial_response") != "1"):
		fmt.Fprint(w, `{"status":"success","warnings":["store-a: Unavailable"],"data":{"resultType":"vector","result":[]}}`)
	case f.partial:
		w.WriteHeader(http.StatusUnprocessableEntity)
		fmt.Fprint(w, `{"status":"error","errorType":"execution","error":"store-a: Unavailable"}`)
	default:
		if f.status != 0 {
			w.WriteHeader(f.status)
		}
		f.send(w)
	}
}

func (f *engineFake) external(w http.ResponseWriter, r *http.Request) {
	f.note(&f.store, r)
	if f.status != 0 {
		w.WriteHeader(f.status)
	}
	f.send(w)
}

func (f *engineFake) stored() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.store)
}

// engineService is a Service in the engine's process on one cluster, whose metrics are the fake store (external) or a
// Service read through the fake API server.
func engineService(t *testing.T, external bool, edit func(*cluster.Info), also ...cluster.Info) (*Service, *engineFake, context.Context) {
	t.Helper()
	f := &engineFake{answer: engineVector}
	api, store := httptest.NewServer(http.HandlerFunc(f.cluster)), httptest.NewServer(http.HandlerFunc(f.external))
	t.Cleanup(api.Close)
	t.Cleanup(store.Close)
	t.Setenv(storeAllowEnv, "127.0.0.1")
	t.Setenv("PROMETHEUS_DISCOVER", "false")
	info := cluster.Info{ID: engineCluster, Mode: cluster.ModeExternal, KubeconfigBlob: strings.Replace(testKubeconfig, "https://127.0.0.1:6443", api.URL, 1)}
	if external {
		info.PrometheusURL, info.PrometheusClusterLabel = store.URL, "prod-eu"
	} else {
		info.PrometheusService = "monitoring/prometheus:9090"
	}
	if edit != nil {
		edit(&info)
	}
	wasImpersonation, wasOff, wasRates := impersonationEnabled, informersOff, clientRates
	clusters := map[cluster.ID]cluster.Info{engineCluster: info}
	for _, i := range also {
		i.PrometheusURL = info.PrometheusURL
		clusters[i.ID] = i
	}
	s, err := NewService(context.Background(), &mockRegistry{def: engineCluster, clusters: clusters}, false, nil,
		ServiceOptions{MaxClusters: 2, Impersonation: true, NoInformers: true})
	if err != nil {
		t.Fatal(err)
	}
	auth.SetAlertEngineProcess(true)
	t.Cleanup(func() {
		auth.SetAlertEngineProcess(false)
		impersonationEnabled, informersOff, clientRates = wasImpersonation, wasOff, wasRates
	})
	return s, f, auth.WithAlertEngine(cluster.WithID(context.Background(), engineCluster), string(engineCluster))
}

var engineOwner = EngineOwner{ClusterID: string(engineCluster), Granted: true}

func TestEngineQueryExternalStore(t *testing.T) {
	s, f, ctx := engineService(t, true, nil)
	at := time.Unix(1700000000, 0)
	for range 2 {
		rows, err := s.EngineQuery(ctx, engineOwner, "", "up == 0", at, 0)
		if err != nil || len(rows) != 1 || rows[0].Value != 2 || rows[0].Metric["pod"] != "a" {
			t.Fatalf("rows %v, %v", rows, err)
		}
	}
	if f.stored() != 2 {
		t.Fatalf("the store was asked %d times for two evaluations", f.stored())
	}
	q := f.store[0].query
	if q.Get("query") != `up{cluster="prod-eu"} == 0` || q.Get("time") != "1700000000" || q.Get("partial_response") != "false" || q.Get("deny_partial_response") != "1" {
		t.Fatalf("asked %v", q)
	}

	refused := func(owner EngineOwner, expr string, want error) {
		t.Helper()
		before := f.stored()
		if rows, err := s.EngineQuery(ctx, owner, "", expr, at, 0); !errors.Is(err, want) || rows != nil {
			t.Errorf("%s: %v, %v; want %v", expr, rows, err, want)
		}
		if f.stored() != before {
			t.Errorf("%s reached the store", expr)
		}
	}
	refused(EngineOwner{}, "up", ErrEngineOwner)
	refused(EngineOwner{ClusterID: string(engineCluster)}, "up", ErrEngineOwner)
	refused(EngineOwner{ClusterID: "other", Granted: true}, "up", ErrEngineOwner)
	refused(engineOwner, `up{cluster="other"}`, ErrEngineOtherCluster)
	refused(engineOwner, `sum(up{cluster=~".+"})`, ErrEngineOtherCluster)
	refused(engineOwner, `up{`, ErrBadQuery)

	f.answer = `{"status":"success","isPartial":true,"data":{"resultType":"vector","result":[]}}`
	if _, err := s.EngineQuery(ctx, engineOwner, "", "up", at, 0); !errors.Is(err, ErrEnginePartial) {
		t.Errorf("partial: %v", err)
	}
	f.answer = `{"status":"success","warnings":["PromQL info: a remark on scalar(up)"],"data":{"resultType":"scalar","result":[1,"3"]}}`
	var logged strings.Builder
	was := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logged, nil)))
	rows, err := s.EngineQuery(ctx, engineOwner, "", "scalar(up)", at, 0)
	slog.SetDefault(was)
	if err != nil || len(rows) != 1 || rows[0].Value != 3 || !strings.Contains(logged.String(), "a remark on scalar(up)") {
		t.Errorf("scalar with a warning: %v, %v, log %q", rows, err, logged.String())
	}
	f.status, f.answer = http.StatusBadGateway, "down"
	if _, err := s.EngineQuery(ctx, engineOwner, "", "up", at, 0); !errors.Is(err, ErrPrometheusUpstream) {
		t.Errorf("store down: %v", err)
	}
}

// No store, and stores that could not be read, are two different answers, and neither is an empty result.
func TestEngineStoreMissingAndUnreadable(t *testing.T) {
	s, _, ctx := engineService(t, true, nil)
	if _, err := s.EngineQuery(ctx, engineOwner, "gone", "up", time.Now(), 0); !errors.Is(err, ErrEngineNoStore) {
		t.Errorf("unknown name: %v", err)
	}
	b, err := s.For(ctx, engineCluster)
	if err != nil {
		t.Fatal(err)
	}
	b.storesUnlisted = true
	if _, err := s.EngineQuery(ctx, engineOwner, "central", "up", time.Now(), 0); !errors.Is(err, ErrStoresUnreadable) || errors.Is(err, ErrEngineNoStore) {
		t.Errorf("unreadable, named: %v", err)
	}
	b.promExt = nil
	if _, err := s.EngineStore(ctx, ""); !errors.Is(err, ErrStoresUnreadable) || errors.Is(err, ErrEngineNoStore) {
		t.Errorf("unreadable, no address of the cluster's own: %v", err)
	}
	b.storesUnlisted = false
	if _, err := s.EngineStore(ctx, ""); !errors.Is(err, ErrEngineNoStore) {
		t.Errorf("no store: %v", err)
	}
}

func TestEngineStoreKeys(t *testing.T) {
	s, f, ctx := engineService(t, true, nil)
	got, err := s.EngineStore(ctx, "")
	if err != nil || !got.External || !strings.HasPrefix(got.LimitKey, "loopback:") || got.Label != got.LimitKey || !strings.HasPrefix(got.BreakerKey, "http://loopback:") {
		t.Errorf("external %+v, %v", got, err)
	}
	if f.stored() != 0 {
		t.Error("asking which store sent a query")
	}
	s, _, ctx = engineService(t, false, nil)
	if got, err := s.EngineStore(ctx, ""); err != nil || got != (EngineStore{LimitKey: "cluster:prod", BreakerKey: "cluster:prod", Label: "prod"}) {
		t.Errorf("proxy %+v, %v", got, err)
	}
}

// warningEvents reads the events as the engine does, keeping their names.
func warningEvents(s *Service, ctx context.Context, max int) (names []string, complete bool, err error) {
	complete, err = s.EngineWarningEvents(ctx, max, func(e *corev1.Event) { names = append(names, e.Name) })
	return names, complete, err
}

func TestEngineWarningEventsStopAtTheMost(t *testing.T) {
	s, f, ctx := engineService(t, false, nil)
	events, complete, err := warningEvents(s, ctx, 10)
	if err != nil || !complete || len(events) != 6 {
		t.Fatalf("all: %d, %v, %v", len(events), complete, err)
	}
	if q := f.api[0].query; q.Get("fieldSelector") != "type=Warning" || q.Get("limit") != "500" {
		t.Fatalf("asked %v", q)
	}
	f.api = nil
	events, complete, err = warningEvents(s, ctx, 1)
	if err != nil || complete || len(events) != 1 || len(f.api) != 1 {
		t.Fatalf("cut: %d events, complete %v, %d requests, %v", len(events), complete, len(f.api), err)
	}
	gone, cancel := context.WithCancel(ctx)
	cancel()
	if _, _, err := warningEvents(s, gone, 10); err == nil {
		t.Error("a read that ended early with its caller answered")
	}
}

// Everything the engine's reads send the cluster goes as kubeast:alert-engine, and is a proxy GET or a list of events.
func TestEngineSendsOnlyItsTwoReadsAsItself(t *testing.T) {
	s, f, ctx := engineService(t, false, nil)
	if _, err := s.EngineQuery(ctx, engineOwner, "", "up", time.Now(), 0); err != nil {
		t.Fatal(err)
	}
	if _, _, err := warningEvents(s, ctx, 10); err != nil {
		t.Fatal(err)
	}
	// anything else a bundle's client could be made to send
	if _, _, err := s.RawRequest(ctx, http.MethodGet, "/api/v1/secrets"); err == nil {
		t.Error("a list of secrets was sent")
	}
	if _, _, err := s.RawRequest(ctx, http.MethodDelete, "/api/v1/namespaces/a/services/b:1/proxy/x"); err == nil {
		t.Error("a delete was sent")
	}
	if len(f.api) != 4 {
		t.Fatalf("%d requests: %+v", len(f.api), f.api)
	}
	for _, c := range f.api {
		proxy := strings.HasPrefix(c.path, "/api/v1/namespaces/monitoring/services/prometheus:9090/proxy/")
		if c.method != http.MethodGet || !(proxy || c.path == "/api/v1/events") || c.user != "kubeast:alert-engine" || !slices.Equal(c.groups, []string{"kubeast:alert-engine"}) {
			t.Errorf("sent %+v", c)
		}
	}
	f.proxyRefused = true
	if _, err := s.EngineQuery(ctx, engineOwner, "", "up", time.Now(), 0); !apierrors.IsForbidden(err) {
		t.Errorf("a refused proxy read: %v", err)
	}
}

func TestEngineReadsAreTheEnginesAlone(t *testing.T) {
	s, f, ctx := engineService(t, false, nil)
	person := auth.WithPayload(cluster.WithID(context.Background(), engineCluster), auth.TokenPayload{UserID: "u1", Email: "admin@example.com", Perms: auth.PermissionMatrix{"*": {"*"}}})
	other := auth.WithAlertEngine(cluster.WithID(context.Background(), engineCluster), "other")
	refused := func(what string, ctx context.Context) {
		t.Helper()
		if _, err := s.EngineQuery(ctx, engineOwner, "", "up", time.Now(), 0); !errors.Is(err, ErrEngineCaller) {
			t.Errorf("%s query: %v", what, err)
		}
		if _, _, err := warningEvents(s, ctx, 1); !errors.Is(err, ErrEngineCaller) {
			t.Errorf("%s events: %v", what, err)
		}
		if _, err := s.EngineStore(ctx, ""); !errors.Is(err, ErrEngineCaller) {
			t.Errorf("%s store: %v", what, err)
		}
	}
	refused("a person", person)
	refused("another cluster's identity", other)
	refused("no cluster", auth.WithAlertEngine(context.Background(), string(engineCluster)))
	impersonationEnabled = false
	refused("without impersonation", ctx)
	impersonationEnabled = true
	auth.SetAlertEngineProcess(false)
	refused("another process", ctx)
	if len(f.api) != 0 {
		t.Fatalf("sent %+v", f.api)
	}
	// and the transport holds the same without these checks, both ways
	if _, _, err := s.RawRequest(ctx, http.MethodGet, "/api/v1/events"); err == nil {
		t.Error("the engine's identity went out of another process")
	}
	auth.SetAlertEngineProcess(true)
	if _, _, err := s.RawRequest(person, http.MethodGet, "/api/v1/events"); err == nil {
		t.Error("a person went out of the engine's process")
	}
	if len(f.api) != 0 {
		t.Fatalf("sent %+v", f.api)
	}
}

// A proxied store is told not to answer with part of the data, and a part is a failed read, never an empty result.
func TestEngineProxyReadsTheWholeAnswerOrNone(t *testing.T) {
	s, f, ctx := engineService(t, false, nil)
	f.partial = true
	if rows, err := s.EngineQuery(ctx, engineOwner, "", "up == 0", time.Now(), 0); err == nil || rows != nil {
		t.Errorf("a store that lost a part answered %v, %v", rows, err)
	}
	f.partial = false
	f.answer = `{"status":"success","isPartial":true,"data":{"resultType":"vector","result":[]}}`
	if _, err := s.EngineQuery(ctx, engineOwner, "", "up", time.Now(), 0); !errors.Is(err, ErrEnginePartial) {
		t.Errorf("isPartial: %v", err)
	}
	f.answer, f.redirect = engineVector, "/api/v1/namespaces/monitoring/services/prometheus:9090/proxy/oauth2/start"
	f.api = nil
	if rows, err := s.EngineQuery(ctx, engineOwner, "", "up", time.Now(), 0); err == nil || rows != nil || len(f.api) != 1 {
		t.Errorf("a redirect to a sign-in page: %v, %v, %d requests", rows, err, len(f.api))
	}
}

// What answers 200 without a vector or a scalar is not a store answering: a failed read, not "no series".
func TestEngineReadsNoResultAsAFailure(t *testing.T) {
	for _, external := range []bool{true, false} {
		s, f, ctx := engineService(t, external, nil)
		for _, answer := range []string{
			"",
			"ok",
			`[]`,
			`{}`,
			`{"status":"success"}`,
			`{"status":"success","data":null}`,
			`{"status":"success","data":{}}`,
			`{"status":"success","data":{"result":[]}}`,
			`{"status":"success","data":{"resultType":"vector"}}`,
			`{"status":"success","data":{"resultType":"vector","result":null}}`,
			`{"status":"success","data":{"resultType":"matrix","result":[]}}`,
			`{"status":"success","data":{"resultType":"streams","result":[]}}`,
			`null`,
			`<html></html>`,
			`{"status":"ok"}`,
			`{"status":"success","data":[]}`,
			`{"status":"success","data":{"version":"2.0"}}`,
			`{"status":"success","data":{"groups":[]}}`,
			`{"status":"success","data":{"resultType":null,"result":[]}}`,
			`{"status":"success","data":{"resultType":"vector","result":{}}}`,
			`{"status":"success","data":{"resultType":"vector","result":[null]}}`,
			`{"status":"success","data":{"resultType":"vector","result":[1,"2"]}}`,
			`{"status":"success","data":{"resultType":"scalar","result":[]}}`,
			`{"status":"success","data":{"resultType":"string","result":[]}}`,
			`{"status":"success","data":{"resultType":"scalar","result":[1]}}`,
			`{"status":"success","data":{"resultType":"scalar","result":[1,"2",3]}}`,
			`{"status":"success","data":{"resultType":"scalar","result":[1,1,1,1]}}`,
			`{"status":"success","data":{"resultType":"scalar","result":[1,"abc"]}}`,
			`{"status":"success","data":{"resultType":"scalar","result":["1","2"]}}`,
			`{"status":"success","data":{"resultType":"string","result":[1,"2"]}}`,
			vectorOf(`{"metric":{"pod":"a"}}`),
			vectorOf(`{"metric":{"pod":"a"},"value":null}`),
			vectorOf(`{"metric":{"pod":"a"},"value":[1,"abc"]}`),
			vectorOf(`{"metric":{"pod":"a"},"value":[1,5]}`),
			vectorOf(`{"metric":{"pod":"a"},"value":[1,"2",3]}`),
			vectorOf(`{}`),
			vectorOf(`{"metric":{"pod":"a"},"value":[1,"2"]},{"metric":{"pod":"b"}}`),
			vectorOf(`{"metric":{"pod":"a"},"histogram":[1,{"count":"1","sum":"1","buckets":[]}]}`),
			`{"status":"success","data":{"resultType":"matrix","result":[{"metric":{},"values":[[1,"2"]]}]}}`,
			`{"status":"success","data":{"resultType":"streams","result":[{"stream":{},"values":[]}]}}`,
			vectorOf(``) + `x`,
		} {
			f.answer = answer
			if rows, err := s.EngineQuery(ctx, engineOwner, "", "up == 0", time.Now(), 0); err == nil || rows != nil {
				t.Errorf("external %v, answer %q: %v, %v", external, answer, rows, err)
			}
		}
		f.answer = `{"status":"success","data":{"resultType":"vector","result":[]}}`
		if rows, err := s.EngineQuery(ctx, engineOwner, "", "up == 0", time.Now(), 0); err != nil || len(rows) != 0 {
			t.Errorf("external %v, no series: %v, %v", external, rows, err)
		}
		f.answer = vectorOf(`{"metric":{"pod":"a"},"value":[1,"NaN"]},{"value":[1.5,"+Inf"]}`)
		if rows, err := s.EngineQuery(ctx, engineOwner, "", "up == 0", time.Now(), 0); err != nil || len(rows) != 2 {
			t.Errorf("external %v, NaN and +Inf: %v, %v", external, rows, err)
		}
		f.status = http.StatusPartialContent
		if rows, err := s.EngineQuery(ctx, engineOwner, "", "up == 0", time.Now(), 0); err == nil || rows != nil {
			t.Errorf("external %v, a 206: %v, %v", external, rows, err)
		}
	}
}

func vectorOf(rows string) string {
	return `{"status":"success","data":{"resultType":"vector","result":[` + rows + `]}}`
}

// A warning that is no remark on the expression is a part of the data missing; its words are cut and carry no address.
func TestEngineTakesAStoreWarningAsAPart(t *testing.T) {
	for _, external := range []bool{true, false} {
		s, f, ctx := engineService(t, external, nil)
		f.answer = `{"status":"success","warnings":["PromQL warning: x","remote read http://10.1.2.3:9201/read: ` + strings.Repeat("y", 400) + `"],"data":{"resultType":"vector","result":[]}}`
		rows, err := s.EngineQuery(ctx, engineOwner, "", "up", time.Now(), 0)
		if rows != nil || !errors.Is(err, ErrEnginePartial) || strings.Contains(err.Error(), "10.1.2.3") || len(err.Error()) > 200 {
			t.Errorf("external %v: %v, %v", external, rows, err)
		}
	}
}

// A store's 400 or 422 refuses the expression and says nothing of the store; its other failures are the store's.
func TestEngineTellsARefusedExpressionFromAStoreThatFails(t *testing.T) {
	for _, external := range []bool{true, false} {
		s, f, ctx := engineService(t, external, nil)
		for status, refused := range map[int]bool{400: true, 422: true, 500: false, 503: false} {
			f.status, f.answer = status, `{"status":"error","errorType":"execution","error":"x"}`
			_, err := s.EngineQuery(ctx, engineOwner, "", "up", time.Now(), 0)
			if errors.Is(err, ErrBadQuery) != refused || errors.Is(err, ErrPrometheusUpstream) == refused {
				t.Errorf("external %v, status %d: %v", external, status, err)
			}
		}
	}
}

// A store that stops in the middle of its answer holds a read no longer than the engine's own limit.
func TestEngineEndsAReadThatStallsPartWay(t *testing.T) {
	if engineReadLimit != 15*time.Second {
		t.Fatalf("the limit is %v", engineReadLimit)
	}
	was := engineReadLimit
	engineReadLimit = 300 * time.Millisecond
	t.Cleanup(func() { engineReadLimit = was })
	for _, external := range []bool{true, false} {
		s, f, ctx := engineService(t, external, nil)
		f.answer, f.stall = engineVector[:40], make(chan struct{})
		done := make(chan error, 1)
		go func() {
			_, err := s.EngineQuery(ctx, engineOwner, "", "up", time.Now(), 0)
			done <- err
		}()
		select {
		case err := <-done:
			if !errors.Is(err, ErrPrometheusUpstream) {
				t.Errorf("external %v: %v", external, err)
			}
		case <-time.After(10 * time.Second):
			t.Errorf("external %v: the read is still waiting", external)
		}
		close(f.stall)
	}
}

// A Service read with a cluster value or a tenant that is not put on the read is not read for a rule.
func TestEngineRefusesAValueThatIsNotApplied(t *testing.T) {
	for name, edit := range map[string]func(*cluster.Info){
		"value":  func(i *cluster.Info) { i.PrometheusClusterLabel = "prod-eu" },
		"tenant": func(i *cluster.Info) { i.PrometheusTenant = "team-a" },
		"a found Service": func(i *cluster.Info) {
			i.PrometheusService, i.PrometheusClusterLabel = "", "prod-eu"
		},
	} {
		s, f, ctx := engineService(t, false, edit)
		f.services = engineServices
		if name == "a found Service" {
			t.Setenv("PROMETHEUS_DISCOVER", "true")
		}
		_, err := s.EngineQuery(ctx, engineOwner, "", `up{cluster="other"}`, time.Now(), 0)
		if !errors.Is(err, ErrEngineNoStore) || !errors.Is(err, ErrPrometheusServiceValue) {
			t.Errorf("%s: %v", name, err)
		}
		if _, err := s.EngineStore(ctx, ""); !errors.Is(err, ErrEngineNoStore) {
			t.Errorf("%s store: %v", name, err)
		}
		for _, c := range f.api {
			if c.user == "kubeast:alert-engine" {
				t.Errorf("%s: sent %+v", name, c)
			}
		}
	}
}

func TestEngineAnswerCaps(t *testing.T) {
	// the big answer below is made from the constant, so the size itself is held here
	if EngineAnswerMaxBytes != 2<<20 {
		t.Fatalf("an answer of %d bytes is taken", EngineAnswerMaxBytes)
	}
	series := func(n int) string {
		rows := strings.Repeat(`{"metric":{"pod":"a"},"value":[1,"2"]},`, n)
		return `{"status":"success","data":{"resultType":"vector","result":[` + strings.TrimSuffix(rows, ",") + `]}}`
	}
	big := `{"status":"success","pad":"` + strings.Repeat("x", EngineAnswerMaxBytes) + `","data":{"resultType":"vector","result":[]}}`
	for _, external := range []bool{false, true} {
		s, f, ctx := engineService(t, external, nil)
		for _, c := range []struct {
			name      string
			answer    string
			max, rows int
			err       error
		}{
			{"at the most", series(2), 2, 2, nil},
			{"past the most", series(3), 2, 0, ErrEngineTooLarge},
			{"the default", series(EngineQueryMaxSeries), 0, EngineQueryMaxSeries, nil},
			{"past the default", series(EngineQueryMaxSeries + 1), 0, 0, ErrEngineTooLarge},
			{"too many bytes", big, 0, 0, ErrEngineTooLarge},
		} {
			f.answer = c.answer
			rows, err := s.EngineQuery(ctx, engineOwner, "", "up", time.Now(), c.max)
			if !errors.Is(err, c.err) || len(rows) != c.rows {
				t.Errorf("external %v, %s: %d series, %v", external, c.name, len(rows), err)
			}
			// it says which limit was met, and how to get under it
			if c.err != nil && (err == nil || !strings.Contains(err.Error(), "sum by") || strings.Contains(err.Error(), "MiB") != (c.name == "too many bytes")) {
				t.Errorf("external %v, %s: %v", external, c.name, err)
			}
		}
	}
}

func TestEngineStoreFences(t *testing.T) {
	// one address two clusters read, and neither names itself in it
	s, f, ctx := engineService(t, true, func(i *cluster.Info) { i.PrometheusClusterLabel = "" },
		cluster.Info{ID: "other", Mode: cluster.ModeExternal, KubeconfigBlob: testKubeconfig})
	if _, err := s.EngineQuery(ctx, engineOwner, "", "up", time.Now(), 0); !errors.Is(err, ErrEngineNoStore) || !errors.Is(err, cluster.ErrSharedStoreNoValue) || f.stored() != 0 {
		t.Errorf("a shared store with no value: %v, %d reads", err, f.stored())
	}

	s, f, ctx = engineService(t, true, nil)
	t.Setenv("PROMETHEUS_ENABLED", "false")
	if _, err := s.EngineQuery(ctx, engineOwner, "", "up", time.Now(), 0); !errors.Is(err, ErrEngineNoStore) || f.stored() != 0 {
		t.Errorf("metrics off: %v, %d reads", err, f.stored())
	}

	// a named store is the one read, not the cluster's default
	s, f, ctx = engineService(t, false, nil)
	t.Setenv("PROMETHEUS_ENABLED", "true")
	store := httptest.NewServer(http.HandlerFunc(f.external))
	t.Cleanup(store.Close)
	b, err := s.For(ctx, engineCluster)
	if err != nil {
		t.Fatal(err)
	}
	b.promStores = promStoresOf(engineCluster, []cluster.Store{{Signal: cluster.SignalMetrics, Name: "central", Kind: "prometheus", URL: store.URL, ClusterValue: "prod-eu"}})
	if _, err := s.EngineQuery(ctx, engineOwner, "central", "up", time.Now(), 0); err != nil || f.stored() != 1 || len(f.api) != 0 {
		t.Errorf("a named store: %v, %d reads of it, %d of the cluster", err, f.stored(), len(f.api))
	}
}

const engineServices = `{"kind":"ServiceList","apiVersion":"v1","items":[{"metadata":{"name":"prometheus","namespace":"monitoring"},"spec":{"ports":[{"port":9090}]}}]}`

// With the search for a cluster's Prometheus on, the search goes as kubeast:cache and reads Services and their health
// alone; what goes as the engine is as without it.
func TestEngineSearchGoesAsKubeastCache(t *testing.T) {
	installNamespaceWas := installNamespace
	installNamespace = "kubeast"
	t.Cleanup(func() { installNamespace = installNamespaceWas })
	s, f, ctx := engineService(t, false, func(i *cluster.Info) { i.PrometheusService = "" })
	f.services = engineServices
	t.Setenv("PROMETHEUS_DISCOVER", "true")
	if _, err := s.EngineQuery(ctx, engineOwner, "", "up", time.Now(), 0); err != nil {
		t.Fatal(err)
	}
	sent := map[string]int{}
	for _, c := range f.api {
		switch {
		case c.method != http.MethodGet:
			t.Errorf("sent %+v", c)
		case c.user == "kubeast:alert-engine" && strings.HasSuffix(c.path, "/proxy/api/v1/query"):
			sent["engine query"]++
		case c.user == "kubeast:cache" && strings.HasSuffix(c.path, "/services"):
			sent["cache services"]++
		case c.user == "kubeast:cache" && strings.HasSuffix(c.path, "/proxy/-/healthy"):
			sent["cache health"]++
		case c.user == "kubeast:cache" && c.path == "/api/v1/namespaces/kube-system":
			sent["cache kube-system"]++
		default:
			t.Errorf("sent %+v", c)
		}
	}
	if sent["engine query"] != 1 || sent["cache services"] == 0 || sent["cache health"] == 0 {
		t.Errorf("sent %v", sent)
	}
}

// Only the engine's package makes the identity, and only main says the process is the engine.
func TestOnlyTheEngineActsAsTheEngine(t *testing.T) {
	root := filepath.Join("..", "..", "..")
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		src, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		at := filepath.ToSlash(strings.TrimPrefix(path, root+string(filepath.Separator)))
		if at == "pkg/auth/alert_engine.go" {
			return nil
		}
		if strings.Contains(string(src), "WithAlertEngine(") && !strings.HasPrefix(at, "k8s-service-go/internal/alertengine/") {
			t.Errorf("%s makes the alert engine's identity", at)
		}
		// the name itself, outside the transport and the check of a token
		if strings.Contains(string(src), "SystemAlertEngine") && at != "pkg/auth/impersonation.go" && at != "pkg/auth/jwt.go" &&
			at != "k8s-service-go/internal/k8s/engine_read.go" {
			t.Errorf("%s names the alert engine's identity", at)
		}
		if strings.Contains(string(src), "SetAlertEngineProcess(") && !strings.HasPrefix(at, "k8s-service-go/cmd/server/") {
			t.Errorf("%s marks its process as the alert engine", at)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// eventsOf answers the pages of pages*perPage events, each with a message of size bytes.
func eventsOf(pages, perPage, size int) func(http.ResponseWriter, *http.Request) {
	message := strings.Repeat("x", size)
	return func(w http.ResponseWriter, r *http.Request) {
		page, _ := strconv.Atoi(r.URL.Query().Get("continue"))
		next := ""
		if page+1 < pages {
			next = strconv.Itoa(page + 1)
		}
		fmt.Fprintf(w, `{"kind":"EventList","apiVersion":"v1","metadata":{"continue":%q},"items":[`, next)
		for i := range perPage {
			if i > 0 {
				io.WriteString(w, ",")
			}
			fmt.Fprintf(w, `{"metadata":{"name":"e%d-%d"},"type":"Warning","message":"`, page, i)
			io.WriteString(w, message)
			io.WriteString(w, `"}`)
		}
		io.WriteString(w, "]}")
	}
}

// Events have no size of their own: a page past the cap fails the read, and a read of many large ones holds one event
// at a time and what keep holds of them.
func TestEngineWarningEventsAreBoundedInBytes(t *testing.T) {
	s, f, ctx := engineService(t, false, nil)

	// 500 events of 100 KiB are a page of 49 MiB
	f.eventPages = eventsOf(10, 500, 100<<10)
	if _, _, err := warningEvents(s, ctx, 5000); !errors.Is(err, ErrEngineTooLarge) {
		t.Fatalf("a page past the cap: %v", err)
	}

	// 5000 of 60 KiB are 293 MiB in pages under the cap
	f.eventPages = eventsOf(10, 500, 60<<10)
	heap := func() uint64 {
		runtime.GC()
		var m runtime.MemStats
		runtime.ReadMemStats(&m)
		return m.HeapAlloc
	}
	before, most, n := heap(), int64(0), 0
	complete, err := s.EngineWarningEvents(ctx, 5000, func(*corev1.Event) {
		if n++; n%250 == 0 {
			most = max(most, int64(heap())-int64(before))
		}
	})
	if err != nil || !complete || n != 5000 {
		t.Fatal(n, complete, err)
	}
	t.Logf("the heap held %d KiB at most", most>>10)
	if most > 16<<20 {
		t.Fatalf("%d MiB held", most>>20)
	}
}

func TestAPagePastTheCapNamesTheNamespace(t *testing.T) {
	event := func(ns string, bytes int) string {
		return `{"metadata":{"name":"a","namespace":"` + ns + `"},"message":"` + strings.Repeat("x", bytes) + `"}`
	}
	body := `{"items":[` + event("quiet", 10) + `,` + event("loud", 2000) + `,` + event("quiet", 3000) + `]}`
	_, err := readEventPage(strings.NewReader(body), 4000, func(*corev1.Event) error { return nil })
	if !errors.Is(err, ErrEngineTooLarge) || !strings.Contains(err.Error(), "namespace loud") {
		t.Fatal(err)
	}
}

// An answer that is not a whole list is no list.
func TestAPartOfAnEventListIsAnError(t *testing.T) {
	for _, body := range []string{`{"kind":"Status"}`, `{"items":[{"metadata":{"name":"a"}}`, `{"items":[{"metadata":{"name":"a"}}]`, `[]`, ``} {
		if _, err := readEventPage(strings.NewReader(body), 1<<20, func(*corev1.Event) error { return nil }); err == nil {
			t.Errorf("%q was read", body)
		}
	}
	for _, body := range []string{`{"items":[]}`, `{"items":null,"metadata":{}}`} {
		if _, err := readEventPage(strings.NewReader(body), 1<<20, func(*corev1.Event) error { return nil }); err != nil {
			t.Errorf("%q: %v", body, err)
		}
	}
}

// A save of an event rule asks for one event of every namespace, as the person.
func TestCheckWarningEventsRead(t *testing.T) {
	s, f, _ := engineService(t, false, nil)
	person := auth.WithPayload(cluster.WithID(context.Background(), engineCluster), auth.TokenPayload{UserID: "u1", Email: "u@example.com"})
	auth.SetAlertEngineProcess(false) // a save is served by the pod that answers people, not by the engine
	if err := s.CheckWarningEventsRead(person); err != nil {
		t.Fatal(err)
	}
	if len(f.api) != 1 || f.api[0].path != "/api/v1/events" || f.api[0].query.Get("limit") != "1" || f.api[0].query.Get("fieldSelector") != "type=Warning" || f.api[0].user == "kubeast:alert-engine" {
		t.Fatalf("sent %+v", f.api)
	}
	f.eventPages = func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403,"message":"events is forbidden"}`)
	}
	if err := s.CheckWarningEventsRead(person); !apierrors.IsForbidden(err) {
		t.Fatalf("refused: %v", err)
	}
}
