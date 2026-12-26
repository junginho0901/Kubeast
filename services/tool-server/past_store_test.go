package main

import (
	"net/http"
	"strings"
	"testing"
)

// The past-time reads of an event answer name no field of either kind of log store, so a cluster whose store is of
// another kind than the installation's is not sent the installation's names.
func TestPastHintsNameNoFieldOfOneLogStore(t *testing.T) {
	t.Setenv("AI_PAST_HINTS", "true")
	for install, own := range map[string]string{"loki": "victorialogs", "victorialogs": "loki"} {
		t.Setenv("LOG_SEARCH_BACKEND", install)
		fakeK8sService(t, func(r *http.Request) (int, string) {
			if strings.HasSuffix(r.URL.Path, "/cluster/features") {
				return 200, `{"logSearch":{"enabled":true,"backend":"` + own + `"}}`
			}
			return 200, `{"items":[],"total":0}`
		})
		out, err := handleGetEvents(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
		if err != nil || !strings.Contains(out, "namespace label") || strings.Contains(out, "k8s_namespace_name") ||
			strings.Contains(out, "k8s.namespace.name") || strings.Contains(out, "(?i)") {
			t.Errorf("%s: %s %v", install, out, err)
		}
	}
}
