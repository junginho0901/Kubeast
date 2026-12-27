// A grant limited to namespaces on the AI and MCP path. The tool gate (authz.go) reads a call's namespace argument;
// this holds what the call then asks: every request of its kubectl run, and its reads of k8s-service's cluster lists.
package main

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"
)

// cannotBeSeen begins what a limited grant is told about anything past its namespaces.
const cannotBeSeen = "cannot be seen in this scope"

func boundRefusalText(scope []string) string {
	return "forbidden: " + cannotBeSeen + ": your grant on this cluster is limited to namespaces (" + strings.Join(scope, ", ") +
		"), and this is outside them or belongs to no namespace. This says nothing about whether it exists"
}

// boundRequestCheck holds each request of a kubectl run to the grant's namespaces; nil for a grant of the whole cluster.
func boundRequestCheck(ctx context.Context) func(*http.Request) error {
	scope := scopedNamespaces(ctx)
	if len(scope) == 0 {
		return nil
	}
	return func(r *http.Request) error {
		if insideScope(scope, r.Method, r.URL.Path) {
			return nil
		}
		return fmt.Errorf("%s", boundRefusalText(scope))
	}
}

// requestChecks holds a request to each of the checks in turn; nil ones hold nothing.
func requestChecks(checks ...func(*http.Request) error) func(*http.Request) error {
	checks = slices.DeleteFunc(checks, func(c func(*http.Request) error) bool { return c == nil })
	if len(checks) == 0 {
		return nil
	}
	return func(r *http.Request) error {
		for _, check := range checks {
			if err := check(r); err != nil {
				return err
			}
		}
		return nil
	}
}

// insideScope lists what a limited grant may ask the API server: discovery, a path inside one of its namespaces, and a
// read of such a Namespace itself. Anything else is refused.
func insideScope(scope []string, method, path string) bool {
	parts := strings.Split(strings.TrimSuffix(strings.TrimPrefix(path, "/"), "/"), "/")
	if slices.ContainsFunc(parts, func(p string) bool { return p == "" || p == "." || p == ".." }) {
		return false
	}
	read := method == http.MethodGet
	var rest []string // what follows the group and version
	switch parts[0] {
	case "version":
		return read && len(parts) == 1
	case "openapi":
		return read
	case "api": // /api/<version>/…
		if len(parts) <= 2 {
			return read
		}
		rest = parts[2:]
	case "apis": // /apis/<group>/<version>/…
		if len(parts) <= 3 {
			return read
		}
		rest = parts[3:]
	default:
		return false
	}
	if len(rest) < 2 || rest[0] != "namespaces" || !slices.Contains(scope, rest[1]) {
		return false
	}
	// a Namespace's own status and finalize are of the Namespace object
	if parts[0] == "api" && len(rest) == 3 && (rest[2] == "status" || rest[2] == "finalize") {
		return read
	}
	// /api/v1/namespaces/<name> is the Namespace object: read, never changed
	return len(rest) > 2 || (read && parts[0] == "api")
}

// clusterLists are the k8s-service routes a tool reads that list objects of no namespace and leave them to the
// cluster's RBAC.
var clusterLists = []string{"/pvs", "/deviceclasses"}

// ownVolumesOnly keeps of a resource graph's PersistentVolumes those a bound claim of the graph is bound to, and of its
// StorageClasses those that provision one of them; the edges of the others go with them.
func ownVolumesOnly(reply map[string]interface{}) {
	nodes, _ := reply["nodes"].([]interface{})
	edges, _ := reply["edges"].([]interface{})
	field := func(v interface{}, key string) string {
		m, _ := v.(map[string]interface{})
		s, _ := m[key].(string)
		return s
	}
	bound := map[string]bool{}
	for _, n := range nodes {
		if field(n, "kind") == "PersistentVolumeClaim" && field(n, "status") == "Bound" {
			bound[field(n, "id")] = true
		}
	}
	kept := map[string]bool{}
	for _, e := range edges {
		if field(e, "type") == "bound_to" && bound[field(e, "source")] {
			kept[field(e, "target")] = true
		}
	}
	for _, e := range edges {
		if field(e, "type") == "provisions" && kept[field(e, "target")] {
			kept[field(e, "source")] = true
		}
	}
	gone := map[string]bool{}
	keptNodes := []interface{}{}
	for _, n := range nodes {
		if kind := field(n, "kind"); (kind == "PersistentVolume" || kind == "StorageClass") && !kept[field(n, "id")] {
			gone[field(n, "id")] = true
			continue
		}
		keptNodes = append(keptNodes, n)
	}
	keptEdges := []interface{}{}
	for _, e := range edges {
		if !gone[field(e, "source")] && !gone[field(e, "target")] {
			keptEdges = append(keptEdges, e)
		}
	}
	reply["nodes"], reply["edges"] = keptNodes, keptEdges
}

// nodesNotSeen are the numbers and lists of the gpu tool that come from the cluster's nodes and DRA claims.
var nodesNotSeen = []string{"total_gpu_capacity", "total_gpu_allocatable", "total_gpu_free", "allocation_rate", "vendors", "node_counts",
	"models", "device_plugins", "mig_enabled", "time_slicing_enabled", "time_slicing_config", "gpu_nodes", "dra_pods"}
