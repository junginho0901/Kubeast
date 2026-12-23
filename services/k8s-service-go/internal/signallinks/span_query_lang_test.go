package signallinks

import (
	"strings"
	"testing"
)

const writtenLogsQuery = `{"mode":"manual","manual":{"logs":{"tags":[{"key":"k8s.namespace.name","value":"k8s_namespace_name"},{"key":"service.name","value":"service_name"}],` +
	`"query":"{${__tags}} |= \"${__span.name}\""}}}`

// A query written by hand is in the language of the installation's log store: on a deployment of VictoriaLogs the
// ${__tags} are LogsQL's quoted names and the link names its store.
func TestAWrittenLogsQueryTakesTheInstallationsLanguage(t *testing.T) {
	c := mustParse(t, writtenLogsQuery)
	vl := console
	vl.LogsQL, vl.QueryLogsQL = true, true
	l := c.SpanToLogs("self", vl, allStores, checkout, Checks{LogLabels: storeLabels}).Logs
	want := `{"k8s_namespace_name"="shop", "service_name"="checkout"} |= "` + checkout.Name + `"`
	if !l.On || l.Query != want || l.Store != StoreVictoriaLogs {
		t.Fatalf("%+v\nwant %s", l, want)
	}

	loki := console
	l = c.SpanToLogs("self", loki, allStores, checkout, Checks{LogLabels: storeLabels}).Logs
	if !l.On || l.Store != "" || l.Query != `{k8s_namespace_name="shop", service_name="checkout"} |= "`+checkout.Name+`"` {
		t.Fatalf("loki: %+v", l)
	}
}

// On a cluster whose log store is of the other kind than the installation's the written query would answer 400: the
// link is off and says why.
func TestAWrittenLogsQueryIsOffOnAClusterOfAnotherLogStoreKind(t *testing.T) {
	c := mustParse(t, writtenLogsQuery)
	vlCluster := console
	vlCluster.LogsQL = true // the installation's is Loki
	l := c.SpanToLogs("self", vlCluster, allStores, checkout, Checks{LogLabels: storeLabels}).Logs
	if l.On || l.Query != "" || l.Store != "" || l.Reason == "" {
		t.Fatalf("VictoriaLogs cluster on a Loki installation: %+v", l)
	}
	for _, w := range []string{"LogQL", "VictoriaLogs"} {
		if !contains(l.Reason, w) {
			t.Fatalf("reason %q lacks %q", l.Reason, w)
		}
	}

	lokiCluster := console
	lokiCluster.QueryLogsQL = true // the installation's is VictoriaLogs
	l = c.SpanToLogs("self", lokiCluster, allStores, checkout, Checks{LogLabels: storeLabels}).Logs
	if l.On || l.Reason == "" || !contains(l.Reason, "LogsQL") || !contains(l.Reason, "Loki") {
		t.Fatalf("Loki cluster on a VictoriaLogs installation: %+v", l)
	}
}

func contains(s, sub string) bool { return strings.Contains(s, sub) }
