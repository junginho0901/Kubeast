package main

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// A k8s-service that cannot be reached answers every store tool with that failure, never with a count of nothing, and
// the text holds no address.
func TestStoreToolsAnswerAnUnreachedServiceWithTheFailure(t *testing.T) {
	cases := []struct {
		name string
		call func(context.Context, map[string]interface{}, http.Header) (string, error)
		args map[string]interface{}
	}{
		{"loki_query", handleLokiQuery, map[string]interface{}{"logql": `{app="web"}`}},
		{"loki_labels", handleLokiLabels, map[string]interface{}{}},
		{"loki_patterns", handleLokiPatterns, map[string]interface{}{"selector": `{app="web"}`}},
		{"prometheus_metrics", handlePrometheusMetrics, map[string]interface{}{}},
		{"prometheus_labels", handlePrometheusLabels, map[string]interface{}{"label": "job"}},
		{"prometheus_rules", handlePrometheusRules, map[string]interface{}{}},
		{"prometheus_targets", handlePrometheusTargets, map[string]interface{}{}},
		{"traces_search", handleTracesSearch, map[string]interface{}{"traceql": `{ status = error }`}},
		{"traces_get", handleTracesGet, map[string]interface{}{"trace_id": "abc123"}},
		{"traces_tags", handleTracesTags, map[string]interface{}{}},
		{"traces_metrics", handleTracesMetrics, map[string]interface{}{"traceql": `{ status = error } | rate()`}},
		{"traces_compare", handleTracesCompare, map[string]interface{}{"traceql": `{ status = error }`}},
	}
	breaks := map[string]func(*testing.T) string{
		"refused": func(t *testing.T) string {
			srv := httptest.NewServer(http.NotFoundHandler())
			url := srv.URL
			srv.Close()
			return url
		},
		"cut mid-reply": func(t *testing.T) string {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Length", "1000")
				_, _ = w.Write([]byte(`{"x":`))
				conn, _, _ := w.(http.Hijacker).Hijack()
				_ = conn.(*net.TCPConn).SetLinger(0)
				_ = conn.Close()
			}))
			t.Cleanup(srv.Close)
			return srv.URL
		},
	}
	for how, start := range breaks {
		for _, c := range cases {
			t.Run(how+"/"+c.name, func(t *testing.T) {
				url := start(t)
				orig := k8sServiceURL
				k8sServiceURL = url
				defer func() { k8sServiceURL = orig }()
				out, err := c.call(ctxFor("c1"), c.args, bearer())
				if err == nil {
					t.Fatalf("an unreached k8s-service answered %q", out)
				}
				host := strings.TrimPrefix(url, "http://")
				if strings.Contains(err.Error(), host) || strings.Contains(err.Error(), "127.0.0.1") || strings.Contains(err.Error(), "http://") {
					t.Errorf("the failure carries an address: %q", err)
				}
				if !strings.Contains(err.Error(), "k8s-service /") {
					t.Errorf("the failure does not say which call failed: %q", err)
				}
			})
		}
	}
}

// The calls to auth-service, ai-service and the kubeconfig fetch word a refused connection as the k8s-service calls do:
// the text holds no address.
func TestPeerCallsWordAnUnreachedServiceWithoutAnAddress(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	url := srv.URL
	srv.Close()
	origK8s, origAuth, origAI := k8sServiceURL, authServiceURL, aiServiceURL
	k8sServiceURL, authServiceURL, aiServiceURL = url, url, url
	defer func() { k8sServiceURL, authServiceURL, aiServiceURL = origK8s, origAuth, origAI }()
	_, _, _, authErr := authServiceReadAt(context.Background(), bearer(), "/x", nil)
	_, _, aiErr := aiServiceDo(context.Background(), bearer(), http.MethodGet, "/x", nil)
	_, _, _, kcErr := fetchClusterKubeconfig(context.Background(), "c1", bearer())
	// a kubeconfig reply that breaks off while it is read
	cut := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", "1000")
		_, _ = w.Write([]byte(`{"kubeconfig":`))
		conn, _, _ := w.(http.Hijacker).Hijack()
		_ = conn.(*net.TCPConn).SetLinger(0)
		_ = conn.Close()
	}))
	defer cut.Close()
	k8sServiceURL = cut.URL
	_, _, _, kcCutErr := fetchClusterKubeconfig(context.Background(), "c1", bearer())
	k8sServiceURL = url
	for name, err := range map[string]error{"auth-service": authErr, "ai-service": aiErr, "k8s-service kubeconfig fetch": kcErr, "k8s-service kubeconfig fetch for": kcCutErr} {
		if err == nil {
			t.Fatalf("%s: no error", name)
		}
		host := strings.TrimPrefix(url, "http://")
		if strings.Contains(err.Error(), host) || strings.Contains(err.Error(), strings.TrimPrefix(cut.URL, "http://")) || strings.Contains(err.Error(), "127.0.0.1") || strings.Contains(err.Error(), "http://") || !strings.Contains(err.Error(), name) {
			t.Errorf("%s: %q", name, err)
		}
	}
}
