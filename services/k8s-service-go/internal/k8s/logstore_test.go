package k8s

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// logStoreServiceSearcher reads cluster idc's logs from the Loki Service loki/loki:3100 through s, as main wires it.
func logStoreServiceSearcher(t *testing.T, s *Service, timeout time.Duration) *logsearch.Searcher {
	t.Helper()
	searcher, err := logsearch.New(logsearch.Config{
		Enabled: true, Backend: "loki",
		Labels:       logsearch.Labels{Namespace: "k8s_namespace_name", Pod: "k8s_pod_name", Container: "k8s_container_name"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxLines: 100, Timeout: timeout, PerUserPerMinute: 20,
	})
	if err != nil {
		t.Fatal(err)
	}
	searcher.OwnStore = func(_ context.Context, id string) *logsearch.Store {
		if id == string(idc) {
			return &logsearch.Store{Service: &logsearch.ServiceRef{Namespace: "loki", Name: "loki", Port: 3100}}
		}
		return nil
	}
	searcher.ProxyClient = s.LogStoreProxyClient
	searcher.ProxyAllowed = s.MayProxyService
	return searcher
}

func readerOf(id cluster.ID, email string) context.Context {
	return auth.WithPayload(cluster.WithID(context.Background(), id), auth.TokenPayload{UserID: email, Email: email, Roles: map[string]string{string(id): "Read"}})
}

func reviewsIn(seen []identitySeen) (n int) {
	for _, r := range seen {
		if strings.HasSuffix(r.path, "/selfsubjectaccessreviews") {
			n++
		}
	}
	return n
}

// A person's answers to get pods/log and to get on the log store Service's services/proxy are asked once and
// remembered: a crowd of searches by one person asks the cluster once per question, another namespace or another
// person asks again.
func TestLogReadAccessAnswersAreRememberedPerPersonAndQuestion(t *testing.T) {
	api := &identityAPI{}
	s := identityService(t, api)
	reader := readerOf(idc, "reader@example.com")
	for i := 0; i < 5; i++ {
		if ok, err := s.MayReadPodLogs(reader, "shop"); !ok || err != nil {
			t.Fatalf("pods/log: %v %v", ok, err)
		}
		if ok, err := s.MayProxyService(reader, "loki", "loki:3100"); !ok || err != nil {
			t.Fatalf("services/proxy: %v %v", ok, err)
		}
	}
	if n := reviewsIn(api.take()); n != 2 {
		t.Fatalf("%d access reviews for five searches, want one per question", n)
	}
	if _, err := s.MayReadPodLogs(reader, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := s.MayReadPodLogs(readerOf(idc, "other@example.com"), "shop"); err != nil {
		t.Fatal(err)
	}
	seen := api.take()
	if n := reviewsIn(seen); n != 2 {
		t.Fatalf("%d access reviews for every namespace and another person, want 2", n)
	}
	if seen[1].user != "other@example.com" {
		t.Fatalf("the other person's question went as %q", seen[1].user)
	}
}

// A read of the log store Service that runs past its time is the store not answering, not the cluster: its call is
// recorded as taken and unanswered, never as one that did not reach the cluster, so the breaker does not count it.
func TestLogStoreServicePastItsTimeIsNotTheClusterUnreached(t *testing.T) {
	api := &identityAPI{proxyDelay: 5 * time.Second}
	s := identityService(t, api)
	reader := readerOf(idc, "reader@example.com")
	// the access answer is remembered first, so the only call recorded below is the read itself
	if ok, err := s.MayProxyService(reader, "loki", "loki:3100"); !ok || err != nil {
		t.Fatalf("services/proxy: %v %v", ok, err)
	}
	api.take()
	ctx, calls := WithClusterCalls(reader, idc, func() {})
	_, err := logStoreServiceSearcher(t, s, 200*time.Millisecond).Labels(ctx, logsearch.LabelsRequest{Cluster: string(idc), Namespace: "shop", Start: time.Now().Add(-time.Hour), End: time.Now()})
	if !errors.Is(err, logsearch.ErrTimeout) {
		t.Fatalf("%v, want ErrTimeout", err)
	}
	seen := api.take()
	if len(seen) != 1 || !strings.Contains(seen[0].path, "/services/loki:3100/proxy/") || seen[0].user != "reader@example.com" {
		t.Fatalf("requests %+v, want the one proxy read as the person", seen)
	}
	if calls.Unreached() || !calls.Unanswered() {
		t.Fatalf("unreached %v unanswered %v, want a call the cluster took and the store did not answer", calls.Unreached(), calls.Unanswered())
	}
}

// The clusters List gives with a log store URL are the searcher's own-store clusters, as main.go wires them, so
// features.logSearch.clusters (ClusterIDs, which the log search screen reads) lists one the chart's map leaves out.
func TestLogStoreClustersPutAListedOwnStoreInTheLogSearchFeature(t *testing.T) {
	s := &Service{registry: &mockRegistry{clusters: map[cluster.ID]cluster.Info{
		"own":   {ID: "own", Mode: cluster.ModeExternal, LogSearchURL: "http://loki.example:3100"},
		"blank": {ID: "blank", Mode: cluster.ModeExternal, LogSearchURL: "  "},
		"plain": extCluster("plain"),
	}}}
	searcher, err := logsearch.New(logsearch.Config{
		Enabled: true, Backend: "loki", URL: "http://loki.global:3100",
		Labels:       logsearch.Labels{Cluster: "k8s_cluster_name", Namespace: "k8s_namespace_name", Pod: "k8s_pod_name", Container: "k8s_container_name"},
		Clusters:     map[string]string{"self": "kubeast"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxLines: 100, Timeout: time.Second, PerUserPerMinute: 2,
	})
	if err != nil {
		t.Fatal(err)
	}
	searcher.OwnStoreClusters = s.LogStoreClusters
	if got := searcher.ClusterIDs(context.Background()); strings.Join(got, ",") != "own,self" {
		t.Fatalf("log search clusters %v, want own (its own store) and self (the chart's map)", got)
	}
}
