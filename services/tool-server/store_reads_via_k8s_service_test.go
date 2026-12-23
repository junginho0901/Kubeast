package main

import (
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// The AI tools read metrics, logs, traces and profiles only through k8s-service, whose reads refuse a store shared with
// other clusters when this cluster has no cluster value in it. No source line of tool-server holds a store's address.
func TestToolServerReadsNoStoreAddress(t *testing.T) {
	names := regexp.MustCompile(`PROMETHEUS_URL|LOG_SEARCH_URL|TRACE_STORE_URL|PROFILE_STORE_URL|LOG_SEARCH_CLUSTERS`)
	files, err := filepath.Glob("*.go")
	if err != nil || len(files) == 0 {
		t.Fatalf("no sources: %v", err)
	}
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		if names.Match(src) {
			t.Errorf("%s names a store address: the tools must read through k8s-service", f)
		}
	}
}

// k8s-service answers a read of a shared store without this cluster's value 409; the tool gives the model that reason as
// a result of its own, not an empty answer, and not an error that hides it.
func TestASharedStoreRefusalIsTheModelsResultWithItsReason(t *testing.T) {
	reason := "this store is shared with other clusters and this cluster has no cluster value in it"
	out, ok, err := featureFailure("prometheus", "alt", http.StatusConflict, []byte(`{"detail":"`+reason+`"}`))
	if err != nil || !ok {
		t.Fatalf("ok=%v err=%v", ok, err)
	}
	if !strings.Contains(out, `"conflict"`) || !strings.Contains(out, reason) {
		t.Errorf("the result does not carry the refusal: %s", out)
	}
	// another 409 stays what it was
	if _, ok, err := featureFailure("prometheus", "alt", http.StatusConflict, []byte(`{"detail":"already exists"}`)); ok || err == nil {
		t.Errorf("a 409 that is not this refusal changed: ok=%v err=%v", ok, err)
	}
}
