package connectioncheck

import (
	"strings"
	"testing"
)

// A shared store that matched none of the series says the cluster label and where to set another; a store that has
// some, a row that is Ok and a cluster of a store of its own say nothing more.
func TestMetricPresenceSaysTheClusterLabelOnASharedStore(t *testing.T) {
	ids := PresenceIDs(false, false)
	none := PresenceRow(ids, nil)
	got := SharedStoreNote(none, nil, "cluster", "alpha")
	if got.State != Warn || !strings.Contains(got.Detail, `cluster="alpha" matched no series`) || !strings.Contains(got.Detail, "Label names → Metrics") {
		t.Fatalf("%+v", got)
	}
	if !strings.HasPrefix(got.Detail, none.Detail) {
		t.Errorf("the row's own text moved: %q", got.Detail)
	}
	some := PresenceRow(ids, []string{PresCAdvisor})
	if r := SharedStoreNote(some, []string{PresCAdvisor}, "cluster", "alpha"); r.Detail != some.Detail {
		t.Errorf("some series found: %q", r.Detail)
	}
	ok := PresenceRow(ids, ids)
	if r := SharedStoreNote(ok, ids, "cluster", "alpha"); r.Detail != ok.Detail || r.State != Ok {
		t.Errorf("an Ok row: %+v", r)
	}
	for _, c := range [][2]string{{"", "alpha"}, {"cluster", ""}} {
		if r := SharedStoreNote(none, nil, c[0], c[1]); r.Detail != none.Detail {
			t.Errorf("%v: %q", c, r.Detail)
		}
	}
}

func TestNamesNotUsedTurnsAnOkRowIntoAWarning(t *testing.T) {
	ok := Row{ID: "log_labels", State: Ok, Detail: "fine"}
	got := NamesNotUsed(ok, "they collide")
	if got.State != Warn || got.Detail != "fine; this cluster's saved label names are not used: they collide" {
		t.Errorf("%+v", got)
	}
	if r := NamesNotUsed(Row{State: Missing, Detail: "x"}, "y"); r.State != Missing {
		t.Errorf("a worse state stays: %+v", r)
	}
}

// The names come back as a copy: changing the slice leaves the table alone.
func TestTraceNamespaceNamesIsACopy(t *testing.T) {
	first := TraceNamespaceNames()
	if len(first) == 0 {
		t.Fatal("no names")
	}
	want := first[0]
	first[0] = "changed"
	if got := TraceNamespaceNames()[0]; got != want {
		t.Errorf("the table was changed through the returned slice: %q, want %q", got, want)
	}
}

// The suggestion carries the cluster's service label over: it replaces the whole logs group.
func TestSuggestLogsKeepsTheService(t *testing.T) {
	base := LogLabels{Kind: "loki", Cluster: "k8s_cluster_name", Namespace: "k8s_namespace_name", Pod: "k8s_pod_name", Container: "k8s_container_name", Service: "service_name"}
	cfg := base
	cfg.Service = "app"
	row := LogLabelsRowWith(cfg, base, []string{"k8s_cluster_name", "namespace", "pod", "container"}, nil)
	if want := `{"logs":{"kind":"loki","namespace":"namespace","pod":"pod","container":"container","service":"app"}}`; string(row.Suggest) != want {
		t.Errorf("suggest %s", row.Suggest)
	}
	// the install's service label is not written down
	row = LogLabelsRowWith(base, base, []string{"k8s_cluster_name", "namespace", "pod", "container"}, nil)
	if strings.Contains(string(row.Suggest), "service") {
		t.Errorf("suggest %s", row.Suggest)
	}
}
