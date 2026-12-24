package handler

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
)

func TestLogSourceFromQueryCarriesAValidNameAndRefusesAnother(t *testing.T) {
	var seen string
	h := LogSourceFromQuery(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = logsearch.SourceName(r.Context())
		w.WriteHeader(http.StatusNoContent)
	}))
	for _, c := range []struct {
		query string
		code  int
		want  string
	}{
		{"", http.StatusNoContent, ""},
		{"?cluster=c", http.StatusNoContent, ""},
		{"?source=vl-main", http.StatusNoContent, "vl-main"},
		{"?source=install", http.StatusNoContent, "install"},
		{"?source=Bad_Name", http.StatusBadRequest, ""},
		{"?source=a--b", http.StatusBadRequest, ""},
	} {
		seen = ""
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/logsearch"+c.query, nil))
		if rec.Code != c.code || seen != c.want {
			t.Errorf("%q: code %d source %q, want %d %q", c.query, rec.Code, seen, c.code, c.want)
		}
	}
}

// `source` is the engine on the Policy Reports routes (Kyverno, Trivy ...), not a store's name: only the log and
// trace reads, the narrowing and the connection check take it as one.
func TestLogSourceFromQueryLeavesTheOtherRoutesSourceAlone(t *testing.T) {
	var seen string
	h := LogSourceFromQuery(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = logsearch.SourceName(r.Context())
		w.WriteHeader(http.StatusNoContent)
	}))
	for _, c := range []struct {
		path string
		code int
		want string
	}{
		{"/api/v1/policyreports/results?source=Kyverno+Policy", http.StatusNoContent, ""},
		{"/api/v1/policyreports/results?source=vl-main", http.StatusNoContent, ""},
		{"/api/v1/networktraffic?source=relay", http.StatusNoContent, ""},
		{"/api/v1/namespaces/web/logsearch?source=Bad_Name", http.StatusBadRequest, ""},
		{"/api/v1/namespaces/web/logsearch/labels?source=audit", http.StatusNoContent, "audit"},
		{"/api/v1/traces/search?source=Bad_Name", http.StatusBadRequest, ""},
		{"/api/v1/traces/trace/abc?source=tempo", http.StatusNoContent, "tempo"},
		{"/api/v1/namespaces/web/anomalies?source=Bad_Name", http.StatusBadRequest, ""},
		{"/api/v1/connection-check?source=Bad_Name", http.StatusBadRequest, ""},
		// a namespace named like one of those routes is a namespace
		{"/api/v1/namespaces/traces-x/pods?source=Bad_Name", http.StatusNoContent, ""},
		{"/api/v1/namespaces/logsearch/pods?source=Bad_Name", http.StatusNoContent, ""},
		{"/api/v1/namespaces/traces/traces/search?source=tempo", http.StatusNoContent, "tempo"},
	} {
		seen = ""
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, c.path, nil))
		if rec.Code != c.code || seen != c.want {
			t.Errorf("%s: code %d source %q, want %d %q", c.path, rec.Code, seen, c.code, c.want)
		}
	}
}

func TestAReadsSourceIsPartOfItsFoldKey(t *testing.T) {
	a := logRead{person: "p", cluster: "c", route: "r", query: "q"}
	b := a
	b.source = "audit"
	now := time.Now()
	if a.key(now, 0, "200") == b.key(now, 0, "200") {
		t.Fatal("reads of two stores must not fold into one row")
	}
}
