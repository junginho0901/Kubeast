package traces

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// A trace read by ID through a Service that is not in the cluster says so, not that the trace was not found.
func TestATraceReadThroughAMissingServiceSaysTheServiceIsMissing(t *testing.T) {
	for _, kind := range []string{BackendTempo, BackendVictoriaTraces} {
		s, _, _ := serviceStoreOf(t, kind, "", true)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404,"message":"services \"store\" not found"}`))
		}))
		t.Cleanup(srv.Close)
		s.ProxyClient = func(context.Context) (string, *http.Client, error) { return srv.URL, srv.Client(), nil }
		_, err := s.Trace(context.Background(), Scope{Cluster: "svc"}, "00000000000000000000000000000001", winStart, winEnd)
		if errors.Is(err, ErrNotFound) || err == nil || !strings.Contains(err.Error(), "is not in this cluster") {
			t.Errorf("%s: %v", kind, err)
		}
	}
}
