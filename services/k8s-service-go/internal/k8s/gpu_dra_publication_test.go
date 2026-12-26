package k8s

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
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
			res, err := s.GetGPUDashboard(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			got, said := res["dra_publication"]
			if said != (c.want != nil) || (said && !reflect.DeepEqual(got, c.want)) {
				t.Fatalf("dra_publication %#v, want %#v", got, c.want)
			}
			reads := 0
			for _, p := range api.paths {
				if p == slices {
					reads++
				}
			}
			if reads != c.reads {
				t.Fatalf("resourceslices read %d times, want %d", reads, c.reads)
			}
		})
	}
}
