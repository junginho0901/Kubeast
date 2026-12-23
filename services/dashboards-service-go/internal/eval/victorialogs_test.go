package eval

import "testing"

// analyseLogsQL reads a LogsQL query by its surface: dotted and quoted stream names, and a stats pipe as numbers.
func TestAnalyseLogsQL(t *testing.T) {
	cases := []struct {
		expr      string
		selectors int
		label     string
		metric    bool
	}{
		{`{"k8s.namespace.name"="shop"} error`, 1, "k8s.namespace.name", false},
		{`{k8s.cluster.name="a", k8s.pod.name=~"x.*"} | stats by (k8s.pod.name) count() n`, 1, "k8s.cluster.name", true},
		{`error | STATS count()`, 0, "", true},
		{`*`, 0, "", false},
	}
	for _, c := range cases {
		f := analyseLogsQL(c.expr)
		if f.selectors != c.selectors || f.metric != c.metric || (c.label != "" && !f.labels[c.label]) {
			t.Errorf("%s: selectors %d metric %v labels %v", c.expr, f.selectors, f.metric, f.labels)
		}
	}
	if clusterLabels["victorialogs"] != "k8s.cluster.name" {
		t.Errorf("cluster label %q", clusterLabels["victorialogs"])
	}
}
