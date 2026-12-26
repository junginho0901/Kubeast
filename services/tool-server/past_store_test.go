package main

import (
	"net/http"
	"strings"
	"testing"
)

// The past-time reads are worded for the log store of this cluster, not the installation's.
func TestPastHintsSpeakTheClustersLogStore(t *testing.T) {
	t.Setenv("AI_PAST_HINTS", "true")
	t.Setenv("LOG_SEARCH_BACKEND", "loki")
	fakeK8sService(t, func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "/cluster/features") {
			return 200, `{"logSearch":{"enabled":true,"backend":"victorialogs"}}`
		}
		return 200, `{"items":[],"total":0}`
	})
	out, err := handleGetEvents(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
	if err != nil || !strings.Contains(out, "k8s.namespace.name") || strings.Contains(out, "k8s_namespace_name") {
		t.Fatalf("%s %v", out, err)
	}
}
