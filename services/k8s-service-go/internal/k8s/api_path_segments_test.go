package k8s

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// The reads that write their own API path take a namespace or a name as one segment of it: one that leaves its place is
// refused as bad input, and the cluster is not asked.
func TestAPIPathReadsRefuseAWordThatIsNotOneSegment(t *testing.T) {
	var mu sync.Mutex
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		asked = append(asked, r.URL.Path)
		mu.Unlock()
		w.WriteHeader(http.StatusNotFound)
	}))
	t.Cleanup(srv.Close)
	info := extCluster("a")
	info.KubeconfigBlob = strings.Replace(testKubeconfig, "https://127.0.0.1:6443", srv.URL, 1)
	s := newTestService(t, &mockRegistry{def: "a", clusters: map[cluster.ID]cluster.Info{"a": info}})
	ctx := context.Background()
	configmaps := schema.GroupVersionResource{Version: "v1", Resource: "configmaps"}
	for _, word := range []string{"shop/secrets", "..", ".", "shop%2Fsecrets"} {
		for name, read := range map[string]func() error{
			"table page": func() error {
				_, err := s.tablePage(ctx, configmaps, "ConfigMap", word, metav1.ListOptions{})
				return err
			},
			"metadata list": func() error {
				return s.eachMetadataIn(ctx, []string{"api", "v1"}, word, "configmaps", func(*metav1.ObjectMeta) {})
			},
			"pod metrics": func() error {
				_, err := s.podMetricsIn(ctx, word)
				return err
			},
			"pod metric items": func() error {
				_, err := s.podMetricItems(ctx, word)
				return err
			},
			"custom resource namespace": func() error {
				_, err := s.customResourceObjectTable(ctx, "a.example.com", "v1", "widgets", word, "one")
				return err
			},
			"custom resource group": func() error {
				_, err := s.customResourceTable(ctx, word, "v1", "widgets")
				return err
			},
		} {
			if err := read(); !errors.Is(err, ErrBadInput) {
				t.Errorf("%s of %q: %v", name, word, err)
			}
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if len(asked) > 0 {
		t.Errorf("the cluster was asked for %q", asked)
	}
}
