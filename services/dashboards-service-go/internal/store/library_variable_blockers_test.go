package store

import (
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

func TestOnlyAChangeThatWouldBreakADashboardIsBlocked(t *testing.T) {
	const id = "v"
	old := LibraryVariable{ID: id, Cluster: "*", Visibility: Shared, Owner: "u1", Variable: queryDefinition(`up{a="$zz"}`)}
	user := func(cluster string, names ...string) VariableUser {
		links := make([]string, len(names))
		links[0] = id
		return VariableUser{Visibility: Shared, Owner: "u1", Cluster: cluster, Names: names, Links: links}
	}
	for name, c := range map[string]struct {
		change func(v *LibraryVariable)
		users  []VariableUser
		want   int
	}{
		"moved to the cluster all users are of": {func(v *LibraryVariable) { v.Cluster = "c1" }, []VariableUser{user("c1", "job")}, 0},
		"moved away from one of them":           {func(v *LibraryVariable) { v.Cluster = "c1" }, []VariableUser{user("c1", "job"), user("c2", "job")}, 1},
		"a new name that is only below": {func(v *LibraryVariable) { v.Variable = queryDefinition(`up{a="$zz",b="$low"}`) },
			[]VariableUser{user("c1", "job", "zz", "low")}, 1},
		"a new name in All value": {func(v *LibraryVariable) {
			v.Variable = model.Variable{Kind: model.VarQuery, Query: old.Variable.Query, AllValue: "$other"}
		}, []VariableUser{user("c1", "job")}, 1},
		"a name it read before": {func(v *LibraryVariable) { v.Variable = queryDefinition(`sum(up{a="$zz"})`) },
			[]VariableUser{user("c1", "job")}, 0},
	} {
		next := old
		c.change(&next)
		if got := Blockers(id, old, next, c.users); got != c.want {
			t.Errorf("%s: blocked %d, want %d", name, got, c.want)
		}
	}
}
