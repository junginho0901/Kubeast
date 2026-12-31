package k8s

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

// What a describe reads after its object does not wait for the events, nor the events for it: the list of events here
// ends only once that later read has come.
func TestADescribesLaterReadRunsBesideItsEvents(t *testing.T) {
	const object = `{"metadata":{"name":"web","namespace":"shop","uid":"u"},"spec":{"selector":{"matchLabels":{"app":"web"}}}}`
	for kind, c := range map[string]struct {
		later    string // a part of the later read's path
		describe func(s *Service, ctx context.Context) (map[string]interface{}, error)
		read     string // the key the later read fills
	}{
		"StatefulSet": {"/pods", func(s *Service, ctx context.Context) (map[string]interface{}, error) {
			return s.DescribeStatefulSet(ctx, "shop", "web")
		}, "owned_pods"},
		"DaemonSet": {"/pods", func(s *Service, ctx context.Context) (map[string]interface{}, error) {
			return s.DescribeDaemonSet(ctx, "shop", "web")
		}, "owned_pods"},
		"ReplicaSet": {"/pods", func(s *Service, ctx context.Context) (map[string]interface{}, error) {
			return s.DescribeReplicaSet(ctx, "shop", "web")
		}, "owned_pods"},
		"CronJob": {"/jobs", func(s *Service, ctx context.Context) (map[string]interface{}, error) {
			return s.DescribeCronJob(ctx, "shop", "web")
		}, "owned_jobs"},
		"PersistentVolumeClaim": {"/proxy/", func(s *Service, ctx context.Context) (map[string]interface{}, error) {
			return s.DescribePVC(ctx, "shop", "web")
		}, "usage_unread"},
	} {
		t.Run(kind, func(t *testing.T) {
			came := make(chan struct{})
			arrived := sync.OnceFunc(func() { close(came) })
			s := proxyServing(t, func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch {
				case strings.HasSuffix(r.URL.Path, "/events"):
					select {
					case <-came:
					case <-time.After(3 * time.Second):
						t.Error("the later read waited for the events")
					}
					_, _ = w.Write([]byte(`{"items":[]}`))
				case strings.Contains(r.URL.Path, c.later):
					arrived()
					_, _ = w.Write([]byte(`{"items":[]}`))
				case strings.HasSuffix(r.URL.Path, "/web"):
					_, _ = w.Write([]byte(object))
				default:
					_, _ = w.Write([]byte(`{"items":[]}`))
				}
			})
			got, err := c.describe(s, context.Background())
			if err != nil {
				t.Fatal(err)
			}
			if _, ok := got[c.read]; !ok || got["events"] == nil {
				t.Errorf("%s %v, events %v", c.read, got[c.read], got["events"])
			}
		})
	}
}
