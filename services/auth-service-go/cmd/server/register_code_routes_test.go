package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// The three routes the command-line tool calls know a request by its code: a token added to a request changes neither
// the status nor the answer, so no token opens anything there, and a request with no code is the same refusal whoever
// sends it.
func TestRegisterCodeRoutesAnswerAlikeWithAndWithoutAToken(t *testing.T) {
	served, api, _ := fieldsAuthAPI(t)
	tokens := map[string]string{"none": "", "a person": api.sessionToken(), "a global admin": api.grantor([]string{"*"})}
	body := `{"kubeconfig_base64":"YXBpVmVyc2lvbjogdjE="}`
	for _, route := range [][2]string{
		{http.MethodGet, "/api/v1/clusters/register-code/target-rbac?part=rbac"},
		{http.MethodGet, "/api/v1/clusters/register-code/status"},
		{http.MethodPut, "/api/v1/clusters/register-code/credential"},
	} {
		var first string
		for who, token := range tokens {
			req := httptest.NewRequest(route[0], route[1], strings.NewReader(body))
			if token != "" {
				req.Header.Set("Authorization", "Bearer "+token)
			}
			req.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			served.ServeHTTP(w, req)
			got := w.Body.String()
			if w.Code != http.StatusNotFound || !strings.Contains(got, "Unknown code") {
				t.Errorf("%s %s with %s: %d %s, want 404 Unknown code", route[0], route[1], who, w.Code, got)
			}
			if first == "" {
				first = got
			} else if got != first {
				t.Errorf("%s %s: the answer differs with %s: %s vs %s", route[0], route[1], who, got, first)
			}
		}
	}
}
