package logsearch

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// A registered store at an address with no cluster value is asked the hook before anything is sent; the hook's refusal
// is the read's answer, and a store with a value, a Service or the install's is never asked.
func TestAStoreSharedWithoutAValueIsRefusedBeforeAnyRequest(t *testing.T) {
	own := []NamedStore{{Name: "app", Default: true, Store: Store{URL: "http://app.invalid:3100", Registered: true, Kind: "loki"}}}
	s := storesSearcher(t, false, own)
	var asked []string
	s.SharedRefusal = func(_ context.Context, id string, st Store) error {
		asked = append(asked, id+" "+st.URL)
		return cluster.ErrSharedStoreNoValue
	}
	req := LabelsRequest{Cluster: "c", Start: time.Now().Add(-time.Hour), End: time.Now()}

	if _, err := s.Labels(context.Background(), req); !errors.Is(err, cluster.ErrSharedStoreNoValue) {
		t.Fatalf("the read of a store shared with no value: %v", err)
	}
	if len(asked) != 1 || asked[0] != "c http://app.invalid:3100" {
		t.Fatalf("the hook was asked %q", asked)
	}

	asked = nil
	named := []NamedStore{{Name: "app", Default: true, Store: Store{URL: "http://app.invalid:3100", Registered: true, Kind: "loki", ClusterLabel: "c"}}}
	s = storesSearcher(t, false, named)
	s.SharedRefusal = func(context.Context, string, Store) error {
		asked = append(asked, "x")
		return cluster.ErrSharedStoreNoValue
	}
	if _, err := s.Labels(context.Background(), req); errors.Is(err, cluster.ErrSharedStoreNoValue) || len(asked) != 0 {
		t.Fatalf("a store with this cluster's value was held to the rule: %v %q", err, asked)
	}
}

// The install's store is asked about too when the cluster reads it with no value, or with a value and no label to carry
// it; it is not when the read names the cluster.
func TestTheInstallStoreIsAskedWhenTheReadNamesNoCluster(t *testing.T) {
	ask := func(cfg Config) []string {
		s, err := New(cfg)
		if err != nil {
			t.Fatal(err)
		}
		var asked []string
		s.SharedRefusal = func(_ context.Context, id string, st Store) error {
			asked = append(asked, id+" "+st.URL)
			return cluster.ErrSharedStoreNoValue
		}
		_, err = s.Labels(context.Background(), LabelsRequest{Cluster: "c", Start: time.Now().Add(-time.Hour), End: time.Now()})
		if len(asked) > 0 && !errors.Is(err, cluster.ErrSharedStoreNoValue) {
			t.Errorf("the refusal was not the answer: %v", err)
		}
		return asked
	}

	named := testConfig("http://install.invalid:3100")
	named.Clusters = map[string]string{"c": "c"}
	if got := ask(named); len(got) != 0 {
		t.Errorf("a read that names its cluster was asked about: %q", got)
	}

	noLabel := named
	noLabel.Labels.Cluster = ""
	if got := ask(noLabel); len(got) != 1 || got[0] != "c http://install.invalid:3100" {
		t.Errorf("a store with no cluster label, asked %q", got)
	}
}
