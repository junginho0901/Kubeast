package alerts

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// A store's own failed answer is shown to the person: where the store's nodes are is not part of it.
func TestAFailedStoreAnswerNamesNoAddress(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte("ingester 10.1.2.3:9095 unhealthy; see http://alertmanager-1.monitoring.svc:9093/#/status"))
	}))
	t.Cleanup(srv.Close)
	s, err := New(Config{Enabled: true, URL: srv.URL, ClusterLabel: "cluster", Clusters: map[string]string{"alpha": "eks-alpha"},
		MaxAlerts: 100, Timeout: 5 * time.Second, PerUserPerMinute: 5})
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.List(context.Background(), "alpha", Query{})
	var se *StoreError
	if !errors.As(err, &se) || se.Status != http.StatusInternalServerError {
		t.Fatalf("%v", err)
	}
	if strings.Contains(se.Body, "10.1.2.3") || strings.Contains(se.Body, "monitoring.svc") || !strings.Contains(se.Body, "ingester <address> unhealthy") {
		t.Fatalf("%q", se.Body)
	}
}
