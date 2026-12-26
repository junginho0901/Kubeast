package api

import (
	"encoding/json"
	"os"
	"slices"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// The screen's savedClusters (frontend multiCluster.ts) reads the same table, so both name the same clusters.
func TestClusterRefsReadTheSharedCases(t *testing.T) {
	raw, err := os.ReadFile("testdata/cluster_refs_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name     string         `json:"name"`
		Variable model.Variable `json:"variable"`
		Clusters []string       `json:"clusters"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		var doc model.Dashboard
		doc.Spec.Variables = []model.Variable{c.Variable}
		if got := namedClusters(doc); !slices.Equal(got, c.Clusters) {
			t.Errorf("%s: %q, want %q", c.Name, got, c.Clusters)
		}
	}
}
