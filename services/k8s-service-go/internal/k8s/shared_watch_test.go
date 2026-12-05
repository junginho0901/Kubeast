package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	authorizationv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	k8sruntime "k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
	"k8s.io/client-go/tools/cache"
)

func withSharedNodeFeed(t *testing.T) {
	t.Helper()
	sharedNodeFeed = true
	t.Cleanup(func() { sharedNodeFeed = false })
}

func nodeForSharing(name, version string) *corev1.Node {
	return &corev1.Node{
		ObjectMeta: metav1.ObjectMeta{
			Name: name, ResourceVersion: version, UID: types.UID("u-" + name),
			CreationTimestamp: metav1.NewTime(time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)),
			Labels:            map[string]string{"node-role.kubernetes.io/control-plane": "", "zone": "a"},
			Annotations:       map[string]string{"node.alpha.kubernetes.io/ttl": "0"},
		},
		Spec: corev1.NodeSpec{Unschedulable: true, Taints: []corev1.Taint{{Key: "k", Value: "v", Effect: corev1.TaintEffectNoSchedule, TimeAdded: &metav1.Time{Time: time.Date(2026, 11, 2, 0, 0, 0, 0, time.UTC)}}, {Key: "k2", Effect: corev1.TaintEffectNoExecute}}},
		Status: corev1.NodeStatus{
			Conditions: []corev1.NodeCondition{
				{Type: corev1.NodeReady, Status: corev1.ConditionTrue, Reason: "KubeletReady", Message: "ready", LastHeartbeatTime: metav1.Now()},
				{Type: corev1.NodeMemoryPressure, Status: corev1.ConditionFalse, Reason: "KubeletHasSufficientMemory"},
			},
			Addresses:   []corev1.NodeAddress{{Type: corev1.NodeInternalIP, Address: "10.0.0.1"}, {Type: corev1.NodeHostName, Address: name}},
			Capacity:    corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("4"), corev1.ResourceMemory: resource.MustParse("16Gi"), "nvidia.com/gpu": resource.MustParse("2")},
			Allocatable: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("3900m"), corev1.ResourceMemory: resource.MustParse("15928Mi")},
			NodeInfo:    corev1.NodeSystemInfo{KubeletVersion: "v1.37.2", OSImage: "Amazon Linux 2023", KernelVersion: "6.1", ContainerRuntimeVersion: "containerd://2.1.4", MachineID: "m"},
			Images:      []corev1.ContainerImage{{Names: []string{"img"}, SizeBytes: 1}},
		},
	}
}

// rowPart is what the node list's live row (ws nodeToInfo, watch_shapes.go nodeShape) reads of a node event's object.
func rowPart(t *testing.T, m map[string]interface{}) map[string]interface{} {
	t.Helper()
	get := func(path ...string) interface{} {
		v, _, _ := unstructured.NestedFieldNoCopy(m, path...)
		return v
	}
	keep := func(list interface{}, fields ...string) []map[string]interface{} {
		var out []map[string]interface{}
		items, _ := list.([]interface{})
		for _, it := range items {
			im, _ := it.(map[string]interface{})
			o := map[string]interface{}{}
			for _, f := range fields {
				if v, ok := im[f]; ok {
					o[f] = v
				}
			}
			out = append(out, o)
		}
		return out
	}
	return map[string]interface{}{
		"name":        get("metadata", "name"),
		"created":     get("metadata", "creationTimestamp"),
		"labels":      get("metadata", "labels"),
		"unsched":     get("spec", "unschedulable"),
		"taints":      keep(get("spec", "taints"), "key", "value", "effect"),
		"conditions":  keep(get("status", "conditions"), "type", "status", "reason"),
		"addresses":   get("status", "addresses"),
		"capacity":    get("status", "capacity"),
		"allocatable": get("status", "allocatable"),
		"kubelet":     get("status", "nodeInfo", "kubeletVersion"),
		"os":          get("status", "nodeInfo", "osImage"),
		"kernel":      get("status", "nodeInfo", "kernelVersion"),
		"runtime":     get("status", "nodeInfo", "containerRuntimeVersion"),
	}
}

// TestASharedNodeIsWhatTheRowReadsOfTheWatchedNode: the informer's stripped node, as the hub hands it on, holds every
// field the row reads, with the values the API server's JSON of the whole node has, and no mark of the informer's.
func TestASharedNodeIsWhatTheRowReadsOfTheWatchedNode(t *testing.T) {
	for _, listed := range []bool{false, true} {
		n := nodeForSharing("n1", "101")
		raw, err := json.Marshal(n)
		if err != nil {
			t.Fatal(err)
		}
		var watched map[string]interface{}
		if err := json.Unmarshal(raw, &watched); err != nil {
			t.Fatal(err)
		}
		in := n.DeepCopy()
		if listed {
			markListed(in)
		}
		shared, err := sharedNodeObject(stripNode(in))
		if err != nil {
			t.Fatal(err)
		}
		// the hub's row is made from the object as the JSON a watch decodes would be
		sharedRaw, err := json.Marshal(shared.Object)
		if err != nil {
			t.Fatal(err)
		}
		var sharedJSON map[string]interface{}
		if err := json.Unmarshal(sharedRaw, &sharedJSON); err != nil {
			t.Fatal(err)
		}
		if got, want := rowPart(t, sharedJSON), rowPart(t, watched); !reflect.DeepEqual(got, want) {
			t.Fatalf("listed %v: shared node reads\n%v\nwatched node reads\n%v", listed, got, want)
		}
		if shared.GetAnnotations()[listedMark] != "" || shared.GetResourceVersion() != "101" {
			t.Fatalf("listed %v: annotations %v, version %q", listed, shared.GetAnnotations(), shared.GetResourceVersion())
		}
	}
}

func nodeWatches(cs *fake.Clientset) int {
	n := 0
	for _, a := range cs.Actions() {
		if a.GetVerb() == "watch" && a.GetResource().Resource == "nodes" {
			n++
		}
	}
	return n
}

// recorder keeps what a feed told.
type recorder struct {
	mu     sync.Mutex
	events []sharedwatch.Event
	ended  int
}

func (r *recorder) handler() sharedwatch.Handler {
	return sharedwatch.Handler{
		Event: func(e sharedwatch.Event) { r.mu.Lock(); r.events = append(r.events, e); r.mu.Unlock() },
		Ended: func() { r.mu.Lock(); r.ended++; r.mu.Unlock() },
	}
}

func (r *recorder) seen() ([]sharedwatch.Event, int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]sharedwatch.Event(nil), r.events...), r.ended
}

func waitUntil(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(2 * time.Millisecond)
	}
}

// TestTheNodeFeedTellsWhatComesAfterItStarted: the nodes the informer holds are not told, every change after is, in
// order, marked as a place to go on from; the informer's list read is marked; and every follower reads the one watch.
func TestTheNodeFeedTellsWhatComesAfterItStarted(t *testing.T) {
	withSharedNodeFeed(t)
	cs := fake.NewSimpleClientset(nodeForSharing("n1", "1"), nodeForSharing("n2", "2"))
	ci := newClusterInformers(cs, time.Hour, nil)
	t.Cleanup(ci.stopNow)
	if !ci.waitSynced(context.Background(), 5*time.Second) {
		t.Fatal("informers did not sync")
	}
	for _, o := range ci.nodes.List() {
		if o.(*corev1.Node).Annotations[listedMark] == "" {
			t.Fatalf("node %s read through the list carries no mark", o.(*corev1.Node).Name)
		}
	}
	const followers = 50
	recs := make([]*recorder, followers)
	follows := make([]sharedwatch.Following, followers)
	for i := range recs {
		recs[i] = &recorder{}
		f, ok := ci.followNodes(recs[i].handler())
		if !ok {
			t.Fatal("no feed")
		}
		follows[i] = f
	}
	time.Sleep(50 * time.Millisecond)
	for i, r := range recs {
		if ev, _ := r.seen(); len(ev) != 0 {
			t.Fatalf("follower %d was told %d nodes the informer already held", i, len(ev))
		}
	}
	ctx := context.Background()
	n1 := nodeForSharing("n1", "")
	n1.Labels["zone"] = "b"
	if _, err := cs.CoreV1().Nodes().Update(ctx, n1, metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	if _, err := cs.CoreV1().Nodes().Create(ctx, nodeForSharing("n3", ""), metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := cs.CoreV1().Nodes().Delete(ctx, "n2", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	want := []watch.EventType{watch.Modified, watch.Added, watch.Deleted}
	for i, r := range recs {
		waitUntil(t, "three events", func() bool { ev, _ := r.seen(); return len(ev) == 3 })
		ev, _ := r.seen()
		for j, e := range ev {
			if e.Type != want[j] || e.Listed {
				t.Fatalf("follower %d event %d: %s listed %v, want %s from the watch", i, j, e.Type, e.Listed, want[j])
			}
		}
		if ev[0].Object.GetName() != "n1" || ev[1].Object.GetName() != "n3" || ev[2].Object.GetName() != "n2" {
			t.Fatalf("follower %d: names %s %s %s", i, ev[0].Object.GetName(), ev[1].Object.GetName(), ev[2].Object.GetName())
		}
		if labels := ev[0].Object.GetLabels(); labels["zone"] != "b" {
			t.Fatalf("follower %d: labels %v", i, labels)
		}
	}
	watches := nodeWatches(cs)
	t.Logf("followers %d: node watches at the API server %d (the informer's)", followers, watches)
	if watches != 1 {
		t.Fatalf("node watches = %d, want the informer's one for %d followers", watches, followers)
	}
	for _, f := range follows {
		f.Stop()
	}
	if err := cs.CoreV1().Nodes().Delete(ctx, "n3", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(50 * time.Millisecond)
	if ev, ended := recs[0].seen(); len(ev) != 3 || ended != 0 {
		t.Fatalf("after Stop: %d events, ended %d", len(ev), ended)
	}
}

func TestATombstoneIsNoPlaceToGoOnFrom(t *testing.T) {
	withSharedNodeFeed(t)
	ci := readyInformers(t, nodeForSharing("n1", "1"))
	r := &recorder{}
	f, ok := ci.followNodes(r.handler())
	if !ok {
		t.Fatal("no feed")
	}
	defer f.Stop()
	f.(*informerFollowing).tell(r.handler(), watch.Deleted, cache.DeletedFinalStateUnknown{Key: "n9", Obj: stripNode(nodeForSharing("n9", "9"))})
	ev, _ := r.seen()
	if len(ev) != 1 || !ev[0].Listed || ev[0].Object.GetName() != "n9" {
		t.Fatalf("events %+v", ev)
	}
}

// TestTheNodeFeedDoesNotWaitForThePods: the node lists follow the node informer alone, in step long before the pods of a
// big cluster are, so a restart's lists find a feed while the pods are still being listed. The reverse: with the nodes
// not listed either, there is no feed to be had and the lists keep watches of their own.
func TestTheNodeFeedDoesNotWaitForThePods(t *testing.T) {
	withSharedNodeFeed(t)
	cs := fake.NewSimpleClientset(nodeForSharing("n1", "1"))
	var holdPods, holdNodes atomic.Bool
	holdPods.Store(true)
	holdNodes.Store(true)
	cs.PrependReactor("list", "pods", func(k8stesting.Action) (bool, k8sruntime.Object, error) {
		if holdPods.Load() {
			return true, nil, errors.New("pods not listed yet")
		}
		return false, nil, nil
	})
	cs.PrependReactor("list", "nodes", func(k8stesting.Action) (bool, k8sruntime.Object, error) {
		if holdNodes.Load() {
			return true, nil, errors.New("nodes not listed yet")
		}
		return false, nil, nil
	})
	ci := newClusterInformers(cs, time.Hour, nil)
	t.Cleanup(ci.stopNow)
	t.Cleanup(func() { holdPods.Store(false) })
	if ci.waitNodesSynced(context.Background(), 300*time.Millisecond) {
		t.Fatal("the nodes were in step before their list was read")
	}
	holdNodes.Store(false)
	if !ci.waitNodesSynced(context.Background(), 5*time.Second) {
		t.Fatal("the node informer did not come into step")
	}
	if ci.waitSynced(context.Background(), 100*time.Millisecond) {
		t.Fatal("the whole set in step with the pods held back")
	}
	r := &recorder{}
	f, ok := ci.followNodes(r.handler())
	if !ok {
		t.Fatal("no feed")
	}
	t.Cleanup(f.Stop)
	if _, err := cs.CoreV1().Nodes().Create(context.Background(), nodeForSharing("n2", "2"), metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "the new node told with the pods still held back", func() bool {
		events, _ := r.seen()
		return len(events) == 1 && events[0].Type == watch.Added && events[0].Object.GetName() == "n2"
	})
}

func TestAFeedEndsWhenTheInformersStop(t *testing.T) {
	withSharedNodeFeed(t)
	ci := newClusterInformers(fake.NewSimpleClientset(nodeForSharing("n1", "1")), time.Hour, nil)
	if !ci.waitSynced(context.Background(), 5*time.Second) {
		t.Fatal("informers did not sync")
	}
	r := &recorder{}
	if _, ok := ci.followNodes(r.handler()); !ok {
		t.Fatal("no feed")
	}
	ci.stopNow()
	waitUntil(t, "the end told", func() bool { _, ended := r.seen(); return ended == 1 })
}

// TestAWatchListsOpeningNodesAreMarkedUpToItsBookmark: a read of the whole list through a watch list (sendInitialEvents)
// marks the nodes it opens with, and not the changes after its bookmark.
func TestAWatchListsOpeningNodesAreMarkedUpToItsBookmark(t *testing.T) {
	fw := watch.NewFake()
	w := markInitialEvents(fw)
	defer w.Stop()
	go func() {
		fw.Add(nodeForSharing("n1", "1"))
		fw.Add(nodeForSharing("n2", "2"))
		end := &corev1.Node{ObjectMeta: metav1.ObjectMeta{ResourceVersion: "3", Annotations: map[string]string{metav1.InitialEventsAnnotationKey: "true"}}}
		fw.Action(watch.Bookmark, end)
		fw.Add(nodeForSharing("n3", "4"))
		fw.Modify(nodeForSharing("n1", "5"))
	}()
	var marked []bool
	for range 5 {
		e := <-w.ResultChan()
		if e.Type == watch.Bookmark {
			continue
		}
		marked = append(marked, e.Object.(*corev1.Node).Annotations[listedMark] != "")
	}
	if want := []bool{true, true, false, false}; !reflect.DeepEqual(marked, want) {
		t.Fatalf("marked %v, want %v", marked, want)
	}
}

func TestWithTheSharingOffTheNodeInformerIsClientGosOwn(t *testing.T) {
	impersonationEnabled = true
	t.Cleanup(func() { impersonationEnabled = false })
	ci := readyInformers(t, nodeForSharing("n1", "1"))
	for _, o := range ci.nodes.List() {
		if len(o.(*corev1.Node).Annotations) != 0 {
			t.Fatalf("annotations %v with the sharing off", o.(*corev1.Node).Annotations)
		}
	}
	s := &Service{}
	b := &clientBundle{cacheClient: fake.NewSimpleClientset(), inf: ci}
	s.defaultBundle.Store(b)
	if _, ok := s.FollowNodes(context.Background(), (&recorder{}).handler()); ok {
		t.Fatal("a feed with the sharing off")
	}
}

// reviewsAnswered is a Service whose cluster answers each review by its verb.
func reviewsAnswered(t *testing.T, answer func(authorizationv1.ResourceAttributes) (authorizationv1.SubjectAccessReviewStatus, error)) (*Service, *[]authorizationv1.ResourceAttributes) {
	t.Helper()
	var mu sync.Mutex
	var asked []authorizationv1.ResourceAttributes
	authz := fake.NewSimpleClientset()
	authz.PrependReactor("create", "selfsubjectaccessreviews", func(a k8stesting.Action) (bool, k8sruntime.Object, error) {
		ra := *a.(k8stesting.CreateAction).GetObject().(*authorizationv1.SelfSubjectAccessReview).Spec.ResourceAttributes
		mu.Lock()
		asked = append(asked, ra)
		mu.Unlock()
		status, err := answer(ra)
		if err != nil {
			return true, nil, err
		}
		return true, &authorizationv1.SelfSubjectAccessReview{Status: status}, nil
	})
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{authz: authz.AuthorizationV1()})
	return s, &asked
}

func TestTheSharedAnswerIsListAndWatchAskedAsThePersonAndReadStrictly(t *testing.T) {
	impersonationEnabled = true
	t.Cleanup(func() { impersonationEnabled = false })
	allow := authorizationv1.SubjectAccessReviewStatus{Allowed: true}
	cases := []struct {
		name   string
		answer func(authorizationv1.ResourceAttributes) (authorizationv1.SubjectAccessReviewStatus, error)
		want   bool
		err    bool
	}{
		{"both allowed", func(authorizationv1.ResourceAttributes) (authorizationv1.SubjectAccessReviewStatus, error) {
			return allow, nil
		}, true, false},
		{"watch refused", func(ra authorizationv1.ResourceAttributes) (authorizationv1.SubjectAccessReviewStatus, error) {
			return authorizationv1.SubjectAccessReviewStatus{Allowed: ra.Verb == "list"}, nil
		}, false, false},
		{"list denied", func(ra authorizationv1.ResourceAttributes) (authorizationv1.SubjectAccessReviewStatus, error) {
			return authorizationv1.SubjectAccessReviewStatus{Allowed: ra.Verb == "watch", Denied: ra.Verb == "list"}, nil
		}, false, false},
		{"no opinion", func(authorizationv1.ResourceAttributes) (authorizationv1.SubjectAccessReviewStatus, error) {
			return authorizationv1.SubjectAccessReviewStatus{}, nil
		}, false, false},
		{"allowed with an evaluation error", func(ra authorizationv1.ResourceAttributes) (authorizationv1.SubjectAccessReviewStatus, error) {
			return authorizationv1.SubjectAccessReviewStatus{Allowed: true, EvaluationError: "webhook timed out"}, nil
		}, false, false},
		{"call failed", func(authorizationv1.ResourceAttributes) (authorizationv1.SubjectAccessReviewStatus, error) {
			return authorizationv1.SubjectAccessReviewStatus{}, errors.New("429")
		}, false, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			s, asked := reviewsAnswered(t, c.answer)
			before := time.Now()
			got, until, err := s.SharedReadAnswer(context.Background(), "", "nodes", "", false)
			if got != c.want || (err != nil) != c.err {
				t.Fatalf("answer %v, err %v", got, err)
			}
			if got && (until.Before(before.Add(podAccessTTL-podAccessTTL/5)) || until.After(time.Now().Add(podAccessTTL))) {
				t.Fatalf("until %v is not within the answer's time", until)
			}
			for _, ra := range *asked {
				if ra.Resource != "nodes" || ra.Group != "" || ra.Namespace != "" || ra.Name != "" || ra.Subresource != "" || (ra.Verb != "list" && ra.Verb != "watch") {
					t.Fatalf("asked %+v", ra)
				}
			}
		})
	}

	s, asked := reviewsAnswered(t, func(authorizationv1.ResourceAttributes) (authorizationv1.SubjectAccessReviewStatus, error) {
		return allow, nil
	})
	ctx := context.Background()
	for range 3 {
		if ok, _, _ := s.SharedReadAnswer(ctx, "", "nodes", "", false); !ok {
			t.Fatal("refused")
		}
	}
	if len(*asked) != 2 {
		t.Fatalf("reviews = %d, want list and watch once, kept", len(*asked))
	}
	if ok, _, _ := s.SharedReadAnswer(ctx, "", "nodes", "", true); !ok || len(*asked) != 4 {
		t.Fatalf("a fresh ask sent %d reviews in all, want 4", len(*asked))
	}
	// the screens' own answer for "list nodes" is not taken for the shared one
	s2, asked2 := reviewsAnswered(t, func(authorizationv1.ResourceAttributes) (authorizationv1.SubjectAccessReviewStatus, error) {
		return allow, nil
	})
	b2 := s2.defaultClientBundle()
	if ok, _ := s2.mayList(ctx, b2, "nodes", ""); !ok {
		t.Fatal("screen's check refused")
	}
	if _, _, err := s2.SharedReadAnswer(ctx, "", "nodes", "", false); err != nil || len(*asked2) != 3 {
		t.Fatalf("reviews = %d (err %v), want the screen's one and the shared two", len(*asked2), err)
	}

	impersonationEnabled = false
	s3, asked3 := reviewsAnswered(t, func(authorizationv1.ResourceAttributes) (authorizationv1.SubjectAccessReviewStatus, error) {
		return allow, nil
	})
	if ok, _, err := s3.SharedReadAnswer(ctx, "", "nodes", "", false); ok || err != nil || len(*asked3) != 0 {
		t.Fatalf("requests as Kubeast: answer %v err %v reviews %d", ok, err, len(*asked3))
	}
}

// A drop that comes while the first review is out keeps that answer from being stored; the question goes out once more
// after the drop and its answer is the one given: allowed when the cluster still allows it, refused when it no longer does.
func TestASharedAnswerAskedAcrossADropIsAskedOnceMore(t *testing.T) {
	impersonationEnabled = true
	t.Cleanup(func() { impersonationEnabled = false })
	everyone := grantScopes{"": &subjectSet{everyone: true}}
	for _, c := range []struct {
		name       string
		drop       func(a *accessAnswers)
		secondList bool
		dropTwice  bool
		want       bool
		reviews    int
	}{
		{"the watch's first sync, still allowed", func(a *accessAnswers) { a.forgetBefore("default", time.Now()) }, true, false, true, 3},
		{"the allow taken back, refused", func(a *accessAnswers) { a.forgetAllowsMatching("default", everyone, nil, true) }, false, false, false, 2},
		{"a drop across both asks, refused and no third ask", func(a *accessAnswers) { a.forgetBefore("default", time.Now()) }, true, true, false, 2},
	} {
		t.Run(c.name, func(t *testing.T) {
			var s *Service
			var lists atomic.Int32
			s, asked := reviewsAnswered(t, func(ra authorizationv1.ResourceAttributes) (authorizationv1.SubjectAccessReviewStatus, error) {
				if n := lists.Add(1); ra.Verb == "list" && (n == 1 || c.dropTwice && n == 2) {
					c.drop(&s.accessAnswers)
					return authorizationv1.SubjectAccessReviewStatus{Allowed: true}, nil
				}
				return authorizationv1.SubjectAccessReviewStatus{Allowed: c.secondList}, nil
			})
			got, _, err := s.SharedReadAnswer(context.Background(), "", "nodes", "", false)
			if err != nil || got != c.want || len(*asked) != c.reviews {
				t.Fatalf("answer %v err %v reviews %d, want %v and %d", got, err, len(*asked), c.want, c.reviews)
			}
		})
	}
}
