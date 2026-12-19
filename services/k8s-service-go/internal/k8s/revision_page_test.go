package k8s

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"testing"

	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// pagedRevisionAPI serves the ReplicaSets of one namespace in pages of two: every other one is owned by Deployment web.
func pagedRevisionAPI(t *testing.T) (*Service, *[]string) {
	t.Helper()
	var mu sync.Mutex
	asks := []string{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/apis/apps/v1/namespaces/shop/replicasets" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		mu.Lock()
		asks = append(asks, r.URL.Query().Get("limit")+"/"+r.URL.Query().Get("continue"))
		mu.Unlock()
		start := 0
		if c := r.URL.Query().Get("continue"); c != "" {
			start, _ = strconv.Atoi(c)
		}
		meta := map[string]any{}
		if start+2 < 6 {
			meta["continue"] = strconv.Itoa(start + 2)
		}
		items := []any{}
		for i := start; i < start+2 && i < 6; i++ {
			owner := "other"
			if i%2 == 0 {
				owner = "web"
			}
			items = append(items, map[string]any{
				"metadata": map[string]any{"name": "rs-" + strconv.Itoa(i), "namespace": "shop",
					"annotations":     map[string]any{"deployment.kubernetes.io/revision": strconv.Itoa(i + 1)},
					"ownerReferences": []any{map[string]any{"kind": "Deployment", "name": owner, "apiVersion": "apps/v1", "uid": "u"}}},
			})
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"kind": "ReplicaSetList", "apiVersion": "apps/v1", "metadata": meta, "items": items})
	}))
	t.Cleanup(srv.Close)
	k, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: k})
	return s, &asks
}

// The ReplicaSets of a namespace are read a page at a time, and only the Deployment's own are kept.
func TestOwnedReplicaSetsReadsInPagesAndKeepsOwned(t *testing.T) {
	s, asks := pagedRevisionAPI(t)
	list, err := s.ownedReplicaSets(context.Background(), "shop", "web")
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Items) != 3 || list.Items[0].Name != "rs-0" || list.Items[2].Name != "rs-4" {
		t.Fatalf("%v", list.Items)
	}
	if len(*asks) != 3 || (*asks)[0] != strconv.Itoa(timelinePageSize)+"/" {
		t.Fatalf("asks %v", *asks)
	}
}

// The ControllerRevisions of a StatefulSet or DaemonSet are read a page at a time too, and only the named workload's kept.
func TestOwnedControllerRevisionsReadsInPagesAndKeepsOwned(t *testing.T) {
	var asks int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asks++
		start, _ := strconv.Atoi(r.URL.Query().Get("continue"))
		meta := map[string]any{}
		if start+2 < 6 {
			meta["continue"] = strconv.Itoa(start + 2)
		}
		items := []any{}
		for i := start; i < start+2 && i < 6; i++ {
			name := "other"
			if i%3 == 0 {
				name = "db"
			}
			items = append(items, map[string]any{"metadata": map[string]any{"name": "cr-" + strconv.Itoa(i), "namespace": "shop",
				"ownerReferences": []any{map[string]any{"kind": "StatefulSet", "name": name, "apiVersion": "apps/v1", "uid": "u"}}}, "revision": i + 1})
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"kind": "ControllerRevisionList", "apiVersion": "apps/v1", "metadata": meta, "items": items})
	}))
	t.Cleanup(srv.Close)
	k, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: k})
	list, err := s.ownedControllerRevisions(context.Background(), "shop", "StatefulSet", "db")
	if err != nil || len(list.Items) != 2 || list.Items[0].Name != "cr-0" || list.Items[1].Name != "cr-3" || asks != 3 {
		t.Fatalf("items=%v asks=%d err=%v", list.Items, asks, err)
	}
}
