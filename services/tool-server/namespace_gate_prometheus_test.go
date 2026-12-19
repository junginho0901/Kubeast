package main

import (
	"errors"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// With PROMETHEUS_NAMESPACE_SCOPED_READS on, the three reads k8s-service narrows to a grant pass the gate for a grant
// limited to namespaces; the rules, the targets and the alert store stay refused, and with the switch off all stay as before.
func TestNamespaceGatePrometheusReads(t *testing.T) {
	scoped := auth.TokenPayload{Perms: auth.PermissionMatrix{"c": {"ai.tool.*"}}, Namespaces: map[string][]string{"c": {"api", "web"}}}
	whole := auth.TokenPayload{Perms: auth.PermissionMatrix{"c": {"ai.tool.*"}}}
	narrowed := []string{"prometheus_query", "prometheus_metrics", "prometheus_labels"}
	stillWide := []string{"prometheus_rules", "prometheus_targets", "alerts_list", "get_node_metrics"}

	t.Setenv(promNamespaceScopedReadsEnv, "")
	for _, tool := range append(append([]string{}, narrowed...), stillWide...) {
		if err := namespaceGate(scoped, "c", tool, map[string]interface{}{}); !errors.Is(err, errNamespaceScope) || !strings.Contains(err.Error(), "spans the cluster") {
			t.Errorf("%s with the switch off: %v", tool, err)
		}
	}

	t.Setenv(promNamespaceScopedReadsEnv, "true")
	for _, tool := range narrowed {
		if err := namespaceGate(scoped, "c", tool, map[string]interface{}{"promql": "up"}); err != nil {
			t.Errorf("%s: %v", tool, err)
		}
		// a namespace the call names is still held to the grant, and so is all_namespaces
		if err := namespaceGate(scoped, "c", tool, map[string]interface{}{"namespace": "web"}); err != nil {
			t.Errorf("%s own namespace: %v", tool, err)
		}
		if err := namespaceGate(scoped, "c", tool, map[string]interface{}{"namespace": "db"}); !errors.Is(err, errNamespaceScope) || !strings.Contains(err.Error(), "outside your grant") {
			t.Errorf("%s other namespace: %v", tool, err)
		}
		if err := namespaceGate(scoped, "c", tool, map[string]interface{}{"all_namespaces": true}); !errors.Is(err, errNamespaceScope) {
			t.Errorf("%s all_namespaces: %v", tool, err)
		}
		if err := namespaceGate(scoped, "other", tool, map[string]interface{}{}); err != nil {
			t.Errorf("%s on a cluster the grant does not limit: %v", tool, err)
		}
		if err := namespaceGate(whole, "c", tool, map[string]interface{}{}); err != nil {
			t.Errorf("%s whole-cluster grant: %v", tool, err)
		}
	}
	for _, tool := range stillWide {
		if err := namespaceGate(scoped, "c", tool, map[string]interface{}{"namespace": "web"}); !errors.Is(err, errNamespaceScope) || !strings.Contains(err.Error(), "spans the cluster") {
			t.Errorf("%s with the switch on: %v", tool, err)
		}
	}
}
