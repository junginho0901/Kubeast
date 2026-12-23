package k8s

import (
	"encoding/json"
	"regexp"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/profiles"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// The names a cluster may be given follow the rules the install's own settings follow, per kind of store: one table of
// names goes to the check of pkg/cluster and to the check of each package that reads with them, and they agree. The
// cluster's check is stricter in two ways the install's is not: nothing starts with "__" and no name is over 100
// characters; the table says where it differs and the test says that is all.
func TestClusterLabelNameRulesAreTheInstallRules(t *testing.T) {
	names := []string{
		"namespace", "k8s_namespace_name", "k-8", "k8s.namespace.name", "a.b-c", "a b", "a,b", "a=b", `a"b`, "a}", "{a}", "a~b", "a!b",
		"1a", "_a", "Ünï", "a:b", "a/b", "", "x" + strings.Repeat("y", 99), "x" + strings.Repeat("y", 100),
	}
	prom := regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]*$`)
	extra := func(n string) bool { return strings.HasPrefix(n, "__") || len(n) > 100 }
	patch := func(signal string, fields map[string]string) error {
		b, _ := json.Marshal(map[string]interface{}{signal: fields})
		_, err := cluster.NormalizeLabelNamesPatch(b)
		return err
	}
	for _, name := range names {
		if name == "" {
			continue // an empty name is "not given", in the patch and in the install's own optional ones
		}
		// logs, Loki
		if got, want := patch("logs", map[string]string{"kind": "loki", "namespace": name}) == nil, logsearch.CheckLabelName(name) == nil && !extra(name); got != want {
			t.Errorf("Loki %q: pkg takes it %v, install %v", name, got, want)
		}
		// logs, VictoriaLogs
		vl := logsearch.Config{Backend: "victorialogs"}
		if got, want := patch("logs", map[string]string{"kind": "victorialogs", "namespace": name}) == nil, vl.CheckLabelName(name) == nil && !extra(name); got != want {
			t.Errorf("VictoriaLogs %q: pkg takes it %v, install %v", name, got, want)
		}
		// traces
		tc := traces.LoadConfig()
		tc.ClusterAttribute = name
		if got, want := patch("traces", map[string]string{"cluster": name}) == nil, tc.Validate() == nil && !extra(name); got != want {
			t.Errorf("traces %q: pkg takes it %v, install %v (%v)", name, got, want, tc.Validate())
		}
		// profiles (the install's names must differ: the table has none of the defaults)
		pc := profiles.LoadConfig()
		pc.ClusterLabel, pc.NamespaceLabel, pc.ServiceLabel = name, "ns_x", "svc_x"
		if got, want := patch("profiles", map[string]string{"cluster": name}) == nil, pc.Validate() == nil && !extra(name); got != want {
			t.Errorf("profiles %q: pkg takes it %v, install %v (%v)", name, got, want, pc.Validate())
		}
		// metrics: Prometheus's classic label name
		if got, want := patch("metrics", map[string]string{"cluster": name}) == nil, prom.MatchString(name) && !extra(name); got != want {
			t.Errorf("metrics %q: pkg takes it %v, Prometheus %v", name, got, want)
		}
	}
}
