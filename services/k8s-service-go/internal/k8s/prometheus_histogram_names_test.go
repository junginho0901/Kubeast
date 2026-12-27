package k8s

import (
	"context"
	"testing"
)

// The store keeps a histogram's metadata under its root name: its _bucket, _count and _sum series are given the root's
// type and help (not its unit, which is not the count's), from the one metadata answer; a summary's _count too.
func TestPrometheusMetricNamesGiveAHistogramsSeriesItsMetadata(t *testing.T) {
	f := &fakeStore{paths: map[string]string{
		"/api/v1/label/__name__/values": `["h_bucket","h_count","h_sum","own_count","s_count","lone_sum"]`,
		"/api/v1/metadata": `{"h":[{"type":"histogram","help":"Time taken","unit":"seconds"}],` +
			`"own":[{"type":"histogram","help":"root"}],"own_count":[{"type":"counter","help":"its own"}],` +
			`"s":[{"type":"summary","help":"a summary"}],"lone":[{"type":"gauge","help":"a gauge"}]}`,
	}}
	s := storeService(t, f, "")
	got, _, err := s.PrometheusMetricNames(context.Background(), "", 50)
	if err != nil {
		t.Fatal(err)
	}
	if asked := f.last("/api/v1/metadata").Get("limit_per_metric"); asked != "2" {
		t.Errorf("limit_per_metric = %q, want 2", asked)
	}
	want := map[string]PromMetricInfo{
		"h_bucket":  {Name: "h_bucket", Type: "histogram", Help: "Time taken"},
		"h_count":   {Name: "h_count", Type: "histogram", Help: "Time taken"},
		"h_sum":     {Name: "h_sum", Type: "histogram", Help: "Time taken"},
		"own_count": {Name: "own_count", Type: "counter", Help: "its own"},
		"s_count":   {Name: "s_count", Type: "summary", Help: "a summary"},
		"lone_sum":  {Name: "lone_sum"},
	}
	if len(got) != len(want) {
		t.Fatalf("%+v", got)
	}
	for _, m := range got {
		if m != want[m.Name] {
			t.Errorf("%s = %+v, want %+v", m.Name, m, want[m.Name])
		}
	}
}
