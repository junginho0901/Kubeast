package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
)

// A VictoriaLogs store that did not run the query is the caller's to fix: 400, as the structured reads answer it.
func TestLogQLOnAVictoriaLogsClusterAnswers400WhenTheStoreDidNotRunIt(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte("cannot parse query"))
	}))
	t.Cleanup(srv.Close)
	s, err := logsearch.New(logsearch.Config{
		Enabled: true, Backend: "victorialogs", URL: srv.URL, LogQLEnabled: true,
		Labels:       logsearch.Labels{Cluster: "k8s.cluster.name", Namespace: "k8s.namespace.name", Pod: "k8s.pod.name", Container: "k8s.container.name"},
		Clusters:     map[string]string{"self": "kubeast"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxLines: 100, Timeout: time.Second, PerUserPerMinute: 5,
	})
	if err != nil {
		t.Fatal(err)
	}
	f := &logSearchFixture{store: &memAudit{}}
	f.h = &Handler{auditStore: f.store}
	f.h.SetLogSearch(s)
	f.h.logSearchCanI = func(_ context.Context, _ string) (bool, error) { return true, nil }
	w := f.logql(logSearchRequestAs(logqlTarget("/api/v1/namespaces/apps/logsearch/query", `{app="web"} | nonsense`, "&since=30m"), "self", "apps", logqlUser), "apps")
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "VictoriaLogs could not run the LogsQL") {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
}
