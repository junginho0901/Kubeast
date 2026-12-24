package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The permission is checked before the kept answer: after a person who may read the store has read it, one who may not
// is refused it, on an external store and on a Service read through the API server's proxy.
func TestPrometheusTSDBStatus_TheKeptAnswerIsNotGivenWithoutThePermission(t *testing.T) {
	tsdbMu.Lock()
	tsdbKept = map[string]tsdbEntry{}
	tsdbMu.Unlock()
	reader := auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"*": {"resource.*.read"}}}
	unbound := auth.TokenPayload{UserID: "u2", Perms: auth.PermissionMatrix{"*": {"resource.objects.read"}}}
	// these services have a default bundle and no registry: the person, and no cluster
	asCaller := func(p auth.TokenPayload) context.Context { return auth.WithPayload(context.Background(), p) }

	f := &fakeStore{paths: map[string]string{"/api/v1/status/tsdb": tsdbBody}}
	ext := storeService(t, f, "")
	if status, _, err := ext.PrometheusTSDBStatus(asCaller(reader)); err != nil || status == nil {
		t.Fatalf("the reader: %+v %v", status, err)
	}
	if status, _, err := ext.PrometheusTSDBStatus(asCaller(unbound)); !apierrors.IsForbidden(err) || status != nil {
		t.Fatalf("external store: a person without resource.pod.read was answered %+v %v", status, err)
	}

	// the API server refuses the second identity; the first one's kept answer must not stand in for that
	refuse := false
	proxy := proxyAnswering(t, func() (int, string) {
		if refuse {
			return 403, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403}`
		}
		return 200, `{"status":"success","data":` + tsdbBody + `}`
	})
	if status, _, err := proxy.PrometheusTSDBStatus(asCaller(reader)); err != nil || status == nil {
		t.Fatalf("the reader through the proxy: %+v %v", status, err)
	}
	refuse = true
	if status, _, err := proxy.PrometheusTSDBStatus(asCaller(unbound)); !apierrors.IsForbidden(err) || status != nil {
		t.Fatalf("proxy: a person the API server refuses was answered %+v %v", status, err)
	}
	if status, _, err := proxy.PrometheusTSDBStatus(asCaller(reader)); err != nil || status == nil {
		t.Fatalf("the reader's own answer is still kept: %+v %v", status, err)
	}
}

// proxyAnswering is a Service whose Prometheus is read through an API server that answers what answer says.
func proxyAnswering(t *testing.T, answer func() (int, string)) *Service {
	t.Helper()
	t.Setenv("PROMETHEUS_ENABLED", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		code, body := answer()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(code)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{promQ: newPromQueryCache(0)}
	s.defaultBundle.Store(&clientBundle{clientset: cs, prom: &promCache{}, promSvc: &promServiceInfo{Namespace: "monitoring", Name: "prometheus", Port: 9}})
	return s
}

const tsdbBody = `{"headStats":{"numSeries":120000,"numLabelPairs":900,"chunkCount":1},
	"seriesCountByMetricName":[{"name":"http_requests_total","value":50000},{"name":"up","value":300}],
	"labelValueCountByLabelName":[{"name":"pod","value":4000}],
	"memoryInBytesByLabelName":[{"name":"pod","value":1048576}],
	"seriesCountByLabelValuePair":[{"name":"job=api","value":10}]}`

func TestPrometheusTSDBStatus_OnlyAStoreOfItsOwnAndOneReadInFiveMinutes(t *testing.T) {
	tsdbMu.Lock()
	tsdbKept = map[string]tsdbEntry{}
	tsdbMu.Unlock()
	f := &fakeStore{paths: map[string]string{"/api/v1/status/tsdb": tsdbBody}}
	own := storeService(t, f, "")
	status, shared, err := own.PrometheusTSDBStatus(context.Background())
	if err != nil || shared || status == nil || status.Series == nil || *status.Series != 120000 || status.SeriesByMetric[0].Name != "http_requests_total" || status.MemoryByLabelName[0].Value != 1048576 {
		t.Fatalf("own store = %+v shared %v %v", status, shared, err)
	}
	if f.last("/api/v1/status/tsdb").Get("limit") != "10" {
		t.Fatalf("asks for ten: %v", f.last("/api/v1/status/tsdb"))
	}
	n := len(f.reqs)
	if _, _, err := own.PrometheusTSDBStatus(context.Background()); err != nil || len(f.reqs) != n {
		t.Fatalf("a second read within five minutes asks nothing: %d -> %d %v", n, len(f.reqs), err)
	}
	tsdbMu.Lock()
	saved := tsdbClock
	tsdbClock = func() time.Time { return time.Now().Add(6 * time.Minute) }
	tsdbMu.Unlock()
	defer func() { tsdbMu.Lock(); tsdbClock = saved; tsdbMu.Unlock() }()
	if _, _, err := own.PrometheusTSDBStatus(context.Background()); err != nil || len(f.reqs) != n+1 {
		t.Fatalf("after five minutes it asks again: %d %v", len(f.reqs), err)
	}

	g := &fakeStore{paths: map[string]string{"/api/v1/status/tsdb": tsdbBody}}
	sharedSvc := storeService(t, g, "alpha")
	status, shared, err = sharedSvc.PrometheusTSDBStatus(context.Background())
	if err != nil || !shared || status != nil || len(g.reqs) != 0 {
		t.Fatalf("a shared store shows other clusters' names, so nothing is read: %+v %v %v %d", status, shared, err, len(g.reqs))
	}
}
