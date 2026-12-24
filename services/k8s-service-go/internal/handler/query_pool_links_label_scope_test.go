package handler

import (
	"net/http"
	"strings"
	"testing"
)

// The label names a span's log link (3) is checked against, for a grant limited to namespaces with namespaceScope on,
// are read over that grant's namespaces as the console's own label read of the same person is, and kept for that
// namespace set.
func TestTheLinksLabelNamesOfALimitedGrantAreReadOverItsNamespaces(t *testing.T) {
	f, pool, loki := newLinkPool(t, `{"mode":"auto"}`, true)
	if w := poolLog(pool.LogLabels, "/api/v1/logsearch/labels?since=1h", logsHeldToAppsWeb); w.Code != http.StatusOK {
		t.Fatalf("console labels: %d %s", w.Code, w.Body)
	}
	console := f.queries[len(f.queries)-1]
	a := askLink(t, pool, spanQuery("spanToLogs", "apps", "web-1"), logsHeldToAppsWeb)
	if !a.Link.Logs.On || loki.labels.Load() != 2 {
		t.Fatalf("link %+v, label reads %d", a.Link.Logs, loki.labels.Load())
	}
	link := f.queries[len(f.queries)-1]
	if !strings.Contains(console, "apps") {
		t.Fatalf("the console's label read is not held to the grant: %s", console)
	}
	if !strings.Contains(link, "apps") || !strings.Contains(link, "web") || strings.Contains(link, `=~".+"`) {
		t.Fatalf("the link's label read of a grant held to apps and web reads the whole cluster: %s (the console's: %s)", link, console)
	}
}
