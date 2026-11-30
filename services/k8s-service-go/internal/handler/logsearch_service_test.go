package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/pkg/audit"
)

// serviceStoreFixture is log search on cluster "own", whose store is a Loki Service read through its API server (a
// stand-in that holds each read until release is called, as the test's end does), with one place and a short wait.
func serviceStoreFixture(t *testing.T, allowed bool) (*logSearchFixture, func(), *atomic.Int32) {
	t.Helper()
	gate := make(chan struct{})
	running := &atomic.Int32{}
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		running.Add(1)
		defer running.Add(-1)
		<-gate
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"streams","result":[]}}`))
	}))
	t.Cleanup(api.Close)
	release := sync.OnceFunc(func() { close(gate) })
	t.Cleanup(release)
	s, err := logsearch.New(logsearch.Config{
		Enabled: true, Backend: "loki",
		Labels:       logsearch.Labels{Cluster: "k8s_cluster_name", Namespace: "k8s_namespace_name", Pod: "k8s_pod_name", Container: "k8s_container_name"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxLines: 100, Timeout: 5 * time.Second, PerUserPerMinute: 20,
		ProxyConcurrency: 1, ProxyQueue: 50 * time.Millisecond, LogQLEnabled: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	svc := logsearch.ServiceRef{Namespace: "loki", Name: "loki", Port: 3100}
	s.OwnStore = func(_ context.Context, id string) *logsearch.Store {
		if id == "own" {
			return &logsearch.Store{Service: &svc}
		}
		return nil
	}
	s.OwnStoreClusters = func(context.Context) []string { return []string{"own"} }
	s.ProxyClient = func(context.Context) (string, *http.Client, error) { return api.URL, api.Client(), nil }
	s.ProxyAllowed = func(context.Context, string, string) (bool, error) { return allowed, nil }
	f := &logSearchFixture{store: &memAudit{}}
	f.h = &Handler{auditStore: f.store}
	f.h.SetLogSearch(s)
	f.h.logSearchCanI = func(context.Context, string) (bool, error) { return true, nil }
	return f, release, running
}

// A read of a store Service whose cluster had no free place for the whole wait is a 503 that says when to ask again,
// and a failed row of its action, on the structured search, the screen's LogQL and the AI's LogQL alike.
func TestLogSearchOnABusyStoreServiceIs503WithRetryAfter(t *testing.T) {
	f, release, running := serviceStoreFixture(t, true)
	held := make(chan error, 1)
	go func() {
		_, err := f.h.logSearch.Search(context.Background(), logsearch.Request{Cluster: "own", Namespace: "apps", Start: time.Now().Add(-time.Hour), End: time.Now(), Limit: 10})
		held <- err
	}()
	deadline := time.Now().Add(5 * time.Second)
	for running.Load() != 1 {
		if time.Now().After(deadline) {
			t.Fatal("the read holding the place never reached the API server")
		}
		time.Sleep(5 * time.Millisecond)
	}

	for _, c := range []struct {
		name, action string
		serve        func(http.ResponseWriter, *http.Request)
		target       string
	}{
		{"structured search", "k8s.pod.logs.search", f.h.LogSearchNamespace, "/api/v1/namespaces/apps/logsearch?q=boom&since=30m"},
		{"screen LogQL", "k8s.pod.logs.logql", f.h.LogQLNamespace, logqlTarget("/api/v1/namespaces/apps/logsearch/query", `{app="web"}`, "&since=30m")},
		{"AI LogQL", "k8s.pod.logs.logql", f.h.LogQLSearchNamespace, logqlTarget("/api/v1/namespaces/apps/logsearch/logql", `{app="web"}`, "&since=30m")},
	} {
		w := f.serve(c.serve, logSearchRequestAs(c.target, "own", "apps", podReader))
		if w.Code != http.StatusServiceUnavailable || w.Header().Get("Retry-After") != "1" || !strings.Contains(w.Body.String(), "log store is busy: 1 reads are running through its API server") {
			t.Errorf("%s: %d Retry-After=%q %s", c.name, w.Code, w.Header().Get("Retry-After"), w.Body)
		}
		row, _ := lastAfter(t, f)
		if row.Action != c.action || row.Result != audit.ResultFailure || !strings.Contains(row.Error, "busy") {
			t.Errorf("%s: audit %+v", c.name, row)
		}
	}
	release()
	if err := <-held; err != nil {
		t.Fatal(err)
	}
}

// A store Service the cluster does not let the person read is a 403 naming the Service, with a failed row.
func TestLogSearchOnARefusedStoreServiceIs403(t *testing.T) {
	f, release, running := serviceStoreFixture(t, false)
	release()
	w := f.do(logSearchRequestAs("/api/v1/namespaces/apps/logsearch?q=boom&since=30m", "own", "apps", podReader), "apps")
	if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "the cluster does not let you read the log store's Service (get on services/proxy loki:3100 in loki)") {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	if w.Header().Get("Retry-After") != "" {
		t.Error("a refusal says when to ask again")
	}
	row, _ := lastAfter(t, f)
	if row.Action != "k8s.pod.logs.search" || row.Result != audit.ResultFailure || !strings.Contains(row.Error, "services/proxy loki:3100") {
		t.Fatalf("audit %+v", row)
	}
	if running.Load() != 0 {
		t.Fatal("a refused read reached the API server")
	}
}
