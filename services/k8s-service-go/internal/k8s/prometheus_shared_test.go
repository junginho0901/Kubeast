package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// seenQueries is a store that records every query it is asked.
type seenQueries struct {
	mu      sync.Mutex
	queries []string
}

func (q *seenQueries) server(t *testing.T) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q.mu.Lock()
		q.queries = append(q.queries, r.URL.Query().Get("query"))
		q.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[{"metric":{"cluster":"c1"},"value":[1700000000,"1"]}]}}`))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func (q *seenQueries) all() []string {
	q.mu.Lock()
	defer q.mu.Unlock()
	return append([]string(nil), q.queries...)
}

func sharedClusters(label1, label2 string) *mockRegistry {
	c1, c2 := extCluster("c1"), extCluster("c2")
	c1.PrometheusClusterLabel, c2.PrometheusClusterLabel = label1, label2
	return &mockRegistry{def: "c1", clusters: map[cluster.ID]cluster.Info{"c1": c1, "c2": c2}}
}

// Two clusters read the install's store; c2 has no cluster value. A person who may read c2 asks for c1's series by
// naming its label: nothing goes out, because the query would reach every cluster of the store.
func TestAnInstallStoreSharedWithAClusterWithoutAValueIsNotRead(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("PROMETHEUS_TENANT", "")
	store := &seenQueries{}
	t.Setenv("PROMETHEUS_URL", store.server(t).URL)
	s := newTestService(t, sharedClusters("c1", ""))

	_, err := s.PrometheusQuery(cluster.WithID(context.Background(), "c2"), `up{cluster="c1"}`)
	if err == nil {
		t.Fatalf("c2 has no cluster value and shares the store, yet the read went out as %q", store.all())
	}
	if !strings.Contains(err.Error(), "cluster value") {
		t.Errorf("the refusal does not say why: %v", err)
	}
	if got := store.all(); len(got) != 0 {
		t.Errorf("the store was asked %q", got)
	}
}

// The Check window reads the reason from the service: set for c2, empty for c1, and empty again once c2 has its value.
func TestThePrometheusProblemOfASharedStoreIsWhatTheCheckShows(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("PROMETHEUS_TENANT", "")
	store := &seenQueries{}
	t.Setenv("PROMETHEUS_URL", store.server(t).URL)
	reg := sharedClusters("c1", "")
	s := newTestService(t, reg)
	if why := s.PrometheusSharedProblem(cluster.WithID(context.Background(), "c1")); why != "" {
		t.Errorf("c1 has its value: %q", why)
	}
	if why := s.PrometheusSharedProblem(cluster.WithID(context.Background(), "c2")); !strings.Contains(why, "cluster value") {
		t.Errorf("c2 has none: %q", why)
	}
	c2 := reg.clusters["c2"]
	c2.PrometheusClusterLabel = "c2"
	reg.clusters["c2"] = c2
	s.Invalidate("c2")
	if why := s.PrometheusSharedProblem(cluster.WithID(context.Background(), "c2")); why != "" {
		t.Errorf("c2 was given its value: %q", why)
	}
}

// The cluster that has its value keeps reading, narrowed to itself; a store that holds one cluster needs no value.
func TestASharedStoreReadsOnForEveryClusterThatHasItsValue(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("PROMETHEUS_TENANT", "")
	store := &seenQueries{}
	t.Setenv("PROMETHEUS_URL", store.server(t).URL)

	s := newTestService(t, sharedClusters("c1", "c2"))
	for _, id := range []cluster.ID{"c1", "c2"} {
		if _, err := s.PrometheusQuery(cluster.WithID(context.Background(), id), `up`); err != nil {
			t.Fatalf("%s with its value: %v", id, err)
		}
	}
	for i, id := range []string{"c1", "c2"} {
		if got := store.all()[i]; !strings.Contains(got, `cluster="`+id+`"`) {
			t.Errorf("%s read %q, not narrowed to itself", id, got)
		}
	}

	one := &mockRegistry{def: "c1", clusters: map[cluster.ID]cluster.Info{"c1": extCluster("c1")}}
	alone := newTestService(t, one)
	if _, err := alone.PrometheusQuery(cluster.WithID(context.Background(), "c1"), `up`); err != nil {
		t.Fatalf("the only cluster of the store without a value: %v", err)
	}
}
