package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/signallinks"
)

// A click's link goes through the pool with the request's cluster named to the rules: the span's logs link of a
// VictoriaLogs cluster beside a Loki one is LogsQL and says so, the Loki cluster's names no store.
func TestAPoolsSpanLogsLinkIsOfTheRequestedClustersLogStore(t *testing.T) {
	poolLogsLinks(t, `{"mode":"auto"}`, map[string]string{"self": "", "other": signallinks.StoreVictoriaLogs}, nil)
}

// A query written by hand is the installation's language (Loki here): the link of the VictoriaLogs cluster is off
// with a reason and the Loki cluster's stays on.
func TestAPoolsWrittenLogsQueryIsOffOnAClusterOfAnotherLogStoreKind(t *testing.T) {
	written := `{"mode":"manual","manual":{"logs":{"tags":[{"key":"k8s.namespace.name","value":"k8s_namespace_name"},{"key":"k8s.pod.name","value":"k8s_pod_name"}],"query":"{${__tags}} |= \"x\""}}}`
	poolLogsLinks(t, written, map[string]string{"self": "", "other": ""}, map[string]bool{"self": true, "other": false})
}

func poolLogsLinks(t *testing.T, rules string, wantStore map[string]string, wantOn map[string]bool) {
	t.Helper()
	loki := newMixStore(t, func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"status": "success", "data": []string{"k8s_cluster_name", "k8s_namespace_name", "k8s_pod_name", "k8s_container_name", "service_name"}})
	})
	vl := newMixStore(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"values":[{"value":"k8s.cluster.name","hits":1},{"value":"k8s.namespace.name","hits":1},{"value":"k8s.pod.name","hits":1},{"value":"k8s.container.name","hits":1},{"value":"service.name","hits":1}]}`))
	})
	s, err := logsearch.New(logsearch.Config{
		Enabled: true, Backend: "loki", URL: loki.srv.URL,
		Labels:       logsearch.Labels{Cluster: "k8s_cluster_name", Namespace: "k8s_namespace_name", Pod: "k8s_pod_name", Container: "k8s_container_name"},
		Clusters:     map[string]string{"self": "kubeast"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxLines: 100, Timeout: time.Second, PerUserPerMinute: 20,
	})
	if err != nil {
		t.Fatal(err)
	}
	s.OwnStore = func(_ context.Context, id string) *logsearch.Store {
		if id == "other" {
			return &logsearch.Store{URL: vl.srv.URL, Kind: "victorialogs", ClusterLabel: "kubeast-other"}
		}
		return nil
	}
	f := &logSearchFixture{store: &memAudit{}}
	f.h = &Handler{auditStore: f.store}
	f.h.SetLogSearch(s)
	f.h.logSearchCanI = func(context.Context, string) (bool, error) { return true, nil }
	links, err := signallinks.Parse(rules)
	if err != nil {
		t.Fatal(err)
	}
	pool := NewQueryPool(f.h, QueryPoolOptions{SignalLinks: links})
	for id, want := range wantStore {
		w := httptest.NewRecorder()
		r := logSearchRequestAs(spanQuery("spanToLogs", "apps", "web-1"), id, "", logqlUser)
		r.Header.Set("Authorization", "Bearer token-of-"+logqlUser.UserID)
		pool.LogSearchStatus(w, r)
		if w.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", id, w.Code, w.Body)
		}
		var a struct {
			Link struct {
				Logs struct {
					On     bool   `json:"on"`
					Store  string `json:"store"`
					Reason string `json:"reason"`
				} `json:"logs"`
			} `json:"link"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &a); err != nil {
			t.Fatal(err)
		}
		on := true
		if wantOn != nil {
			on = wantOn[id]
		}
		if a.Link.Logs.On != on || a.Link.Logs.Store != want {
			t.Fatalf("%s: store %q, want %q: %s", id, a.Link.Logs.Store, want, w.Body)
		}
		if wantOn != nil && !on {
			if !strings.Contains(a.Link.Logs.Reason, "LogQL") || !strings.Contains(a.Link.Logs.Reason, "VictoriaLogs") {
				t.Fatalf("%s: reason %q names neither LogQL nor VictoriaLogs: %s", id, a.Link.Logs.Reason, w.Body)
			}
		}
	}
}
