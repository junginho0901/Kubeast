package k8s

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The chart writes the longest store timeout once, as a named template, and its default and its refusal read that one
// number; it has to be the ceiling this package computes, or the chart takes a value the server then cuts, or refuses one
// the server would take.
func TestTheChartsStoreTimeoutCeilingIsTheOneThisPackageComputes(t *testing.T) {
	root := filepath.Join("..", "..", "..", "..", "helm", "kubeast")
	helpers, err := os.ReadFile(filepath.Join(root, "templates", "_helpers.tpl"))
	if err != nil {
		t.Fatalf("the chart is not in this checkout, so the ceiling is held to nothing: %v", err)
	}
	want := fmt.Sprintf("define \"kubeast.queryPoolStoreTimeoutCeiling\" -}}%d{{- end -}}", int(StoreTimeoutCeiling().Seconds()))
	if !strings.Contains(string(helpers), want) {
		t.Fatalf("_helpers.tpl lacks %q: the chart's ceiling and StoreTimeoutCeiling() differ", want)
	}
	values, err := os.ReadFile(filepath.Join(root, "values.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(values), fmt.Sprintf("storeTimeoutSeconds: %d\n", int(StoreTimeoutCeiling().Seconds()))) {
		t.Fatalf("values.yaml's storeTimeoutSeconds is not %d", int(StoreTimeoutCeiling().Seconds()))
	}
}
