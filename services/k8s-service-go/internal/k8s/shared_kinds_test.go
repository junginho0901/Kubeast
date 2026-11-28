package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	k8sruntime "k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

// TestTheSharedWatchConfigIsKubeastCachesAndNoneWithoutPersons: the config a hub of the cluster's kinds watches with
// sends every request as kubeast:cache and nothing of the person in the request's context; with requests not sent as
// the person there is none.
func TestTheSharedWatchConfigIsKubeastCachesAndNoneWithoutPersons(t *testing.T) {
	var mu sync.Mutex
	var seen []http.Header
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seen = append(seen, r.Header.Clone())
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"apiVersion":"storage.k8s.io/v1","kind":"StorageClassList","metadata":{"resourceVersion":"9"},"items":[]}`))
	}))
	t.Cleanup(srv.Close)
	kubeconfig := strings.Replace(testKubeconfig, "https://127.0.0.1:6443", srv.URL, 1)

	impersonationEnabled = true
	t.Cleanup(func() { impersonationEnabled = false })
	b, err := buildClientBundle(cluster.Info{ID: "c1", KubeconfigBlob: kubeconfig})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(b)
	cfg, err := s.SharedWatchConfig(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if cfg == b.restConfig || cfg.Impersonate.UserName != overviewCacheUser || !slices.Equal(cfg.Impersonate.Groups, []string{auth.GroupAuthenticated, auth.GroupViewer}) {
		t.Fatalf("config impersonates %+v", cfg.Impersonate)
	}
	dyn, err := dynamic.NewForConfig(cfg)
	if err != nil {
		t.Fatal(err)
	}
	gvr := schema.GroupVersionResource{Group: "storage.k8s.io", Version: "v1", Resource: "storageclasses"}
	// a request whose context carries a person still goes as kubeast:cache, and one with none is not refused
	for _, ctx := range []context.Context{wideCaller("reader@example.com"), context.Background()} {
		if _, err := dyn.Resource(gvr).List(ctx, metav1.ListOptions{Limit: 1}); err != nil {
			t.Fatal(err)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if len(seen) != 2 {
		t.Fatalf("requests = %d", len(seen))
	}
	for i, h := range seen {
		if h.Get("Impersonate-User") != overviewCacheUser || !slices.Equal(h.Values("Impersonate-Group"), []string{auth.GroupAuthenticated, auth.GroupViewer}) {
			t.Fatalf("request %d went as %q %v", i, h.Get("Impersonate-User"), h.Values("Impersonate-Group"))
		}
		for k := range h {
			if strings.HasPrefix(k, "Impersonate-Extra-") || strings.Contains(strings.Join(h.Values(k), ","), "reader@example.com") {
				t.Fatalf("request %d carries the person: %s %v", i, k, h.Values(k))
			}
		}
	}

	impersonationEnabled = false
	b2, err := buildClientBundle(cluster.Info{ID: "c1", KubeconfigBlob: kubeconfig})
	if err != nil {
		t.Fatal(err)
	}
	s2 := &Service{}
	s2.defaultBundle.Store(b2)
	if cfg, err := s2.SharedWatchConfig(context.Background()); err == nil || cfg != nil {
		t.Fatalf("a config with requests not sent as the person: %v %v", cfg, err)
	}
}

func namespaceForSharing(name, version string) *corev1.Namespace {
	return &corev1.Namespace{
		ObjectMeta: metav1.ObjectMeta{
			Name: name, ResourceVersion: version, UID: types.UID("u-" + name),
			CreationTimestamp: metav1.NewTime(time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)),
			Labels:            map[string]string{"kubernetes.io/metadata.name": name, "team": "a"},
			Annotations:       map[string]string{"owner": "x"},
			Finalizers:        []string{"f"},
		},
		Spec:   corev1.NamespaceSpec{Finalizers: []corev1.FinalizerName{corev1.FinalizerKubernetes}},
		Status: corev1.NamespaceStatus{Phase: corev1.NamespaceActive, Conditions: []corev1.NamespaceCondition{{Type: "NamespaceDeletionDiscoveryFailure", Status: "False"}}},
	}
}

// namespaceRowPart is what the namespace list's live row (ws namespaceToInfo) reads of a namespace event's object.
func namespaceRowPart(m map[string]interface{}) map[string]interface{} {
	meta, _ := m["metadata"].(map[string]interface{})
	status, _ := m["status"].(map[string]interface{})
	return map[string]interface{}{"name": meta["name"], "created": meta["creationTimestamp"], "labels": meta["labels"], "phase": status["phase"]}
}

// TestASharedNamespaceIsWhatTheRowReadsOfTheWatchedNamespace: the informer's stripped namespace, as a hub hands it on,
// holds the fields the row reads with the API server's values, and no mark of the informer's.
func TestASharedNamespaceIsWhatTheRowReadsOfTheWatchedNamespace(t *testing.T) {
	for _, listed := range []bool{false, true} {
		n := namespaceForSharing("team-a", "101")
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
			markListedObject(in)
		}
		shared, err := sharedNamespaceObject(stripNamespace(in))
		if err != nil {
			t.Fatal(err)
		}
		sharedRaw, err := json.Marshal(shared.Object)
		if err != nil {
			t.Fatal(err)
		}
		var sharedJSON map[string]interface{}
		if err := json.Unmarshal(sharedRaw, &sharedJSON); err != nil {
			t.Fatal(err)
		}
		if got, want := namespaceRowPart(sharedJSON), namespaceRowPart(watched); !reflect.DeepEqual(got, want) {
			t.Fatalf("listed %v: shared namespace reads\n%v\nwatched namespace reads\n%v", listed, got, want)
		}
		if shared.GetAnnotations()[listedMark] != "" || shared.GetResourceVersion() != "101" || shared.GetKind() != "Namespace" {
			t.Fatalf("listed %v: annotations %v, version %q, kind %q", listed, shared.GetAnnotations(), shared.GetResourceVersion(), shared.GetKind())
		}
	}
}

func namespaceWatches(cs *fake.Clientset) int {
	n := 0
	for _, a := range cs.Actions() {
		if a.GetVerb() == "watch" && a.GetResource().Resource == "namespaces" {
			n++
		}
	}
	return n
}

// TestTheNamespaceFeedTellsWhatComesAfterItStarted: as the node feed, from the overview informer's one namespace
// watch: what it holds is not told, every change after is, in order and marked as a place to go on from, and a
// namespace its list read carries the mark.
func TestTheNamespaceFeedTellsWhatComesAfterItStarted(t *testing.T) {
	sharedNamespaceFeed, impersonationEnabled = true, true
	t.Cleanup(func() { sharedNamespaceFeed, impersonationEnabled = false, false })
	cs := fake.NewSimpleClientset(namespaceForSharing("a", "1"), namespaceForSharing("b", "2"))
	ci := newClusterInformers(cs, time.Hour, nil)
	t.Cleanup(ci.stopNow)
	if !ci.waitSynced(context.Background(), 5*time.Second) {
		t.Fatal("informers did not sync")
	}
	for _, o := range ci.namespaces.List() {
		if o.(*corev1.Namespace).Annotations[listedMark] == "" {
			t.Fatalf("namespace %s read through the list carries no mark", o.(*corev1.Namespace).Name)
		}
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{cacheClient: cs, inf: ci})
	const followers = 20
	recs := make([]*recorder, followers)
	for i := range recs {
		recs[i] = &recorder{}
		f, ok := s.FollowNamespaces(context.Background(), recs[i].handler())
		if !ok {
			t.Fatal("no feed")
		}
		t.Cleanup(f.Stop)
	}
	time.Sleep(50 * time.Millisecond)
	ctx := context.Background()
	a := namespaceForSharing("a", "")
	a.Labels["team"] = "b"
	if _, err := cs.CoreV1().Namespaces().Update(ctx, a, metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	if _, err := cs.CoreV1().Namespaces().Create(ctx, namespaceForSharing("c", ""), metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := cs.CoreV1().Namespaces().Delete(ctx, "b", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	want := []watch.EventType{watch.Modified, watch.Added, watch.Deleted}
	names := []string{"a", "c", "b"}
	for i, r := range recs {
		waitUntil(t, "three events", func() bool { ev, _ := r.seen(); return len(ev) == 3 })
		ev, _ := r.seen()
		for j, e := range ev {
			if e.Type != want[j] || e.Listed || e.Object.GetName() != names[j] || e.Object.GetKind() != "Namespace" {
				t.Fatalf("follower %d event %d: %s %s listed %v", i, j, e.Type, e.Object.GetName(), e.Listed)
			}
		}
		if ev[0].Object.GetLabels()["team"] != "b" {
			t.Fatalf("follower %d: labels %v", i, ev[0].Object.GetLabels())
		}
	}
	watches := namespaceWatches(cs)
	t.Logf("followers %d: namespace watches at the API server %d (the informer's)", followers, watches)
	if watches != 1 {
		t.Fatalf("namespace watches = %d, want the informer's one for %d followers", watches, followers)
	}
}

// TestTheNamespaceFeedMarksWhatItReadsAgainAfterA410: when the overview informer's namespace watch is told its version
// has expired (a 410), the informer reads the whole list again, and the namespaces of that read reach a feed marked as
// listed, no place for a list to go on from; the changes after it are not.
func TestTheNamespaceFeedMarksWhatItReadsAgainAfterA410(t *testing.T) {
	sharedNamespaceFeed, impersonationEnabled = true, true
	t.Cleanup(func() { sharedNamespaceFeed, impersonationEnabled = false, false })
	cs := fake.NewSimpleClientset(namespaceForSharing("a", "1"), namespaceForSharing("b", "2"))
	expired := watch.NewFake()
	var watches sync.Mutex
	first := true
	cs.PrependWatchReactor("namespaces", func(k8stesting.Action) (bool, watch.Interface, error) {
		watches.Lock()
		defer watches.Unlock()
		if !first {
			return false, nil, nil
		}
		first = false
		return true, expired, nil
	})
	ci := newClusterInformers(cs, time.Hour, nil)
	t.Cleanup(ci.stopNow)
	if !ci.waitSynced(context.Background(), 5*time.Second) {
		t.Fatal("informers did not sync")
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{cacheClient: cs, inf: ci})
	rec := &recorder{}
	f, ok := s.FollowNamespaces(context.Background(), rec.handler())
	if !ok {
		t.Fatal("no feed")
	}
	t.Cleanup(f.Stop)
	expired.Error(&metav1.Status{Status: metav1.StatusFailure, Code: http.StatusGone, Reason: metav1.StatusReasonExpired, Message: "too old resource version: 1"})
	waitUntil(t, "the namespaces read again", func() bool { ev, _ := rec.seen(); return len(ev) >= 2 })
	ev, _ := rec.seen()
	names := map[string]bool{}
	for _, e := range ev {
		if !e.Listed || e.Object.GetAnnotations()[listedMark] != "" {
			t.Fatalf("a namespace read again told as %s listed %v annotations %v", e.Type, e.Listed, e.Object.GetAnnotations())
		}
		names[e.Object.GetName()] = true
	}
	if !names["a"] || !names["b"] {
		t.Fatalf("read again %v, want a and b", names)
	}
	if _, err := cs.CoreV1().Namespaces().Create(context.Background(), namespaceForSharing("c", ""), metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "the change after the read", func() bool { ev, _ := rec.seen(); return len(ev) == len(names)+1 })
	ev, _ = rec.seen()
	if last := ev[len(ev)-1]; last.Type != watch.Added || last.Listed || last.Object.GetName() != "c" {
		t.Fatalf("the change after the read: %s %s listed %v", last.Type, last.Object.GetName(), last.Listed)
	}
}

// TestTheNamespaceFeedDoesNotWaitForThePods: the namespace lists follow the namespace informer alone, as the node lists
// follow the node informer, so a restart's lists find a feed while the pods of a big cluster are still being listed. The
// reverse: with the namespaces not listed either, there is no feed.
func TestTheNamespaceFeedDoesNotWaitForThePods(t *testing.T) {
	sharedNamespaceFeed, impersonationEnabled = true, true
	t.Cleanup(func() { sharedNamespaceFeed, impersonationEnabled = false, false })
	cs := fake.NewSimpleClientset(namespaceForSharing("a", "1"))
	var holdPods, holdNamespaces atomic.Bool
	holdPods.Store(true)
	holdNamespaces.Store(true)
	cs.PrependReactor("list", "pods", func(k8stesting.Action) (bool, k8sruntime.Object, error) {
		if holdPods.Load() {
			return true, nil, errors.New("pods not listed yet")
		}
		return false, nil, nil
	})
	cs.PrependReactor("list", "namespaces", func(k8stesting.Action) (bool, k8sruntime.Object, error) {
		if holdNamespaces.Load() {
			return true, nil, errors.New("namespaces not listed yet")
		}
		return false, nil, nil
	})
	ci := newClusterInformers(cs, time.Hour, nil)
	t.Cleanup(ci.stopNow)
	t.Cleanup(func() { holdPods.Store(false) })
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{cacheClient: cs, inf: ci})
	if ci.waitNamespacesSynced(context.Background(), 300*time.Millisecond) {
		t.Fatal("the namespaces were in step before their list was read")
	}
	holdNamespaces.Store(false)
	if !ci.waitNamespacesSynced(context.Background(), 5*time.Second) {
		t.Fatal("the namespace informer did not come into step")
	}
	if ci.waitSynced(context.Background(), 100*time.Millisecond) {
		t.Fatal("the whole set in step with the pods held back")
	}
	r := &recorder{}
	f, ok := s.FollowNamespaces(context.Background(), r.handler())
	if !ok {
		t.Fatal("no feed with the namespaces in step and the pods held back")
	}
	t.Cleanup(f.Stop)
	if _, err := cs.CoreV1().Namespaces().Create(context.Background(), namespaceForSharing("b", ""), metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "the new namespace told with the pods still held back", func() bool {
		events, _ := r.seen()
		return len(events) == 1 && events[0].Type == watch.Added && events[0].Object.GetName() == "b"
	})
}

// TestWithTheClusterGroupOffTheNamespaceInformerIsClientGosOwn: off, the namespaces carry no mark and there is no feed.
func TestWithTheClusterGroupOffTheNamespaceInformerIsClientGosOwn(t *testing.T) {
	impersonationEnabled = true
	t.Cleanup(func() { impersonationEnabled = false })
	ci := readyInformers(t, namespaceForSharing("a", "1"))
	for _, o := range ci.namespaces.List() {
		if a := o.(*corev1.Namespace).Annotations; len(a) != 0 {
			t.Fatalf("annotations %v with the sharing off", a)
		}
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{cacheClient: fake.NewSimpleClientset(), inf: ci})
	if _, ok := s.FollowNamespaces(context.Background(), (&recorder{}).handler()); ok {
		t.Fatal("a feed with the sharing off")
	}
	var _ sharedwatch.NamespaceFeeds = s
}
