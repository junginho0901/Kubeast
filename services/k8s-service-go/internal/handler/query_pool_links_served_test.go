package handler

import (
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/signallinks"
)

// A grant limited to namespaces on a pool whose namespaceScope is off (the default) is refused the pool's trace reads, so
// the pod's Traces link (7) is off for it and says why, as the log link (3) of the same person does, and never opens a
// read the pool refuses.
func TestATraceLinkIsOnlyOnWhereItsReadIsServed(t *testing.T) {
	links, err := signallinks.Parse(`{"mode":"auto"}`)
	if err != nil {
		t.Fatal(err)
	}
	f, pool := newPoolTraces(t, poolTempo{}, QueryPoolOptions{SignalLinks: links, NamespaceScope: false})
	tr := askLink(t, pool, "/api/v1/logsearch/status?link=podToTraces&namespace=apps&pod=web-1&service=web", logsHeldToAppsWeb).Link.Traces
	if tr.On || !strings.Contains(tr.Reason, "namespaceScope") {
		t.Fatalf("the link is on or gives no reason for a grant limited to namespaces with namespaceScope off: %+v", tr)
	}
	w := poolTraceRead(pool.TraceSearch, "/api/v1/traces/search?since=1h&q="+url.QueryEscape(`{resource.service.name = "web"}`), logsHeldToAppsWeb)
	if w.Code != http.StatusForbidden {
		t.Fatalf("the read the link would open is %d, want the refusal the link says: %s (store requests %d)", w.Code, strings.TrimSpace(w.Body.String()), len(f.requests))
	}
}
