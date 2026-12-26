package main

import (
	"strings"
	"testing"
)

func TestLogWords_VictoriaLogs(t *testing.T) {
	t.Setenv("LOG_SEARCH_BACKEND", "victorialogs")
	if !logStoreIsVictoriaLogs() {
		t.Fatal("the store kind is read from LOG_SEARCH_BACKEND")
	}
	got := logWordsSnapshot(t)
	want := map[string]string{
		"query_cut":            "The result is cut: do not answer from it. Aggregate (| stats by (…) count() n, | first 10 by (n desc)), add filters or narrow the window, then query again.",
		"query_no_series":      "No series: no line matched. Check the field names and values with loki_labels, or widen the window.",
		"query_no_line":        "No line matched. Check the field names and values with loki_labels, loosen the line filter, or widen the window.",
		"labels_cut":           "More values than listed: match the ones you need with a regex filter (field:~\"web-.*\") instead of listing them.",
		"patterns_none":        "No patterns in the window: no line matched. Widen since, or count lines with loki_query.",
		"patterns_alternative": "This log store keeps no patterns. Count line shapes with loki_query instead, e.g. {<namespace field>=\"<ns>\"} <level filter> | collapse_nums | stats by (_msg) count() lines, with the names and the level filter loki_labels gives.",
		"mcp_logsearch":        "Search the cluster's log store (VictoriaLogs) through Kubeast — also pods that no longer exist",
		"mcp_loki_query":       "LogsQL on the cluster's log store (VictoriaLogs): newest lines, or series for a stats query",
		"mcp_loki_labels":      "Field names, or one field's values, on the cluster's logs",
		"mcp_loki_patterns":    "Log shapes of the selected lines (VictoriaLogs collapse_nums), most lines first",
	}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("%s:\n got %q\nwant %q", k, got[k], v)
		}
	}
	if !strings.Contains(got["check_logql_error"], "a LogsQL query of at most 4096 printable characters") || strings.Contains(got["check_logql_error"], "LogQL query") {
		t.Errorf("check: %s", got["check_logql_error"])
	}
	for _, c := range []struct{ name, selector string }{
		{"past_reads_shop", `{k8s.namespace.name="shop"}`},
		{"past_reads_all", `{k8s.namespace.name=~".+"}`},
		{"past_reads_bad", `{k8s.namespace.name=~".+"}`},
	} {
		s := got[c.name]
		if !strings.Contains(s, "loki_query (where offered) "+c.selector+` ~"(?i)error|refused|timeout" (loki_labels has the field names); prometheus_query (where offered) with range=true, kube_deployment_spec_replicas`) || strings.Contains(s, "k8s_namespace_name") {
			t.Errorf("%s: %s", c.name, s)
		}
	}
	// the prometheus half stays as it is
	lokiTail := pastReads("shop")[strings.Index(pastReads("shop"), "; prometheus_query"):]
	t.Setenv("LOG_SEARCH_BACKEND", "loki")
	if l := pastReads("shop"); !strings.HasSuffix(l, lokiTail) {
		t.Errorf("the prometheus half changed: %s", l)
	}
	// words the table leaves alone: the labels hints are generic, and no answer key changes
	for _, k := range []string{"query_no_line", "query_no_series", "labels_cut", "labels_none", "patterns_cut"} {
		if got[k] == "" {
			t.Errorf("%s has no hint", k)
		}
	}
}

func TestLogWords_OtherBackendValuesAreLoki(t *testing.T) {
	for _, v := range []string{"", "loki", "VictoriaLogs", "other"} {
		t.Setenv("LOG_SEARCH_BACKEND", v)
		if logStoreIsVictoriaLogs() {
			t.Errorf("%q is Loki's words", v)
		}
	}
}
