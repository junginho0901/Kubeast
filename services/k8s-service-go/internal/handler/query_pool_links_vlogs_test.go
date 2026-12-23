package handler

import (
	"context"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// The links' query language and log labels are those of the kind of the requested cluster's log store, whichever
// the deployment's default: a VictoriaLogs cluster of a Loki deployment links LogsQL on its own dotted field names,
// and the Loki cluster beside it still links LogQL.
func TestLinkRulesNameTheLogStoreKindOfTheRequestedCluster(t *testing.T) {
	for _, c := range []struct {
		name, def, otherKind string
		selfQL, otherQL      bool
		selfNS, otherNS      string
	}{
		{"loki default", "loki", "victorialogs", false, true, "k8s_namespace_name", "k8s_namespace_name"},
		{"victorialogs default", "victorialogs", "loki", true, false, "k8s.namespace.name", "k8s.namespace.name"},
	} {
		t.Run(c.name, func(t *testing.T) {
			f, _, _ := mixedHandler(t, c.def, c.otherKind, 0)
			ctx := context.Background()
			if got := f.h.autoLinkRules(ctx, "self"); got.LogsQL != c.selfQL || got.NamespaceLabel != c.selfNS {
				t.Errorf("self: LogsQL %v namespace label %q", got.LogsQL, got.NamespaceLabel)
			}
			if got := f.h.autoLinkRules(cluster.WithID(ctx, "other"), "other"); got.LogsQL != c.otherQL {
				t.Errorf("other: LogsQL %v", got.LogsQL)
			}
		})
	}
}
