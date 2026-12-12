package k8s

import (
	"context"
	"sync/atomic"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
	authorizationv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/tools/cache"
)

// listedMark is put on a node the overview informer read through a whole list (its first one, or one after its watch
// could not go on), and kept by stripNode until the node's next change comes through the watch. Such a node's version
// is no place for a live list to go on from: the informer tells a list's nodes after the changes that led to them, not
// in the order the cluster made those changes.
const listedMark = "kubeast.io/listed"

// listedNodeInformer is the overview's node informer (as client-go's own, NewNodeInformerWithOptions) whose list reads,
// and the objects a watch list opens with, carry listedMark.
func listedNodeInformer(client kubernetes.Interface, resync time.Duration) cache.SharedIndexInformer {
	lw := &cache.ListWatch{
		ListWithContextFunc: func(ctx context.Context, opts metav1.ListOptions) (runtime.Object, error) {
			list, err := client.CoreV1().Nodes().List(ctx, opts)
			if err == nil {
				for i := range list.Items {
					markListed(&list.Items[i])
				}
			}
			return list, err
		},
		WatchFuncWithContext: func(ctx context.Context, opts metav1.ListOptions) (watch.Interface, error) {
			w, err := client.CoreV1().Nodes().Watch(ctx, opts)
			if err != nil || opts.SendInitialEvents == nil || !*opts.SendInitialEvents {
				return w, err
			}
			return markInitialEvents(w), nil
		},
	}
	return cache.NewSharedIndexInformerWithOptions(cache.ToListWatcherWithWatchListSemantics(lw, client), &corev1.Node{},
		cache.SharedIndexInformerOptions{ResyncPeriod: resync, Indexers: cache.Indexers{cache.NamespaceIndex: cache.MetaNamespaceIndexFunc}})
}

func markListed(n *corev1.Node) { markListedObject(n) }

func markListedObject(o metav1.Object) {
	a := o.GetAnnotations()
	if a == nil {
		a = map[string]string{}
	}
	a[listedMark] = "true"
	o.SetAnnotations(a)
}

// markInitialEvents marks the objects a watch list (sendInitialEvents) opens with, up to the bookmark that ends them.
func markInitialEvents(w watch.Interface) watch.Interface {
	opening := true
	return watch.Filter(w, func(e watch.Event) (watch.Event, bool) {
		if !opening {
			return e, true
		}
		switch e.Type {
		case watch.Added:
			if o, err := meta.Accessor(e.Object); err == nil {
				markListedObject(o)
			}
		case watch.Bookmark:
			if m, err := meta.Accessor(e.Object); err == nil && m.GetAnnotations()[metav1.InitialEventsAnnotationKey] == "true" {
				opening = false
			}
		}
		return e, true
	})
}

// FollowNodes (sharedwatch.NodeFeeds) tells h the node events of the cluster in ctx from the overview informers, which
// watch them as kubeast:cache, from now on: the nodes the informer already holds are not told. ok is false while
// requests do not go out as the person (a review would be Kubeast's own, not the person's), with the sharing off, with
// no informers, or when the node informer is not in step within overviewSyncWait — the node informer alone: the pods
// of a big cluster take longer, and the node lists do not wait for them.
func (s *Service) FollowNodes(ctx context.Context, h sharedwatch.Handler) (sharedwatch.Following, bool) {
	if !impersonationEnabled || !sharedNodeFeed {
		return nil, false
	}
	b := s.bundleForCtx(ctx)
	if b == nil {
		return nil, false
	}
	ci := b.overviewInformers()
	if ci == nil || ci.nodeInformer == nil || !ci.waitNodesSynced(ctx, overviewSyncWait) {
		return nil, false
	}
	return ci.followNodes(h)
}

func (ci *clusterInformers) followNodes(h sharedwatch.Handler) (sharedwatch.Following, bool) {
	return ci.follow(ci.nodeInformer, h, func(obj interface{}) (*unstructured.Unstructured, bool, error) {
		n, ok := obj.(*corev1.Node)
		if !ok {
			return nil, false, errNotOfTheKind
		}
		u, err := sharedNodeObject(n)
		return u, n.Annotations[listedMark] != "", err
	})
}

// follow tells h the events of inf from now on, each object as shared reads it (the object, and whether it carries
// listedMark), until the informers stop or Stop.
func (ci *clusterInformers) follow(inf cache.SharedIndexInformer, h sharedwatch.Handler, shared func(obj interface{}) (*unstructured.Unstructured, bool, error)) (sharedwatch.Following, bool) {
	f := &informerFollowing{ci: ci, inf: inf, shared: shared, done: make(chan struct{})}
	reg, err := inf.AddEventHandler(cache.ResourceEventHandlerDetailedFuncs{
		AddFunc: func(obj interface{}, initial bool) {
			if !initial {
				f.tell(h, watch.Added, obj)
			}
		},
		UpdateFunc: func(_, obj interface{}) { f.tell(h, watch.Modified, obj) },
		DeleteFunc: func(obj interface{}) { f.tell(h, watch.Deleted, obj) },
	})
	if err != nil {
		return nil, false
	}
	f.reg = reg
	go func() {
		select {
		case <-ci.stop:
			if f.stopped.CompareAndSwap(false, true) {
				_ = inf.RemoveEventHandler(reg)
				h.Ended()
			}
		case <-f.done:
		}
	}()
	return f, true
}

type informerFollowing struct {
	ci      *clusterInformers
	inf     cache.SharedIndexInformer
	shared  func(obj interface{}) (*unstructured.Unstructured, bool, error)
	reg     cache.ResourceEventHandlerRegistration
	done    chan struct{}
	stopped atomic.Bool
}

func (f *informerFollowing) Stop() {
	if f.stopped.CompareAndSwap(false, true) {
		_ = f.inf.RemoveEventHandler(f.reg)
		close(f.done)
	}
}

func (f *informerFollowing) Touch() { f.ci.touch() }

// tell hands h one event as the list's live update reads it (nodeToInfo reads what stripNode keeps, namespaceToInfo
// what stripNamespace keeps).
func (f *informerFollowing) tell(h sharedwatch.Handler, t watch.EventType, obj interface{}) {
	if f.stopped.Load() {
		return
	}
	listed := false
	if tomb, ok := obj.(cache.DeletedFinalStateUnknown); ok {
		obj, listed = tomb.Obj, true
	}
	u, marked, err := f.shared(obj)
	if err != nil {
		return
	}
	h.Event(sharedwatch.Event{Type: t, Object: u, Listed: listed || marked})
}

// sharedNodeObject is n as a watch event's object reads, without the informer's own mark.
func sharedNodeObject(n *corev1.Node) (*unstructured.Unstructured, error) {
	m, err := runtime.DefaultUnstructuredConverter.ToUnstructured(n)
	if err != nil {
		return nil, err
	}
	u := &unstructured.Unstructured{Object: m}
	u.SetAPIVersion("v1")
	u.SetKind("Node")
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

// SharedReadAnswer (ws.SharedChecker) asks the cluster in ctx, as the person in ctx, whether they may both list and
// watch group/resource in namespace ("" = every namespace, or a kind of the cluster), and until when that answer stands.
// Each verb is its own SelfSubjectAccessReview with no name, subresource or selector — what the API server asks of such
// a watch — and counts as allowed only when allowed with no evaluation error. The answers are this process's, under keys
// of their own (never a group's answer, never the screens' answers, which take allowed alone), kept accessCheckTTL;
// fresh asks again without them. A false answer with no error is a refusal or no opinion; while requests do not go out
// as the person every answer is false, since a review would be Kubeast's own.
func (s *Service) SharedReadAnswer(ctx context.Context, group, resource, namespace string, fresh bool) (bool, time.Time, error) {
	b := s.bundleForCtx(ctx)
	if b == nil {
		return false, time.Time{}, errNotLoaded
	}
	if !impersonationEnabled || b.authz == nil {
		return false, time.Time{}, nil
	}
	s.grantWatchFor(ctx, b)
	var end time.Time
	for _, verb := range []string{"list", "watch"} {
		allowed, until, err := s.strictAnswer(ctx, b, authorizationv1.ResourceAttributes{Verb: verb, Group: group, Resource: resource, Namespace: namespace}, fresh)
		if err != nil || !allowed {
			return false, time.Time{}, err
		}
		if end.IsZero() || until.Before(end) {
			end = until
		}
	}
	return true, end, nil
}

// strictAnswerKey is what strictAnswer names attrs' question in the trail and the key it keeps the person in ctx's
// answer under.
func (s *Service) strictAnswerKey(ctx context.Context, attrs authorizationv1.ResourceAttributes) (what, key string) {
	what = "shared_" + attrs.Verb + ":" + attrs.Group + "/" + attrs.Resource + ":" + attrs.Namespace
	return what, s.clusterCacheKey(ctx, what)
}

func (s *Service) strictAnswer(ctx context.Context, b *clientBundle, attrs authorizationv1.ResourceAttributes, fresh bool) (bool, time.Time, error) {
	what, key := s.strictAnswerKey(ctx, attrs)
	if !fresh {
		if allowed, end, ok := s.accessAnswers.until(key, time.Now()); ok {
			accesstrail.Cached(ctx, "cache "+what)
			return allowed, end, nil
		}
	}
	if s.answered.askedAgain(key, time.Now()) {
		ctx = askingAgain(ctx)
	}
	s.grantWatchFor(ctx, b)
	// An answer a drop came after is not kept; the question goes out once more, after the drop, and the old answer is not used.
	for range 2 {
		who := s.whoOf(ctx, b, attrs)
		_, err := s.askOnce(ctx, b, key, func(ctx context.Context) (bool, error) {
			accessReviews.asPerson.Inc()
			review, err := b.authz.SelfSubjectAccessReviews().Create(ctx, &authorizationv1.SelfSubjectAccessReview{
				Spec: authorizationv1.SelfSubjectAccessReviewSpec{ResourceAttributes: &attrs},
			}, metav1.CreateOptions{})
			if err != nil {
				return false, err
			}
			allowed := review.Status.Allowed && review.Status.EvaluationError == ""
			end := time.Now().Add(accessCheckTTL())
			s.accessAnswers.set(key, allowed, end, who)
			s.answered.answered(key, end)
			return allowed, nil
		})
		if err != nil {
			return false, time.Time{}, err
		}
		if allowed, end, ok := s.accessAnswers.until(key, time.Now()); ok {
			return allowed, end, nil
		}
	}
	return false, time.Time{}, nil
}
