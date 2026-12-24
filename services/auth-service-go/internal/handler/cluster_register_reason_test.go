package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"unicode/utf8"
)

// The failure a command-line tool reads is cut at a byte limit, between characters and never inside one.
func TestRegisterCode_LongFailureIsCutBetweenCharacters(t *testing.T) {
	var lead string
	k8s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"detail":"` + lead + strings.Repeat("\uac00", 400) + `"}`))
	}))
	t.Cleanup(k8s.Close)
	c := newCodeHarness(t, true)
	c.h.cfg.K8sServiceURL = k8s.URL
	// zero, one and two bytes before the three-byte characters: each way the limit can fall among them
	for i, name := range []string{"a", "b", "c"} {
		lead = strings.Repeat("x", i)
		id, code := c.create(creator, name)
		if w := c.put(code, goodKubeconfig); w.Code != http.StatusOK {
			t.Fatalf("put: %d", w.Code)
		}
		if w := c.register(creator, registerBody(code, name)); w.Code != http.StatusBadRequest {
			t.Fatalf("register: %d %s", w.Code, w.Body.String())
		}
		row, _ := c.codes.ByID(context.Background(), id)
		if !utf8.ValidString(row.Failure) || len(row.Failure) > maxStoredFailure || len(row.Failure) < maxStoredFailure-3 {
			t.Fatalf("failure of %d bytes, valid=%v: %q", len(row.Failure), utf8.ValidString(row.Failure), row.Failure)
		}
	}
}
