package logsearch

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A features.logSearch.proxy.queueSeconds of 0 is read as DefaultProxyQueue here, and the chart's store wait check counts it
// as the same number, which it writes once as a named template; they must be one number or the check misses a long wait.
func TestTheChartCountsAQueueOfZeroAsTheDefaultWaitForAPlace(t *testing.T) {
	helpers, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "helm", "kubeast", "templates", "_helpers.tpl"))
	if err != nil {
		t.Fatalf("the chart is not in this checkout, so the default wait is held to nothing: %v", err)
	}
	want := fmt.Sprintf("define \"kubeast.logSearchDefaultQueueSeconds\" -}}%d{{- end -}}", int(DefaultProxyQueue.Seconds()))
	if !strings.Contains(string(helpers), want) {
		t.Fatalf("_helpers.tpl lacks %q: the chart's default wait and DefaultProxyQueue differ", want)
	}
}
