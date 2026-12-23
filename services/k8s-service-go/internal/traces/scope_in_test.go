package traces

import "testing"

// inScope: a resource is in when each scope attribute is one of its values; an empty value matches nothing; only the
// attribute the path excuses may be missing, and the namespace never is.
func TestInScopeTakesOneOfSeveralValues(t *testing.T) {
	cluster, ns := "k8s.cluster.name", "k8s.namespace.name"
	scope := map[string][]string{cluster: {"kubeast"}, ns: {"a", "b"}}
	for _, c := range []struct {
		name   string
		attrs  map[string]string
		scope  map[string][]string
		absent string
		want   bool
	}{
		{"first value", map[string]string{cluster: "kubeast", ns: "a"}, scope, "", true},
		{"second value", map[string]string{cluster: "kubeast", ns: "b"}, scope, "", true},
		{"another value", map[string]string{cluster: "kubeast", ns: "c"}, scope, "", false},
		{"empty value", map[string]string{cluster: "kubeast", ns: ""}, map[string][]string{cluster: {"kubeast"}, ns: {""}}, "", false},
		{"cluster missing, read by path", map[string]string{ns: "a"}, scope, cluster, true},
		{"cluster present and other, read by path", map[string]string{cluster: "prod", ns: "a"}, scope, cluster, false},
		{"namespace missing, read by path", map[string]string{cluster: "kubeast"}, scope, cluster, false},
	} {
		if got := inScope(c.attrs, c.scope, c.absent); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}
