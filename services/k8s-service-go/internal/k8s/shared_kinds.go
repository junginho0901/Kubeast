package k8s

import (
	"context"
	"errors"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/cache"
)

var (
	// errNotOfTheKind is an informer's object of another type than its kind (a feed passes it).
	errNotOfTheKind = errors.New("not an object of the informer's kind")
	// errNoSharedIdentity: requests do not go out as the person here, so a watch of kubeast:cache would serve answers
	// that are not theirs.
	errNoSharedIdentity = errors.New("shared watches need requests sent as the person (auth.impersonation.enabled)")
)

// SharedWatchConfig (ws.SharedUpstream) is the REST config of the cluster in ctx as kubeast:cache, the identity the
// overview informers watch as (view and kubeast:cluster-reader), for the watch a hub of the cluster's kinds keeps: the
// cluster's own config with that identity pinned and none of a person's, its rate the informers' (limiter="cache").
// Callers must not change it. An error while requests do not go out as the person: kubeast:cache would then be
// Kubeast's own identity, and the persons' answers Kubeast's.
func (s *Service) SharedWatchConfig(ctx context.Context) (*rest.Config, error) {
	b := s.bundleForCtx(ctx)
	if b == nil {
		return nil, errNotLoaded
	}
	if !impersonationEnabled || b.cacheConfig == nil {
		return nil, errNoSharedIdentity
	}
	return b.cacheConfig, nil
}

// listedNamespaceInformer is listedNodeInformer for the namespaces: client-go's own namespace informer whose list reads,
// and the objects a watch list opens with, carry listedMark.
func listedNamespaceInformer(client kubernetes.Interface, resync time.Duration) cache.SharedIndexInformer {
	lw := &cache.ListWatch{
		ListWithContextFunc: func(ctx context.Context, opts metav1.ListOptions) (runtime.Object, error) {
			list, err := client.CoreV1().Namespaces().List(ctx, opts)
			if err == nil {
				for i := range list.Items {
					markListedObject(&list.Items[i])
				}
			}
			return list, err
		},
		WatchFuncWithContext: func(ctx context.Context, opts metav1.ListOptions) (watch.Interface, error) {
			w, err := client.CoreV1().Namespaces().Watch(ctx, opts)
			if err != nil || opts.SendInitialEvents == nil || !*opts.SendInitialEvents {
				return w, err
			}
			return markInitialEvents(w), nil
		},
	}
	return cache.NewSharedIndexInformerWithOptions(cache.ToListWatcherWithWatchListSemantics(lw, client), &corev1.Namespace{},
		cache.SharedIndexInformerOptions{ResyncPeriod: resync, Indexers: cache.Indexers{cache.NamespaceIndex: cache.MetaNamespaceIndexFunc}})
}

// FollowNamespaces (sharedwatch.NamespaceFeeds) is FollowNodes for the namespaces of the cluster in ctx, waiting for the
// namespace informer alone.
func (s *Service) FollowNamespaces(ctx context.Context, h sharedwatch.Handler) (sharedwatch.Following, bool) {
	if !impersonationEnabled || !sharedNamespaceFeed {
		return nil, false
	}
	b := s.bundleForCtx(ctx)
	if b == nil {
		return nil, false
	}
	ci := b.overviewInformers()
	if ci == nil || ci.namespaceInformer == nil || !ci.waitNamespacesSynced(ctx, overviewSyncWait) {
		return nil, false
	}
	return ci.follow(ci.namespaceInformer, h, func(obj interface{}) (*unstructured.Unstructured, bool, error) {
		n, ok := obj.(*corev1.Namespace)
		if !ok {
			return nil, false, errNotOfTheKind
		}
		u, err := sharedNamespaceObject(n)
		return u, n.Annotations[listedMark] != "", err
	})
}

// sharedNamespaceObject is n as a watch event's object reads, without the informer's own mark.
func sharedNamespaceObject(n *corev1.Namespace) (*unstructured.Unstructured, error) {
	m, err := runtime.DefaultUnstructuredConverter.ToUnstructured(n)
	if err != nil {
		return nil, err
	}
	u := &unstructured.Unstructured{Object: m}
	u.SetAPIVersion("v1")
	u.SetKind("Namespace")
	if a := u.GetAnnotations(); a != nil {
		delete(a, listedMark)
		if len(a) == 0 {
			unstructured.RemoveNestedField(u.Object, "metadata", "annotations")
		} else {
			u.SetAnnotations(a)
		}
	}
	return u, nil
}
