package k8s

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/rest"
)

// The dashboard names the drivers' pools that claims hold devices from and no ResourceSlice publishes any more, says
// when the slices were not read, and reads them only where a device is held.
func TestGPUDashboard_DRAPublication(t *testing.T) {
	list := func(kind, items string) map[string]any {
		return map[string]any{"apiVersion": "resource.k8s.io/v1", "kind": kind, "metadata": map[string]any{}, "items": json.RawMessage("[" + items + "]")}
	}
	const slices, claims = "/apis/resource.k8s.io/v1/resourceslices", "/apis/resource.k8s.io/v1/resourceclaims"
	held := list("ResourceClaimList", draMade+","+draIdle)
	cases := []struct {
		name    string
		objects map[string]any
		want    any
		reads   int
	}{
		{"published", map[string]any{claims: held, slices: list("ResourceSliceList", draSlice)}, nil, 1},
		{"another pool's slice only", map[string]any{claims: held, slices: list("ResourceSliceList", strings.ReplaceAll(draSlice, `"name":"n1","generation"`, `"name":"n2","generation"`))},
			map[string]interface{}{"total": 1, "unpublished": []map[string]interface{}{{"driver": "gpu.example.com", "pool": "n1", "devices": 1}}}, 1},
		{"no slice at all", map[string]any{claims: held, slices: list("ResourceSliceList", "")},
			map[string]interface{}{"total": 1, "unpublished": []map[string]interface{}{{"driver": "gpu.example.com", "pool": "n1", "devices": 1}}}, 1},
		{"slices refused", map[string]any{claims: held}, map[string]interface{}{"not_read": true}, 1},
		{"nothing held", map[string]any{claims: list("ResourceClaimList", draIdle), slices: list("ResourceSliceList", "")}, nil, 0},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			c.objects["/api/v1/nodes"] = corev1.NodeList{}
			c.objects["/api/v1/pods"] = corev1.PodList{}
			api := &listAPI{objects: c.objects, refused: map[string]bool{}}
			if c.name == "slices refused" {
				api.refused[slices] = true
			}
			s := api.serve(t)
			host := s.defaultBundle.Load().clientset.CoreV1().RESTClient().Get().URL()
			// listAPI sets the typed client only; the claims and slices are read with the dynamic one
			b := s.defaultBundle.Load()
			dyn, err := dynamic.NewForConfig(&rest.Config{Host: host.Scheme + "://" + host.Host})
			if err != nil {
				t.Fatal(err)
			}
			s.defaultBundle.Store(&clientBundle{clientset: b.clientset, dynamic: dyn})
			s.resolveCache = map[string]resolvedEntry{}
			for _, r := range []string{"deviceclasses", "resourceclaims", "resourceslices"} {
				s.resolveCache["default|resource.k8s.io/"+r] = resolvedEntry{ok: true, at: time.Now(),
					res: resolvedResource{GVR: schema.GroupVersionResource{Group: "resource.k8s.io", Version: "v1", Resource: r}}}
			}
			if c.reads > 0 {
				// without asking for it the slices are not listed (GPU Nodes, GPU Pods)
				plain, err := s.GetGPUDashboard(context.Background())
				if _, said := plain["dra_publication"]; err != nil || said || countPath(api.paths, slices) != 0 {
					t.Fatalf("not asked: %v %v %v", plain["dra_publication"], api.paths, err)
				}
			}
			res, err := s.GetGPUDashboardAndDRAPublication(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			got, said := res["dra_publication"]
			if said != (c.want != nil) || (said && !reflect.DeepEqual(got, c.want)) {
				t.Fatalf("dra_publication %#v, want %#v", got, c.want)
			}
			if reads := countPath(api.paths, slices); reads != c.reads {
				t.Fatalf("resourceslices read %d times, want %d", reads, c.reads)
			}
		})
	}
}

// The slices are read page after page: a pool whose slice is on a later page is published, and one not found within
// draSlicePages pages is not read, not unpublished.
func TestDRAPublication_Pages(t *testing.T) {
	var claim unstructured.Unstructured
	if err := json.Unmarshal([]byte(draMade), &claim); err != nil {
		t.Fatal(err)
	}
	other := strings.ReplaceAll(draSlice, `"n1"`, `"n2"`)
	for _, c := range []struct {
		name  string
		pages int // the held pool's slice is on the last of them
		want  map[string]interface{}
		reads int
	}{
		{"on the second page", 2, nil, 2},
		{"on the last page read", draSlicePages, nil, draSlicePages},
		{"after the last page read", draSlicePages + 1, map[string]interface{}{"not_read": true}, draSlicePages},
	} {
		t.Run(c.name, func(t *testing.T) {
			var reads atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				reads.Add(1)
				page, _ := strconv.Atoi(r.URL.Query().Get("continue"))
				if limit := r.URL.Query().Get("limit"); limit != strconv.Itoa(draSlicePage) {
					t.Errorf("page %d asked with limit %q, want %d", page, limit, draSlicePage)
				}
				meta, item := fmt.Sprintf(`{"continue":"%d"}`, page+1), other
				if page == c.pages-1 {
					meta, item = "{}", draSlice
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = fmt.Fprintf(w, `{"apiVersion":"resource.k8s.io/v1","kind":"ResourceSliceList","metadata":%s,"items":[%s]}`, meta, item)
			}))
			defer srv.Close()
			// no client-side rate limit: the default 5 a second would make the 20 pages wait
			dyn, err := dynamic.NewForConfig(&rest.Config{Host: srv.URL, QPS: -1})
			if err != nil {
				t.Fatal(err)
			}
			s := &Service{resolveCache: map[string]resolvedEntry{"default|resource.k8s.io/resourceslices": {ok: true, at: time.Now(),
				res: resolvedResource{GVR: schema.GroupVersionResource{Group: "resource.k8s.io", Version: "v1", Resource: "resourceslices"}}}}}
			s.defaultBundle.Store(&clientBundle{dynamic: dyn})
			got := s.draPublication(context.Background(), []unstructured.Unstructured{claim})
			if !reflect.DeepEqual(got, c.want) {
				t.Errorf("%#v, want %#v", got, c.want)
			}
			if n := int(reads.Load()); n != c.reads {
				t.Errorf("%d pages read, want %d", n, c.reads)
			}
		})
	}
}

func countPath(paths []string, path string) (n int) {
	for _, p := range paths {
		if p == path {
			n++
		}
	}
	return n
}

// The slice list has its own time and a place among the big reads past its first page: one that does not answer, or
// that waits for a place too long, says not read with the dashboard's time left, and one driver's slices are asked by
// their driver.
func TestDRAPublication_Waits(t *testing.T) {
	var claim unstructured.Unstructured
	if err := json.Unmarshal([]byte(draMade), &claim); err != nil {
		t.Fatal(err)
	}
	old := draSliceBudget
	draSliceBudget = 200 * time.Millisecond
	t.Cleanup(func() { draSliceBudget = old })
	for _, hang := range []bool{true, false} {
		var reads atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			reads.Add(1)
			if got := r.URL.Query().Get("fieldSelector"); got != "spec.driver=gpu.example.com" {
				t.Errorf("field selector %q", got)
			}
			if hang {
				<-r.Context().Done()
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"apiVersion":"resource.k8s.io/v1","kind":"ResourceSliceList","metadata":{"continue":"1"},"items":[]}`))
		}))
		defer srv.Close()
		dyn, err := dynamic.NewForConfig(&rest.Config{Host: srv.URL, QPS: -1})
		if err != nil {
			t.Fatal(err)
		}
		s := &Service{resolveCache: map[string]resolvedEntry{"default|resource.k8s.io/resourceslices": {ok: true, at: time.Now(),
			res: resolvedResource{GVR: schema.GroupVersionResource{Group: "resource.k8s.io", Version: "v1", Resource: "resourceslices"}}}}}
		s.defaultBundle.Store(&clientBundle{dynamic: dyn})
		var held []func()
		if !hang {
			for range bigReadSlots.Cap() {
				release, err := bigReadSlots.Take(context.Background())
				if err != nil {
					t.Fatal(err)
				}
				held = append(held, release)
			}
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		got := s.draPublication(ctx, []unstructured.Unstructured{claim})
		for _, release := range held {
			release()
		}
		if !reflect.DeepEqual(got, map[string]interface{}{"not_read": true}) || ctx.Err() != nil || reads.Load() != 1 {
			t.Errorf("hang %v: %#v, the caller's time %v, %d pages", hang, got, ctx.Err(), reads.Load())
		}
		cancel()
	}
}
