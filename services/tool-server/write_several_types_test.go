package main

import (
	"context"
	"net/http"
	"strings"
	"testing"
)

// One run over several types of unknown scope could change the cluster-wide ones and say nothing of the rest.
func TestSeveralCustomTypesWithoutANamespaceWriteNothing(t *testing.T) {
	calls := fakeKubectl(t, func([]string) (string, error) { return "gadget.example.com/g deleted\n", nil })
	for _, args := range []map[string]interface{}{
		{"resource_type": "gadgets,widgets", "all": true},
		{"resource_type": "nodes,widgets", "resource_name": "web"},
	} {
		out, err := buildToolRegistry()["k8s_delete_resource"].Handler(context.Background(), args, http.Header{})
		if err == nil || !strings.Contains(err.Error(), "nothing was changed") || !strings.Contains(err.Error(), "one type at a time") || len(*calls) != 0 {
			t.Errorf("%v: %q, %v, kubectl %v", args, out, err, *calls)
		}
	}
}
