// gpu_dra_publication.go — whether the DRA drivers still publish the pools devices are held from.

package k8s

import (
	"context"
	"sort"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/fields"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/drarow"
)

const (
	draSlicePage  = 500
	draSlicePages = 20
	draPoolsShown = 20
)

// The slices have less than the dashboard's other side reads (gpuSideBudget): a list that does not answer leaves them
// their time, the time-slicing ConfigMaps asked after it among them.
var draSliceBudget = 5 * time.Second

// draPublication is what the GPU Dashboard says of the pools claims hold devices from: those no ResourceSlice of their
// driver publishes, not_read when the slices could not all be read, nil when every one is published or nothing is held.
// The kubelet deletes a driver's slices of its node 30 seconds after the driver's plugin there is gone (at once in
// Kubernetes 1.32), so a pool with none is what the API tells of a driver that is gone. It also deletes all of its
// node's when it starts, and a running driver publishes them again 30 seconds later (pkg/kubelet/cm/dra,
// dynamic-resource-allocation/resourceslice DefaultSyncDelay): who is told of a pool is told of that too. The slices are
// listed, a page at a time and at most draSlicePages of them, only when a device is held: those of its driver when one
// driver holds them all. A page past the first takes its place among bigReadSlots.
func (s *Service) draPublication(ctx context.Context, claims []unstructured.Unstructured) map[string]interface{} {
	held := drarow.HeldDevices(claims)
	if len(held) == 0 {
		return nil
	}
	missing := make(map[drarow.HeldPool]int, len(held))
	for k, n := range held {
		missing[k] = n
	}
	ctx, cancel := context.WithTimeout(ctx, draSliceBudget)
	defer cancel()
	gvr := s.draGVR(ctx, "resourceslices")
	opts := metav1.ListOptions{Limit: draSlicePage, FieldSelector: oneDriver(held)}
	var read pagedRead
	defer read.done()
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
		if len(missing) == 0 || page+1 >= draSlicePages {
			continue
		}
		if err := read.nextPage(ctx); err != nil {
			return map[string]interface{}{"not_read": true}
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

// oneDriver selects the slices of the driver that holds every held pool, "" (all of them) with more than one.
func oneDriver(held map[drarow.HeldPool]int) string {
	driver := ""
	for k := range held {
		if driver != "" && k.Driver != driver {
			return ""
		}
		driver = k.Driver
	}
	return fields.OneTermEqualSelector("spec.driver", driver).String()
}
