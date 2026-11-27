package sharedwatch

import (
	"slices"
	"testing"
)

var clusterOn = Limits{Enabled: true, Nodes: true, ClusterScoped: true}

// The cluster's other kinds share only within the order the chart holds: never without the node list, never with the
// sharing off, and each kind only while neither the chart's excludeKinds nor the off list names it.
func TestTheClusterScopedGroupSharesInItsOrderAndKindByKind(t *testing.T) {
	cases := []struct {
		name   string
		limits Limits
		off    Off
		kind   string
		want   bool
	}{
		{"on", clusterOn, Off{}, "storageclasses", true},
		{"the namespaces list is one of them", clusterOn, Off{}, "namespaces", true},
		{"without the node list", Limits{Enabled: true, ClusterScoped: true}, Off{}, "storageclasses", false},
		{"with the sharing off", Limits{Nodes: true, ClusterScoped: true}, Off{}, "storageclasses", false},
		{"the group off in the chart", nodesOn, Off{}, "storageclasses", false},
		{"excluded in the chart", Limits{Enabled: true, Nodes: true, ClusterScoped: true, ExcludeKinds: []string{"storageclasses"}}, Off{}, "storageclasses", false},
		{"another kind excluded in the chart", Limits{Enabled: true, Nodes: true, ClusterScoped: true, ExcludeKinds: []string{"clusterroles"}}, Off{}, "storageclasses", true},
		{"the kind off", clusterOn, Off{Kinds: []string{"storageclasses"}}, "storageclasses", false},
		{"another kind off", clusterOn, Off{Kinds: []string{"clusterroles"}}, "storageclasses", true},
		{"the group off", clusterOn, Off{Groups: []string{GroupClusterScoped}}, "storageclasses", false},
		{"the node group off leaves the group", clusterOn, Off{Groups: []string{GroupNodes}}, "storageclasses", true},
		{"the cluster off", clusterOn, Off{Clusters: []string{"c1"}}, "storageclasses", false},
		{"all off", clusterOn, Off{All: true}, "storageclasses", false},
		{"a namespaced kind", clusterOn, Off{}, "pods", false},
		{"Secrets", clusterOn, Off{}, "secrets", false},
		{"an alias", clusterOn, Off{}, "pvs", false},
		{"nodes are not of the group", clusterOn, Off{}, "nodes", false},
	}
	for _, c := range cases {
		if got := NewSnapshot(c.limits, c.off, 2).SharesKind("c1", GroupClusterScoped, c.kind); got != c.want {
			t.Errorf("%s: SharesKind(%s) = %v, want %v", c.name, c.kind, got, c.want)
		}
	}
	if Unread(clusterOn).SharesKind("c1", GroupClusterScoped, "storageclasses") {
		t.Error("an unread switch shares")
	}
	if !NewSnapshot(clusterOn, Off{Groups: []string{GroupClusterScoped}}, 2).SharesKind("c1", GroupNodes, "nodes") {
		t.Error("the cluster group turned off turned the node list off")
	}
	if NewSnapshot(clusterOn, Off{}, 2).SharesKind("c1", GroupNodes, "storageclasses") {
		t.Error("the node group shares another kind")
	}
}

// The off list may name a kind of the cluster group, the switch's own table, and nothing outside it.
func TestKindsAreTheClusterScopedGroupAndNoSecret(t *testing.T) {
	if len(Kinds) != 15 {
		t.Errorf("%d kinds, want the 15 of the cluster group", len(Kinds))
	}
	for k, g := range Kinds {
		if g != GroupClusterScoped {
			t.Errorf("%s: group %q", k, g)
		}
	}
	if _, ok := Kinds["secrets"]; ok {
		t.Error("Secrets are a kind of the switch")
	}
	if got := UnknownKinds([]string{"storageclasses", "secrets", "pvs", "namespaces", ""}); !slices.Equal(got, []string{"secrets", "pvs", ""}) {
		t.Errorf("unknown = %q", got)
	}
}
