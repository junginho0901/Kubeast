package handler

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
)

// The trace store's row is "No answer" for a store that fails, not for one that does not serve the read.
func TestConnectionCheck_TraceRowSaysWhetherTheStoreAnswered(t *testing.T) {
	for status, unanswered := range map[int]bool{http.StatusNotFound: false, http.StatusInternalServerError: true} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(status) }))
		t.Cleanup(srv.Close)
		s, err := traces.New(traces.Config{
			Enabled: true, URL: srv.URL, ClusterAttribute: "k8s.cluster.name", NamespaceAttribute: "k8s.namespace.name",
			Clusters:     map[string]string{"c": "kubeast"},
			DefaultRange: time.Hour, MaxRange: 72 * time.Hour, MaxTraces: 20, Timeout: 2 * time.Second, PerUserPerMinute: 1000,
		})
		if err != nil {
			t.Fatal(err)
		}
		h, _ := connectionCheckHandler(t, &fakeAPI{})
		h.SetTraceStore(s)
		if row := checkRow(pressCheck(t, h), "trace_store"); row.Unanswered != unanswered {
			t.Errorf("%d: %+v", status, row)
		}
	}
}
