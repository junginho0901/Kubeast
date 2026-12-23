package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// a cluster with an address for its API server and each of its stores
func addressedCluster() pgRule {
	rule := registeredClusters("c")
	row := rule.rows[0]
	row[3] = "https://10.0.0.7:6443"
	row[10] = "http://prometheus.internal:9090"
	row[14] = "http://loki.internal:3100"
	row[20] = "tempo+http://tempo.internal:3200"
	return rule
}

// The picker's route gives a reader of clusters the row; where the API server and the stores are goes to whoever
// registers or lists clusters, as a store's status leaves its address out for anyone else.
func TestAccessibleClustersLeaveOutWhereTheServersAreForAnyoneButTheRegistrars(t *testing.T) {
	cases := []struct {
		name  string
		perms auth.PermissionMatrix
		sees  bool
	}{
		{"a reader of the cluster", auth.PermissionMatrix{"c": {readPerm}}, false},
		{"a holder of admin.clusters.create", auth.PermissionMatrix{"c": {readPerm}, "*": {auth.PermClustersCreate}}, true},
		{"a holder of admin.clusters.update", auth.PermissionMatrix{"c": {readPerm}, "*": {auth.PermClustersUpdate}}, true},
		{"a holder of admin.clusters.list", auth.PermissionMatrix{"c": {readPerm}, "*": {auth.PermClustersList}}, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, nil, addressedCluster())
			tok, err := api.mgr.CreateToken("owner", "owner@example.com", "Member", c.perms, map[string]string{"c": "Read"}, nil, 0)
			if err != nil {
				t.Fatal(err)
			}
			w := api.fetch(tok, http.MethodGet, "/api/v1/clusters?accessibleOnly=true", "")
			if w.Code != http.StatusOK {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
			var reply struct {
				Items []map[string]any `json:"items"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &reply); err != nil || len(reply.Items) != 1 {
				t.Fatalf("%v: %s", err, w.Body.String())
			}
			item := reply.Items[0]
			if item["id"] != "c" || item["display_name"] != "c" {
				t.Errorf("the row is not the cluster's: %v", item)
			}
			for _, field := range []string{"api_server_url", "prometheus_url", "log_search_url", "trace_store_url"} {
				if _, has := item[field]; has != c.sees {
					t.Errorf("%s present = %v, want %v: %s", field, has, c.sees, w.Body.String())
				}
			}
			if !c.sees && (strings.Contains(w.Body.String(), "10.0.0.7") || strings.Contains(w.Body.String(), ".internal")) {
				t.Errorf("an address is in the answer: %s", w.Body.String())
			}
		})
	}
}
