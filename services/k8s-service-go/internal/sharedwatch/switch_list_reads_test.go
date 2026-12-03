package sharedwatch

import (
	"encoding/json"
	"testing"
)

var listReadsOn = Limits{Enabled: true, Nodes: true, ClusterScoped: true, Namespaced: true, ListReads: true}

// The list reads share a kind's reads only with the chart's listReads on and the kind's watch shared, and every
// switch that turns that watch back to each person, or the off list's listReads, turns them back too.
func TestTheListReadsShareOnlyWhileTheKindsWatchIsSharedAndTheyAreNotOff(t *testing.T) {
	clusterOnly := listReadsOn
	clusterOnly.Namespaced = false
	noReads := listReadsOn
	noReads.ListReads = false
	excluded := listReadsOn
	excluded.ExcludeKinds, excluded.ExcludeClusters = []string{"configmaps"}, []string{"c2"}
	cases := []struct {
		name    string
		limits  Limits
		off     Off
		cluster string
		kind    string
		want    bool
	}{
		{"on, a namespaced kind", listReadsOn, Off{}, "c1", "deployments", true},
		{"on, a kind of the cluster", listReadsOn, Off{}, "c1", "storageclasses", true},
		{"the chart's listReads off", noReads, Off{}, "c1", "deployments", false},
		{"the namespaced group off in the chart", clusterOnly, Off{}, "c1", "deployments", false},
		{"the cluster's kinds with the namespaced group off", clusterOnly, Off{}, "c1", "clusterroles", true},
		{"a kind excluded in the chart", excluded, Off{}, "c1", "configmaps", false},
		{"a cluster excluded in the chart", excluded, Off{}, "c2", "deployments", false},
		{"the list reads off", listReadsOn, Off{ListReads: true}, "c1", "deployments", false},
		{"everything off", listReadsOn, Off{All: true}, "c1", "deployments", false},
		{"its group off", listReadsOn, Off{Groups: []string{GroupNamespaced}}, "c1", "deployments", false},
		{"another group off", listReadsOn, Off{Groups: []string{GroupClusterScoped}}, "c1", "deployments", true},
		{"its kind off", listReadsOn, Off{Kinds: []string{"deployments"}}, "c1", "deployments", false},
		{"its cluster off", listReadsOn, Off{Clusters: []string{"c1"}}, "c1", "deployments", false},
		{"not a kind of the groups", listReadsOn, Off{}, "c1", "secrets", false},
		{"the nodes", listReadsOn, Off{}, "c1", "nodes", false},
	}
	for _, c := range cases {
		if got := NewSnapshot(c.limits, c.off, 2).SharesListReads(c.cluster, c.kind); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
	if Unread(listReadsOn).SharesListReads("c1", "deployments") {
		t.Error("an unread switch shares the list reads")
	}
	var none *Snapshot
	if none.SharesListReads("c1", "deployments") {
		t.Error("no switch shares the list reads")
	}
	// the off list's listReads leaves the watches shared
	if s := NewSnapshot(listReadsOn, Off{ListReads: true}, 2); !s.SharesKind("c1", GroupNamespaced, "deployments") {
		t.Error("listReads off turned the watch off too")
	}
}

// An off list without listReads is the bytes it was, one written before it reads as listReads false, and listReads
// is no kind or group a reader refuses.
func TestTheOffListsListReadsIsAFieldOfItsOwn(t *testing.T) {
	b, err := json.Marshal(Off{Clusters: []string{"c1"}})
	if err != nil || string(b) != `{"all":false,"groups":null,"kinds":null,"clusters":["c1"]}` {
		t.Fatalf("an off list without listReads: %s %v", b, err)
	}
	if b, _ := json.Marshal(Off{ListReads: true}); string(b) != `{"all":false,"groups":null,"kinds":null,"clusters":null,"listReads":true}` {
		t.Fatalf("listReads: %s", b)
	}
	var stored Off
	if err := json.Unmarshal([]byte(`{"all":false,"groups":["nodes"],"kinds":null,"clusters":null}`), &stored); err != nil || stored.ListReads {
		t.Fatalf("a list stored before listReads: %+v %v", stored, err)
	}
	if err := (Off{ListReads: true}).Check(); err != nil {
		t.Fatalf("listReads refused: %v", err)
	}
}
