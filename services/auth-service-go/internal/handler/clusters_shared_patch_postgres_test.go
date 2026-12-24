package handler

import (
	"net/http"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// The shared-store rule at a PATCH runs on the label_names the cluster holds after the patch: names given together with
// the store make its value a name, and a patch of the names alone is checked too (clearing the name of a cluster whose
// value then names nothing in a store others read is a 400).
func TestUpdateCluster_SharedStoreRuleUsesTheLabelNamesOfThePatch(t *testing.T) {
	const loki = "http://loki.invalid:3100"
	t.Setenv("LOG_SEARCH_ENABLED", "true")
	t.Setenv("LOG_SEARCH_BACKEND", "loki")
	t.Setenv("LOG_SEARCH_URL", "")
	t.Setenv("LOG_SEARCH_LABEL_CLUSTER", "")
	h, _, _, id := labelNamesHandler(t)
	own := `{"logs":{"kind":"loki","cluster":"my_cluster"}}`
	others := []cluster.Info{
		{ID: "c1", LogSearchURL: loki, LogSearchClusterLabel: "c1", LabelNames: own},
		{ID: "c3", LogSearchURL: loki, LogSearchClusterLabel: "c3", LabelNames: own},
	}
	h.usesSource = fakeUses{infos: append([]cluster.Info{{ID: id}}, others...)}

	// the store and the name together: the value names the cluster, so the save goes through
	w := patchClusterAs(h, id, `{"log_search_url":"`+loki+`","log_search_cluster_label":"c2","label_names":{"logs":{"kind":"loki","cluster":"my_cluster"}}}`)
	if w.Code != http.StatusOK {
		t.Fatalf("value and name in one patch: %d %s", w.Code, w.Body.String())
	}
	// the same store with the cluster's name and value as saved: clearing the name alone leaves a value that names nothing
	h.usesSource = fakeUses{infos: append([]cluster.Info{{ID: id, LogSearchURL: loki, LogSearchClusterLabel: "c2", LabelNames: own}}, others...)}
	w = patchClusterAs(h, id, `{"label_names":{"logs":null}}`)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("clearing the name of a cluster that reads a shared store by value: %d %s", w.Code, w.Body.String())
	}
	// a name given again alone is fine
	w = patchClusterAs(h, id, `{"label_names":{"logs":{"kind":"loki","cluster":"other_name"}}}`)
	if w.Code != http.StatusOK {
		t.Fatalf("a new name alone: %d %s", w.Code, w.Body.String())
	}
}

// Clearing the name alone is refused too when the cluster reads the shared store by a registered row or by the install's
// list: those reads use the same names, and the next read would be a 409.
func TestUpdateCluster_ClearingTheNameIsRefusedForARowAndForTheInstallsList(t *testing.T) {
	const loki = "http://loki.invalid:3100"
	t.Setenv("LOG_SEARCH_ENABLED", "true")
	t.Setenv("LOG_SEARCH_BACKEND", "loki")
	t.Setenv("LOG_SEARCH_URL", "")
	t.Setenv("LOG_SEARCH_LABEL_CLUSTER", "")
	h, _, _, id := labelNamesHandler(t)
	own := `{"logs":{"kind":"loki","cluster":"my_cluster"}}`
	other := cluster.Info{ID: "c1", LogSearchURL: loki, LogSearchClusterLabel: "c1", LabelNames: own}

	// a row: the cluster reads the store by a registered row with the value v
	h.usesSource = fakeUses{
		infos: []cluster.Info{{ID: id, LabelNames: own}, other},
		rows:  map[cluster.ID][]cluster.Store{id: {{ClusterID: id, Signal: cluster.SignalLogs, Name: "l", Kind: "loki", URL: loki, ClusterValue: "v"}}},
	}
	if w := patchClusterAs(h, id, `{"label_names":{"logs":null}}`); w.Code != http.StatusBadRequest {
		t.Fatalf("clearing the name of a cluster that reads a shared store by a row: %d %s", w.Code, w.Body.String())
	}
	if w := patchClusterAs(h, id, `{"label_names":{"logs":{"kind":"loki","cluster":"other_name"}}}`); w.Code != http.StatusOK {
		t.Fatalf("a new name alone with a row: %d %s", w.Code, w.Body.String())
	}

	// the install's list: the cluster is listed with a value, a second cluster is listed too
	t.Setenv("LOG_SEARCH_URL", loki)
	t.Setenv("LOG_SEARCH_CLUSTERS", "c1=x,"+string(id)+"=y")
	h.usesSource = fakeUses{infos: []cluster.Info{{ID: id, LabelNames: own}, other}}
	if w := patchClusterAs(h, id, `{"label_names":{"logs":null}}`); w.Code != http.StatusBadRequest {
		t.Fatalf("clearing the name of a cluster the install lists by value: %d %s", w.Code, w.Body.String())
	}
	if w := patchClusterAs(h, id, `{"label_names":{"logs":{"kind":"loki","cluster":"other_name"}}}`); w.Code != http.StatusOK {
		t.Fatalf("a new name alone with the install's list: %d %s", w.Code, w.Body.String())
	}
}
