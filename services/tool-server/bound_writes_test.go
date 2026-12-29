package main

import (
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A Write role limited to one namespace changes nothing that belongs to the whole cluster: each call is refused and no
// write reaches the API server, its own namespace object included. Inside the namespace it still writes.
func TestANamespaceLimitedRoleAndClusterScopedObjects(t *testing.T) {
	call := boundCluster(t)
	prevApproval := writeApprovalRequired
	writeApprovalRequired = false
	t.Cleanup(func() { writeApprovalRequired = prevApproval })
	writer := auth.TokenPayload{
		UserID: "u1", Email: "u@example.com",
		Perms:      auth.PermissionMatrix{"prod": {"ai.tool.*", "resource.objects.read", "resource.*.read", "resource.*.create", "resource.*.edit", "resource.*.delete", "resource.node.cordon"}},
		Namespaces: map[string][]string{"prod": {"shop"}},
		Roles:      map[string]string{"prod": "Write"},
	}
	writes := func(reached []string) []string {
		return slices.DeleteFunc(reached, func(r string) bool { return !strings.Contains(r, " ") })
	}
	refused := func(tool, args, words string) {
		t.Helper()
		status, text, reached := call(writer, tool, args)
		if status == http.StatusOK || !strings.Contains(text, words) {
			t.Errorf("%s %s: %d %.300s, want a refusal saying %q", tool, args, status, text, words)
		}
		if w := writes(reached); len(w) != 0 {
			t.Errorf("%s %s: wrote %v", tool, args, w)
		}
	}

	const spans, required, wide = "spans the cluster", "namespace is required", "is cluster-wide"
	for _, object := range []string{
		`"resource_type":"namespaces","resource_name":"finance",`,
		`"resource_type":"namespaces","resource_name":"shop",`,
		`"resource_type":"nodes","resource_name":"node-a",`,
		`"resource_type":"persistentvolumes","resource_name":"pv-a",`,
		`"resource_type":"clusterroles","resource_name":"some-cluster-role",`,
	} {
		for tool, more := range map[string]string{
			"k8s_delete_resource":   `"wait":false,`,
			"k8s_patch_resource":    `"patch":{"metadata":{"labels":{"a":"b"}}},`,
			"k8s_annotate_resource": `"annotations":{"a":"b"},`,
			"k8s_remove_annotation": `"keys":["a"],`,
			"k8s_label_resource":    `"labels":{"a":"b"},`,
			"k8s_remove_label":      `"keys":["a"],`,
			"k8s_scale":             `"replicas":0,`,
			"k8s_rollout":           `"action":"restart",`,
		} {
			refused(tool, object+more, required)
			refused(tool, object+more+`"namespace":"shop",`, wide)
		}
	}
	for _, spelling := range []string{"ns", "Namespace"} {
		refused("k8s_delete_resource", `"resource_type":"`+spelling+`","resource_name":"finance","namespace":"shop","wait":false,`, wide)
	}
	refused("k8s_delete_resource", `"resource_type":"pods,namespaces","all":true,"namespace":"shop","wait":false,`, wide)

	// A spelling with the version and an empty group is turned away as no resource type.
	const notType = "is not a resource type"
	for _, name := range []string{"finance", "shop"} {
		object := `"resource_type":"namespaces.v1.","resource_name":"` + name + `","namespace":"shop",`
		refused("k8s_delete_resource", object+`"wait":false,`, notType)
		refused("k8s_patch_resource", object+`"patch":{"metadata":{"labels":{"a":"b"}}},`, notType)
		refused("k8s_label_resource", object+`"labels":{"a":"b"},`, notType)
	}

	// kubectl also takes the start of a group, which the table of kinds does not hold: the request itself is refused.
	const request = "cannot be seen in this scope"
	for _, object := range []string{
		`"resource_type":"clusterroles.rbac","resource_name":"some-cluster-role",`,
		`"resource_type":"storageclasses.storage","resource_name":"some-class",`,
	} {
		refused("k8s_delete_resource", object+`"namespace":"shop","wait":false,`, request)
	}

	const manifest = `"yaml_content":"apiVersion: v1\nkind: Namespace\nmetadata:\n  name: finance\n",`
	for _, ns := range []string{"", `"namespace":"shop",`} {
		refused("k8s_apply_manifest", manifest+ns, spans)
		refused("k8s_create_resource", manifest+ns, spans)
		refused("k8s_cordon_node", `"resource_name":"node-a",`+ns, spans)
	}

	status, text, reached := call(writer, "k8s_label_resource", `"resource_type":"pods","resource_name":"api-1","namespace":"shop","labels":{"a":"b"},`)
	if want := []string{"PATCH /api/v1/namespaces/shop/pods/api-1"}; status != http.StatusOK || !slices.Equal(writes(reached), want) {
		t.Errorf("own pod: %d %.300s, wrote %v", status, text, writes(reached))
	}
}
