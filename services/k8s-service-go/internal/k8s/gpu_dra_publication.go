// gpu_dra_publication.go — whether the DRA drivers still publish the pools devices are held from.

package k8s

import (
	"context"
	"sort"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/drarow"
)

const (
	draSlicePage  = 500
	draSlicePages = 20
	draPoolsShown = 20
)

// draPublication is what the GPU Dashboard says of the pools claims hold devices from: those no ResourceSlice of their
// driver publishes, not_read when the slices could not all be read, nil when every one is published or nothing is held.
// The kubelet deletes a node's slices 30 seconds after the driver's plugin there stops answering (Kubernetes
// pkg/kubelet/cm/dra), so a pool with none is what the API tells of a driver that is gone. The slices are listed, a
// page at a time and at most draSlicePages of them, only when a device is held.
func (s *Service) draPublication(ctx context.Context, claims []unstructured.Unstructured) map[string]interface{} {
	held := drarow.HeldDevices(claims)
	if len(held) == 0 {
		return nil
	}
	missing := make(map[drarow.HeldPool]int, len(held))
	for k, n := range held {
		missing[k] = n
	}
	gvr := s.draGVR(ctx, "resourceslices")
	opts := metav1.ListOptions{Limit: draSlicePage}
	for page := 0; len(missing) > 0; page++ {
		if page == draSlicePages {
			return map[string]interface{}{"not_read": true}
		}
		list, err := s.ListResources(ctx, gvr, "", opts)
		if err != nil {
			return map[string]interface{}{"not_read": true}
		}
		for i := range list.Items {
			delete(missing, drarow.SlicePool(&list.Items[i]))
		}
		if opts.Continue = list.GetContinue(); opts.Continue == "" {
			break
		}
	}
	if len(missing) == 0 {
		return nil
	}
	pools := make([]drarow.HeldPool, 0, len(missing))
	for k := range missing {
		pools = append(pools, k)
	}
	sort.Slice(pools, func(a, b int) bool {
		if pools[a].Driver != pools[b].Driver {
			return pools[a].Driver < pools[b].Driver
		}
		return pools[a].Pool < pools[b].Pool
	})
	rows := []map[string]interface{}{}
	for _, k := range pools[:min(len(pools), draPoolsShown)] {
		rows = append(rows, map[string]interface{}{"driver": k.Driver, "pool": k.Pool, "devices": missing[k]})
	}
	return map[string]interface{}{"unpublished": rows, "total": len(pools)}
}
