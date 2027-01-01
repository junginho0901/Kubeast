// resource_graph_fetch.go — resource-graph 빌드에 필요한 K8s 리소스 병렬 fetch (네임스페이스를 고르면 그 네임스페이스마다).
//
// resource_graph.go 에서 분리. 20개 K8s 리스트 호출 (Namespaced 18 + Cluster-scoped 2)
// 을 goroutine fan-out 으로 동시 수행. 첫 에러를 firstErr 로 보존.

package k8s

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"sync"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

// fetchResourceGraphData fetches all Kubernetes resources used in the resource
// graph in parallel goroutines. Returns the first error other than Forbidden.
func (s *Service) fetchResourceGraphData(ctx context.Context, namespaces []string) (*rgResources, error) {
	var place graphPlace
	defer place.done()
	return s.readResourceGraph(ctx, namespaces, &place)
}

// readResourceGraph is the fetch with the caller's place, which it keeps while it builds from what was read. The pods
// are asked first: a second page of them makes the graph wait for its place before anything else is read.
func (s *Service) readResourceGraph(ctx context.Context, namespaces []string, place *graphPlace) (*rgResources, error) {
	// One list across the cluster with no namespace chosen, else one per chosen namespace: a namespace-scoped
	// grant reaches its namespaces only, and a large cluster's other namespaces are not read.
	targets := namespaces
	if len(targets) == 0 {
		targets = []string{""}
	}

	res := rgResources{gitops: s.gitops}
	var mu sync.Mutex
	var wg sync.WaitGroup
	var firstErr error

	// A kind the identity may not list is left out of the graph and named in res.forbidden — with the
	// namespaces when only some of the chosen ones refused it; any other error fails the graph.
	fetch := func(kind string, fn func(ns string) error) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var refused []string
			for _, ns := range targets {
				if err := fn(ns); err != nil {
					if apierrors.IsForbidden(err) {
						refused = append(refused, ns)
						continue
					}
					mu.Lock()
					if firstErr == nil {
						firstErr = fmt.Errorf("%s: %w", kind, err)
					}
					mu.Unlock()
					return
				}
			}
			mu.Lock()
			defer mu.Unlock()
			switch {
			case len(refused) == len(targets):
				res.forbidden = append(res.forbidden, kind)
			case len(refused) > 0:
				res.forbidden = append(res.forbidden, kind+" ("+strings.Join(refused, ", ")+")")
			}
		}()
	}
	// cluster-scoped kinds are listed once
	fetchCluster := func(kind string, fn func() error) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := fn(); err != nil {
				mu.Lock()
				defer mu.Unlock()
				if apierrors.IsForbidden(err) {
					res.forbidden = append(res.forbidden, kind)
				} else if firstErr == nil {
					firstErr = fmt.Errorf("%s: %w", kind, err)
				}
			}
		}()
	}

	// --- Namespaced resources ---
	// closed once the graph is known to be of one page, or has its place
	sized := make(chan struct{})
	known := sync.OnceFunc(func() { close(sized) })
	// counted, not named: a namespace may be chosen twice
	podLists := 0
	// the pods' own, set before the other kinds' ctx is
	podCtx := ctx
	fetch("Pod", func(ns string) (err error) {
		podLists++
		defer func() {
			if podLists == len(targets) || (err != nil && !apierrors.IsForbidden(err)) {
				known()
			}
		}()
		if rows, ok, err := s.watchedGraphPods(podCtx, ns, place); err != nil {
			return err
		} else if ok {
			// it has its place: the other kinds need not wait for the namespaces after this one
			if place.release != nil {
				known()
			}
			mu.Lock()
			res.pods = append(res.pods, rows...)
			mu.Unlock()
			return nil
		}
		// podListChunk at a time, each page cut to rgPod, so a large cluster is never held whole
		var pods []rgPod
		client := s.clientsetCtx(podCtx).CoreV1().Pods(ns)
		// once the graph has its place its pages are turnGraphPages: in the line with the other screens', or behind them
		// while the applications' screens fill it, and then its place is given up by time (graphPagesPlace)
		asked := podCtx
		if place.release != nil {
			asked = behind(podCtx, turnGraphPages)
		}
		err = eachPageAfter(graphPagesPlace(podCtx, s.clientsetCtx(podCtx).CoreV1().RESTClient()), metav1.ListOptions{Limit: podListChunk}, func(o metav1.ListOptions) (*corev1.PodList, error) {
			return client.List(asked, o)
		}, func(l *corev1.PodList) {
			for i := range l.Items {
				p := &l.Items[i]
				pod := toRGPod(p)
				if s.gitops.TrackingAnnotation != gitops.DefaultTrackingAnnotation {
					pod.marks = podMarks(p.Annotations, s.gitops.TrackingAnnotation)
				}
				pods = append(pods, pod)
			}
		}, func() error {
			// before eachPageAfter takes a place among bigReadSlots: never the other way round
			defer known()
			if err := place.take(podCtx); err != nil {
				return err
			}
			asked = behind(podCtx, turnGraphPages)
			return nil
		})
		if err != nil {
			return err
		}
		mu.Lock()
		res.pods = append(res.pods, pods...)
		mu.Unlock()
		return nil
	})
	<-sized
	// a graph of more than a page asks the rest as a large graph too; a small one stands with the other screens
	if place.release != nil {
		ctx = behind(ctx, turnGraphLists)
	}

	fetch("Service", func(ns string) error {
		list, err := s.clientsetCtx(ctx).CoreV1().Services(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		mu.Lock()
		res.services = append(res.services, list.Items...)
		mu.Unlock()
		return nil
	})

	fetch("ConfigMap", func(ns string) error {
		list, err := s.clientsetCtx(ctx).CoreV1().ConfigMaps(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		mu.Lock()
		res.configMaps = append(res.configMaps, list.Items...)
		mu.Unlock()
		return nil
	})

	fetch("Secret", func(ns string) error {
		list, err := s.clientsetCtx(ctx).CoreV1().Secrets(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		mu.Lock()
		res.secrets = append(res.secrets, list.Items...)
		mu.Unlock()
		return nil
	})

	fetch("PersistentVolumeClaim", func(ns string) error {
		list, err := s.clientsetCtx(ctx).CoreV1().PersistentVolumeClaims(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		mu.Lock()
		res.pvcs = append(res.pvcs, list.Items...)
		mu.Unlock()
		return nil
	})

	fetch("Ingress", func(ns string) error {
		list, err := s.clientsetCtx(ctx).NetworkingV1().Ingresses(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		mu.Lock()
		res.ingresses = append(res.ingresses, list.Items...)
		mu.Unlock()
		return nil
	})

	fetch("RoleBinding", func(ns string) error {
		list, err := s.clientsetCtx(ctx).RbacV1().RoleBindings(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		mu.Lock()
		res.roleBindings = append(res.roleBindings, list.Items...)
		mu.Unlock()
		return nil
	})

	fetch("ServiceAccount", func(ns string) error {
		list, err := s.clientsetCtx(ctx).CoreV1().ServiceAccounts(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		mu.Lock()
		res.serviceAccounts = append(res.serviceAccounts, list.Items...)
		mu.Unlock()
		return nil
	})

	fetch("ReplicaSet", func(ns string) error {
		list, err := s.clientsetCtx(ctx).AppsV1().ReplicaSets(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		// cut here, so that the list is let go before the next namespace is read
		sets := make([]rgReplicaSet, len(list.Items))
		for i := range list.Items {
			sets[i] = toRGReplicaSet(&list.Items[i], s.gitops.TrackingAnnotation)
		}
		mu.Lock()
		res.replicaSets = append(res.replicaSets, sets...)
		mu.Unlock()
		return nil
	})

	fetch("Deployment", func(ns string) error {
		list, err := s.clientsetCtx(ctx).AppsV1().Deployments(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		mu.Lock()
		res.deployments = append(res.deployments, list.Items...)
		mu.Unlock()
		return nil
	})

	fetch("StatefulSet", func(ns string) error {
		list, err := s.clientsetCtx(ctx).AppsV1().StatefulSets(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		mu.Lock()
		res.statefulSets = append(res.statefulSets, list.Items...)
		mu.Unlock()
		return nil
	})

	fetch("DaemonSet", func(ns string) error {
		list, err := s.clientsetCtx(ctx).AppsV1().DaemonSets(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		mu.Lock()
		res.daemonSets = append(res.daemonSets, list.Items...)
		mu.Unlock()
		return nil
	})

	fetch("Job", func(ns string) error {
		list, err := s.clientsetCtx(ctx).BatchV1().Jobs(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		mu.Lock()
		res.jobs = append(res.jobs, list.Items...)
		mu.Unlock()
		return nil
	})

	fetch("CronJob", func(ns string) error {
		list, err := s.clientsetCtx(ctx).BatchV1().CronJobs(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		mu.Lock()
		res.cronJobs = append(res.cronJobs, list.Items...)
		mu.Unlock()
		return nil
	})

	fetch("HorizontalPodAutoscaler", func(ns string) error {
		list, err := s.clientsetCtx(ctx).AutoscalingV2().HorizontalPodAutoscalers(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		mu.Lock()
		res.hpas = append(res.hpas, list.Items...)
		mu.Unlock()
		return nil
	})

	fetch("NetworkPolicy", func(ns string) error {
		list, err := s.clientsetCtx(ctx).NetworkingV1().NetworkPolicies(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		mu.Lock()
		res.networkPolicies = append(res.networkPolicies, list.Items...)
		mu.Unlock()
		return nil
	})

	fetch("EndpointSlice", func(ns string) error {
		list, err := s.clientsetCtx(ctx).DiscoveryV1().EndpointSlices(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		mu.Lock()
		res.endpointSlices = append(res.endpointSlices, list.Items...)
		mu.Unlock()
		return nil
	})

	// --- Cluster-scoped resources ---
	fetchCluster("PersistentVolume", func() error {
		list, err := s.clientsetCtx(ctx).CoreV1().PersistentVolumes().List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		mu.Lock()
		res.pvs = append(res.pvs, list.Items...)
		mu.Unlock()
		return nil
	})

	fetchCluster("StorageClass", func() error {
		list, err := s.clientsetCtx(ctx).StorageV1().StorageClasses().List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		mu.Lock()
		res.storageClasses = append(res.storageClasses, list.Items...)
		mu.Unlock()
		return nil
	})

	wg.Wait()
	if firstErr != nil {
		return nil, firstErr
	}
	sort.Strings(res.forbidden)
	return &res, nil
}
