package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// storeTimeout is a call to a store at a URL that ran out of time, as net/http writes it.
var storeTimeout = &url.Error{Op: "Get", URL: "http://thanos.monitoring.internal:9090/api/v1/query?query=up", Err: context.DeadlineExceeded}

func TestStatusForError(t *testing.T) {
	pods := schema.GroupResource{Resource: "pods"}
	cases := []struct {
		name string
		err  error
		want int
	}{
		{"api not found", apierrors.NewNotFound(pods, "web-1"), http.StatusNotFound},
		{"api not found, wrapped", fmt.Errorf("get pod: %w", apierrors.NewNotFound(pods, "web-1")), http.StatusNotFound},
		{"api forbidden, wrapped", fmt.Errorf("list: %w", apierrors.NewForbidden(pods, "web-1", errors.New("rbac"))), http.StatusForbidden},
		{"api unauthorized", apierrors.NewUnauthorized("token expired"), http.StatusUnauthorized},
		{"api already exists", apierrors.NewAlreadyExists(pods, "web-1"), http.StatusConflict},
		{"api conflict", apierrors.NewConflict(pods, "web-1", errors.New("resourceVersion")), http.StatusConflict},
		{"api invalid", apierrors.NewBadRequest("bad selector"), http.StatusBadRequest},
		{"api server timeout", apierrors.NewServerTimeout(pods, "list", 1), http.StatusServiceUnavailable},
		// Errors without a status (helm, registry, exec) keep the message mapping.
		{"text not found", errors.New("release not found"), http.StatusNotFound},
		{"text forbidden", errors.New("forbidden: no access to cluster x"), http.StatusForbidden},
		{"text unreachable", errors.New("dial tcp: connection refused"), http.StatusServiceUnavailable},
		{"yaml parse", fmt.Errorf("parse YAML: %w", errors.New("yaml: unmarshal errors: line 16: mapping key already defined")), http.StatusBadRequest},
		{"unknown", errors.New("boom"), http.StatusInternalServerError},
		// The metrics store: its own error is not this service's (502), a missing API is 404, a bad selector 400.
		{"metrics store 401", fmt.Errorf("%w: prometheus request failed (status 401): Invalid API key", k8s.ErrPrometheusUpstream), http.StatusBadGateway},
		{"metrics store unreachable", fmt.Errorf("%w: prometheus request failed: dial tcp: connection refused", k8s.ErrPrometheusUpstream), http.StatusBadGateway},
		// A call to the store that ran out of time is a 504, as the other stores' timeouts; the store's own answer naming
		// a timeout stays its error.
		{"metrics store did not answer in time", fmt.Errorf("%w: prometheus request failed: %v", k8s.ErrPrometheusUpstream, storeTimeout), http.StatusGatewayTimeout},
		{"cost store did not answer in time", fmt.Errorf("%w: %w", k8s.ErrCostUpstream, storeTimeout), http.StatusGatewayTimeout},
		{"metrics store answered its own timeout", fmt.Errorf(`%w: prometheus request failed (status 503): {"errorType":"timeout","error":"context deadline exceeded"}`, k8s.ErrPrometheusUpstream), http.StatusBadGateway},
		{"metrics store without rules", fmt.Errorf("%w: /api/v1/rules", k8s.ErrPrometheusNotServed), http.StatusNotFound},
		{"bad selector", fmt.Errorf("%w: sum(up) is an expression", k8s.ErrBadSelector), http.StatusBadRequest},
		{"query a shared store cannot scope", fmt.Errorf("%w: parse error", k8s.ErrBadQuery), http.StatusBadRequest},
		// The caller's own text is a 400 whatever words it holds: a kind named "ForbiddenThing" is not a refusal.
		{"bad input", fmt.Errorf("%w: document 1 (line 1) is text", k8s.ErrBadInput), http.StatusBadRequest},
		{"bad input naming forbidden", fmt.Errorf(`%w: no matches for kind "ForbiddenThing" in version "v1"`, k8s.ErrBadInput), http.StatusBadRequest},
		{"bad input naming not found", fmt.Errorf(`%w: no matches for kind "NotFound" in version "v1"`, k8s.ErrBadInput), http.StatusBadRequest},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := statusForError(tc.err); got != tc.want {
				t.Fatalf("statusForError(%v) = %d, want %d", tc.err, got, tc.want)
			}
		})
	}
}

// A metrics store that did not answer in time (a store at a URL behind which Thanos waits on a store gone) is a 504
// whose detail says so, without the store's address; a refused connection stays a 502 "server unreachable".
func TestAMetricsStoreThatDidNotAnswerInTimeIsA504SayingSo(t *testing.T) {
	h := &Handler{}
	for _, tc := range []struct {
		err    error
		status int
		detail string
	}{
		{fmt.Errorf("%w: prometheus request failed: %v", k8s.ErrPrometheusUpstream, storeTimeout), http.StatusGatewayTimeout, "metrics store error: prometheus request failed: server did not answer in time"},
		{fmt.Errorf("%w: prometheus request failed: %v", k8s.ErrPrometheusUpstream, &url.Error{Op: "Get", URL: storeTimeout.URL, Err: errors.New("dial tcp 10.9.8.7:9090: connect: connection refused")}), http.StatusBadGateway, "metrics store error: prometheus request failed: server unreachable (connection refused)"},
	} {
		w := httptest.NewRecorder()
		h.handleError(w, tc.err)
		var body map[string]string
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if w.Code != tc.status || body["detail"] != tc.detail {
			t.Errorf("%v: %d %q, want %d %q", tc.err, w.Code, body["detail"], tc.status, tc.detail)
		}
	}
}

func TestUninstallConfirmed(t *testing.T) {
	if !uninstallConfirmed("", "web", true) {
		t.Fatal("dry run must not require confirmation")
	}
	if uninstallConfirmed("", "web", false) {
		t.Fatal("missing confirm must be refused")
	}
	if uninstallConfirmed("wrong", "web", false) {
		t.Fatal("mismatched confirm must be refused")
	}
	if !uninstallConfirmed("web", "web", false) {
		t.Fatal("matching confirm must pass")
	}
	if uninstallConfirmed("", "", false) {
		t.Fatal("empty release name must be refused")
	}
}

// A cluster's metrics or cost store that did not answer at all reads as an unreachable cluster, 503, as it did before the
// store's own words were hidden from the caller: the five ways a call ends with no answer.
func TestACallWithNoAnswerFromTheClusterIs503(t *testing.T) {
	for _, words := range []string{
		"dial tcp 10.1.2.3:9090: connect: connection refused",
		"lookup prometheus.monitoring.svc on 10.96.0.10:53: no such host",
		"dial tcp 10.1.2.3:9090: i/o timeout",
		"Get \"http://x\": context deadline exceeded",
		"net/http: TLS handshake timeout",
	} {
		err := fmt.Errorf("prometheus proxy request failed (status 0): %w", errors.New(words))
		if got := statusForError(err); got != http.StatusServiceUnavailable {
			t.Errorf("%q: %d", words, got)
		}
	}
}
