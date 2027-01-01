package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"sort"
	"sync"
	"testing"
	"time"

	authorizationv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	k8sruntime "k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"

	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// GPU pods of every shape the sum reads, and pods with none, in the order the cluster lists them.
func watchedPods() []corev1.Pod {
	mk := func(ns, name, node string, phase corev1.PodPhase, init []corev1.Container, cs ...corev1.Container) corev1.Pod {
		p := gpuPodObj(name, node, phase, init, cs...)
		p.Namespace = ns
		p.CreationTimestamp = metav1.NewTime(time.Unix(1_790_000_000+int64(len(name)), 0))
		p.Labels = map[string]string{"app": name}
		return p
	}
	del := metav1.NewTime(time.Unix(1_790_000_100, 0))
	gone := mk("ml", "going", "a", corev1.PodRunning, nil, gpuBox("app", "nvidia.com/gpu", "1"))
	gone.DeletionTimestamp, gone.Finalizers = &del, []string{"x/y"}
	side := gpuBox("side", "nvidia.com/gpu", "1")
	always := corev1.ContainerRestartPolicyAlways
	side.RestartPolicy = &always
	pods := []corev1.Pod{
		mk("ml", "run", "a", corev1.PodRunning, nil, gpuBox("app", "nvidia.com/gpu", "2", "cpu", "1")),
		mk("ml", "init", "a", corev1.PodRunning, []corev1.Container{gpuBox("i", "nvidia.com/gpu", "4")}, gpuBox("app", "nvidia.com/gpu", "1")),
		mk("ml", "side", "a", corev1.PodRunning, []corev1.Container{side}, gpuBox("app", "nvidia.com/gpu", "1")),
		mk("ml", "mig", "a", corev1.PodRunning, nil, gpuBox("app", "nvidia.com/mig-1g.5gb", "3")),
		mk("ml", "done", "a", corev1.PodSucceeded, nil, gpuBox("app", "nvidia.com/gpu", "1")),
		mk("ml", "bad", "a", corev1.PodFailed, nil, gpuBox("app", "nvidia.com/gpu", "1")),
		mk("ml", "wait", "", corev1.PodPending, nil, gpuBox("app", "nvidia.com/gpu", "8")),
		mk("ml-b", "two", "b", corev1.PodRunning, nil, gpuBox("app", "nvidia.com/gpu", "1", "amd.com/cpx_nps4", "2", "gpu.intel.com/i915", "1")),
		mk("ml", "cpu", "a", corev1.PodRunning, nil, gpuBox("app", "cpu", "1")),
		mk("ml", "zero", "a", corev1.PodRunning, nil, gpuBox("app", "nvidia.com/gpu", "0")),
		mk("ml", "gaudi", "a", corev1.PodRunning, nil, gpuBox("app", "habana.ai/gaudi", "1")),
		gone,
	}
	// as etcd keeps them: by namespace/name
	sort.Slice(pods, func(i, j int) bool {
		return pods[i].Namespace+"/"+pods[i].Name < pods[j].Namespace+"/"+pods[j].Name
	})
	return pods
}

type watchedAuthz struct {
	allow bool
	err   error
	asked int
}

// watchedService lists the pods as the caller from api, and watches the same pods; a answers the reviews.
func watchedService(t *testing.T, a *watchedAuthz) (*Service, *clientBundle, *listAPI) {
	t.Helper()
	api := &listAPI{pods: watchedPods(), objects: map[string]any{"/api/v1/nodes": corev1.NodeList{TypeMeta: metav1.TypeMeta{Kind: "NodeList", APIVersion: "v1"}, Items: []corev1.Node{
		gpuNodeObj("a", corev1.ConditionTrue, false, nil, gpuList("nvidia.com/gpu", "8")), gpuNodeObj("b", corev1.ConditionTrue, false, nil, gpuList("amd.com/gpu", "8"))}}}}
	s := api.serve(t)
	var objs []k8sruntime.Object
	for i := range api.pods {
		objs = append(objs, &api.pods[i])
	}
	authz := fake.NewSimpleClientset()
	authz.PrependReactor("create", "selfsubjectaccessreviews", func(act k8stesting.Action) (bool, k8sruntime.Object, error) {
		review := act.(k8stesting.CreateAction).GetObject().(*authorizationv1.SelfSubjectAccessReview).DeepCopy()
		if ra := review.Spec.ResourceAttributes; ra.Verb != "list" || ra.Resource != "pods" || ra.Namespace != "" || ra.Group != "" {
			t.Errorf("asked %+v", ra)
		}
		a.asked++
		review.Status.Allowed = a.allow
		return true, review, a.err
	})
	b := &clientBundle{clientset: s.clientsetCtx(context.Background()), cacheClient: fake.NewSimpleClientset(objs...), authz: authz.AuthorizationV1()}
	s.defaultBundle.Store(b)
	t.Cleanup(func() { _ = b.Close() })
	return s, b, api
}

func watchPods(t *testing.T, b *clientBundle) {
	t.Helper()
	ci := b.overviewInformers()
	if !ci.waitSynced(context.Background(), 5*time.Second) || !eventually(t, 5*time.Second, ci.podWatch.current) {
		t.Fatal("not watching")
	}
}

func gpuAnswer(t *testing.T, v any) string {
	t.Helper()
	out, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

func TestTheGPUAnswerOfWatchedRowsIsTheListedOne(t *testing.T) {
	ctx := context.Background()
	s, b, api := watchedService(t, &watchedAuthz{allow: true})
	listed := map[bool]string{}
	for _, podsOnly := range []bool{false, true} {
		res, err := s.gpuDashboard(ctx, podsOnly, false)
		if err != nil {
			t.Fatal(err)
		}
		listed[podsOnly] = gpuAnswer(t, res)
		if n := len(res["gpu_pods"].([]map[string]interface{})); n != 9 {
			t.Fatalf("%d GPU pods listed", n)
		}
	}
	watchPods(t, b)
	api.podAsks = nil
	for _, podsOnly := range []bool{false, true} {
		res, err := s.gpuDashboard(ctx, podsOnly, false)
		if err != nil {
			t.Fatal(err)
		}
		if got := gpuAnswer(t, res); got != listed[podsOnly] {
			t.Errorf("pods only %v, the answers differ\nwatched %s\nlisted  %s", podsOnly, got, listed[podsOnly])
		}
	}
	if len(api.podAsks) != 0 {
		t.Errorf("%d lists of pods", len(api.podAsks))
	}
}

// Every open asks again, so a right taken away refuses at the next one, with no rows and no list.
func TestTheGPUScreenAsksAtEveryOpen(t *testing.T) {
	ctx := context.Background()
	az := &watchedAuthz{allow: true}
	s, b, api := watchedService(t, az)
	watchPods(t, b)
	ci := b.syncedInformers()
	for i := 1; i <= 2; i++ {
		ci.lastUse.Store(0)
		if _, err := s.gpuDashboard(ctx, false, false); err != nil || az.asked != i || len(api.podAsks) != 0 {
			t.Fatalf("open %d: %v, %d questions, %d lists", i, err, az.asked, len(api.podAsks))
		}
		if ci.lastUse.Load() != 0 {
			t.Error("the GPU screen kept the watches from stopping when idle")
		}
	}
	az.allow = false
	res, err := s.gpuDashboard(ctx, false, false)
	if !apierrors.IsForbidden(err) || res != nil || len(api.podAsks) != 0 || az.asked != 3 {
		t.Errorf("refused: %v, %v, %d lists, %d questions", err, res, len(api.podAsks), az.asked)
	}
}

func TestTheGPUPodsAreListedAsTheCallerWithNoAnswerToTheQuestion(t *testing.T) {
	az := &watchedAuthz{allow: true, err: errors.New("no answer")}
	s, b, api := watchedService(t, az)
	watchPods(t, b)
	if _, err := s.gpuDashboard(context.Background(), false, false); err != nil || az.asked != 1 || len(api.podAsks) != 1 {
		t.Errorf("%v, %d questions, %d lists", err, az.asked, len(api.podAsks))
	}
}

func TestTheGPUPodsOfAGrantOfNamespacesAreListedAsTheCaller(t *testing.T) {
	az := &watchedAuthz{allow: true}
	s, b, api := watchedService(t, az)
	watchPods(t, b)
	ctx := auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "u1", Namespaces: map[string][]string{"default": {"ml-b"}}})
	res, err := s.gpuDashboard(ctx, true, false)
	if err != nil || az.asked != 0 || len(api.podAsks) != 1 {
		t.Fatalf("%v, %d questions, lists %v", err, az.asked, api.podAsks)
	}
	if pods := res["gpu_pods"].([]map[string]interface{}); len(pods) != 1 || pods[0]["namespace"] != "ml-b" {
		t.Errorf("pods %v", pods)
	}
}

func TestTheGPUScreenStartsNoWatch(t *testing.T) {
	az := &watchedAuthz{allow: true}
	s, b, api := watchedService(t, az)
	if _, err := s.gpuDashboard(context.Background(), false, false); err != nil || az.asked != 0 || len(api.podAsks) != 1 {
		t.Errorf("%v, %d questions, %d lists", err, az.asked, len(api.podAsks))
	}
	b.infMu.Lock()
	defer b.infMu.Unlock()
	if b.inf != nil {
		t.Error("it started a watch")
	}
}

func TestAWatchedRowCountsTheGPUsAsTheListedPod(t *testing.T) {
	if len(gpuCounts{}) != len(gpuVendors) {
		t.Fatalf("%d places for %d companies", len(gpuCounts{}), len(gpuVendors))
	}
	one := corev1.ResourceList{"nvidia.com/gpu": resource.MustParse("1")}
	overhead := gpuPodObj("overhead", "a", corev1.PodRunning, nil, gpuBox("app", "cpu", "1"))
	overhead.Spec.Overhead = one
	whole := gpuPodObj("whole", "a", corev1.PodRunning, nil, gpuBox("app", "cpu", "1"))
	whole.Spec.Resources = &corev1.ResourceRequirements{Requests: one}
	first := gpuPodObj("first", "a", corev1.PodRunning, []corev1.Container{gpuBox("i", "nvidia.com/gpu", "1")}, gpuBox("app", "cpu", "1"))
	for _, p := range append(watchedPods(), overhead, whole, first) {
		want := getPodGPURequests(&p)
		row := toPodRow(&p, newInterner())
		if got := row.common().gpus.byVendor(); sumVendors(got) != sumVendors(want) || gpuAnswer(t, got) != gpuAnswer(t, gpuCountsOf(&p).byVendor()) {
			t.Errorf("%s: row %v, listed %v", p.Name, got, want)
		}
	}
}

// Rows no watch is keeping up are not answered with: not while it is ended or refused, nor just after it is back.
func TestTheGPUScreenReadsNoRowsAWatchIsNotKeeping(t *testing.T) {
	was := podWatchSettle
	t.Cleanup(func() { podWatchSettle = was })
	az := &watchedAuthz{allow: true}
	s, b, api := watchedService(t, az)
	var mu sync.Mutex
	var open *watch.FakeWatcher
	refused := false
	b.cacheClient.(*fake.Clientset).PrependWatchReactor("pods", func(k8stesting.Action) (bool, watch.Interface, error) {
		mu.Lock()
		defer mu.Unlock()
		if refused {
			return true, nil, apierrors.NewTooManyRequests("not now", 1)
		}
		open = watch.NewFake()
		return true, open, nil
	})
	watchPods(t, b)
	ci := b.syncedInformers()
	lists := func() int {
		t.Helper()
		api.podAsks = nil
		if _, err := s.gpuDashboard(context.Background(), false, false); err != nil {
			t.Fatal(err)
		}
		return len(api.podAsks)
	}
	if n := lists(); n != 0 {
		t.Fatalf("watching: %d lists", n)
	}
	mu.Lock()
	refused = true
	open.Stop()
	mu.Unlock()
	if !eventually(t, 5*time.Second, func() bool { return !ci.podWatch.current() }) {
		t.Fatal("still current")
	}
	asked := az.asked
	if n := lists(); n != 1 || az.asked != asked {
		t.Errorf("no watch: %d lists, %d questions", n, az.asked-asked)
	}
	podWatchSettle = time.Hour
	mu.Lock()
	refused = false
	mu.Unlock()
	opened := func() bool {
		ci.podWatch.mu.Lock()
		defer ci.podWatch.mu.Unlock()
		return ci.podWatch.open
	}
	if !eventually(t, 70*time.Second, opened) {
		t.Fatal("not watched again")
	}
	if n := lists(); n != 1 {
		t.Errorf("just back: %d lists", n)
	}
	podWatchSettle = 0
	if n := lists(); n != 0 {
		t.Errorf("back a while: %d lists", n)
	}
}

func TestAWatchListIsNotCurrentUntilItsEnd(t *testing.T) {
	was := podWatchSettle
	t.Cleanup(func() { podWatchSettle = was })
	podWatchSettle = 0
	var p podWatch
	inner := watch.NewFake()
	w := p.follow(inner, true, 0)
	end := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Annotations: map[string]string{metav1.InitialEventsAnnotationKey: "true"}}}
	go inner.Add(&corev1.Pod{})
	<-w.ResultChan()
	if p.current() {
		t.Error("current in the middle of the list")
	}
	go inner.Action(watch.Bookmark, end)
	<-w.ResultChan()
	if !p.current() {
		t.Error("not current at the end of the list")
	}
	w.Stop()
	if p.current() {
		t.Error("current with the watch stopped")
	}
	// after a break, and only then, the rows are given their time
	podWatchSettle = time.Hour
	p.ended = time.Now()
	p.follow(watch.NewFake(), false, 0)
	if !p.current() {
		t.Error("a watch that follows at once waits")
	}
	p.ended = time.Now().Add(-time.Second)
	p.follow(watch.NewFake(), false, 0)
	if p.current() {
		t.Error("current right after a break")
	}
}

// The watched rows are read under a Pods list's place.
func TestTheGPURowsAreReadUnderAPodListsPlace(t *testing.T) {
	az := &watchedAuthz{allow: true}
	s, b, api := watchedService(t, az)
	watchPods(t, b)
	for range cap(podRowSlots) {
		podRowSlots <- struct{}{}
	}
	t.Cleanup(func() {
		for range cap(podRowSlots) {
			<-podRowSlots
		}
	})
	api.podAsks = nil
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	if _, err := s.gpuDashboard(ctx, true, false); !errors.Is(err, context.DeadlineExceeded) || len(api.podAsks) != 0 {
		t.Errorf("with no place: %v, %d lists", err, len(api.podAsks))
	}
}

// A call that records what it asked (the AI's) is told the rows came from Kubeast's cache.
func TestTheGPURowsAreInTheTrailAsTheCaches(t *testing.T) {
	s, b, _ := watchedService(t, &watchedAuthz{allow: true})
	watchPods(t, b)
	rec := &accesstrail.Recorder{}
	if _, err := s.gpuDashboard(accesstrail.NewContext(context.Background(), rec), false, false); err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(rec.Snapshot().Requests, func(r accesstrail.Request) bool {
		return r.Source == "cache" && r.Cache == "pod rows (watched as "+overviewCacheUser+")"
	}) {
		t.Errorf("trail %+v", rec.Snapshot().Requests)
	}
}

// A watch that says nothing is not current for ever: once it has had two bookmarks, after podWatchQuiet; and in any case
// once it is past the timeout it asked for.
func TestASilentPodWatchIsNotCurrent(t *testing.T) {
	was := podWatchSettle
	t.Cleanup(func() { podWatchSettle = was })
	podWatchSettle = time.Hour
	p := &podWatch{}
	age := func(d time.Duration) { ageWatch(p, d) }
	n := p.opened(false, 5*time.Minute)
	p.said(n, false)
	p.said(n, true)
	age(4 * time.Minute)
	if !p.current() {
		t.Error("one bookmark: a quiet cluster gets no more, and is not current")
	}
	age(2 * time.Minute)
	if p.current() {
		t.Error("current past the timeout it asked for")
	}
	p = &podWatch{}
	n = p.opened(false, time.Hour)
	p.said(n, true)
	p.said(n, true)
	age(podWatchQuiet - time.Second)
	if !p.current() {
		t.Error("not current before podWatchQuiet")
	}
	age(2 * time.Second)
	if p.current() {
		t.Error("current after podWatchQuiet of nothing")
	}
	p.said(n, false)
	if p.current() {
		t.Error("current at the first word after a silence")
	}
	podWatchSettle = 0
	if !p.current() {
		t.Error("not current a while after it")
	}
}

// ageWatch is d passing with nothing said on p.
func ageWatch(p *podWatch, d time.Duration) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.heard = p.heard.Add(-d)
	if !p.overdue.IsZero() {
		p.overdue = p.overdue.Add(-d)
	}
}

// A silent watch that ends is a break however soon the next one opens: what it did not say is still to come.
func TestAWatchOpenedAfterASilentOneSettlesFirst(t *testing.T) {
	was := podWatchSettle
	t.Cleanup(func() { podWatchSettle = was })
	for _, c := range []struct {
		name      string
		bookmarks int
		quiet     time.Duration
		current   bool
	}{
		{"ended in its time", 2, time.Second, true},
		{"quiet after two bookmarks", 2, podWatchQuiet + time.Second, false},
		{"past the timeout it asked for", 0, 6 * time.Minute, false},
	} {
		for _, watchList := range []bool{false, true} {
			podWatchSettle = time.Hour
			p := &podWatch{}
			n := p.opened(false, 5*time.Minute)
			for range c.bookmarks {
				p.said(n, true)
			}
			ageWatch(p, c.quiet)
			p.closed(n)
			n = p.opened(watchList, 5*time.Minute)
			p.told(n)
			// a watch list is a break after any watch that ended
			if want := c.current && !watchList; p.current() != want {
				t.Errorf("%s, watch list %t: current %t", c.name, watchList, !want)
			}
			podWatchSettle = 0
			if !p.current() {
				t.Errorf("%s, watch list %t: not current a while after", c.name, watchList)
			}
		}
	}
}

// A break lasts until a watch has stayed open for podWatchSettle, however many short ones follow it.
func TestAShortWatchDoesNotEndABreak(t *testing.T) {
	was := podWatchSettle
	t.Cleanup(func() { podWatchSettle = was })
	podWatchSettle = time.Hour
	stay := func(p *podWatch) {
		p.mu.Lock()
		defer p.mu.Unlock()
		p.since = p.since.Add(-2 * time.Hour)
	}
	// reopen ends watch n and opens the next at once
	reopen := func(p *podWatch, n uint64) uint64 {
		p.closed(n)
		return p.opened(false, time.Hour)
	}

	p := &podWatch{}
	n := p.opened(false, time.Hour)
	// short watches with no break behind them change nothing
	n = reopen(p, reopen(p, n))
	if !p.current() {
		t.Error("not current after short watches with no break")
	}
	p.said(n, true)
	p.said(n, true)
	ageWatch(p, podWatchQuiet+time.Second)
	n = reopen(p, n)
	for range 3 {
		n = reopen(p, n)
		if p.current() {
			t.Fatal("current at a watch that follows a short one after a silence")
		}
	}
	stay(p)
	if !p.current() {
		t.Error("not current once a watch has stayed")
	}
	reopen(p, n)
	if !p.current() {
		t.Error("not current at the watch after one that stayed")
	}

	// a watch list that ended before its list did
	p = &podWatch{}
	p.closed(p.opened(false, time.Hour))
	n = p.opened(true, time.Hour)
	reopen(p, n)
	if p.current() {
		t.Error("current at the watch after a list that did not end")
	}
}

// The watch list says what the reflector asked it to be ended after.
func TestThePodWatchIsOverdueByTheTimeoutAsked(t *testing.T) {
	_, b, _ := watchedService(t, &watchedAuthz{allow: true})
	watchPods(t, b)
	w := &b.syncedInformers().podWatch
	w.mu.Lock()
	defer w.mu.Unlock()
	// the reflector asks 5 to 10 minutes
	if d := w.overdue.Sub(w.since) - podWatchOverrun; d < 5*time.Minute || d > 10*time.Minute {
		t.Errorf("overdue %v after it opened", d)
	}
}

// A watch stopped while it holds an event ends, and so does its goroutine.
func TestAStoppedWatchHoldsNothing(t *testing.T) {
	for name, wrap := range map[string]func(watch.Interface) watch.Interface{
		"the pods'":  func(w watch.Interface) watch.Interface { return new(podWatch).follow(w, true, 0) },
		"the nodes'": markInitialEvents,
	} {
		inner := watch.NewFakeWithChanSize(1, false)
		w := wrap(inner)
		inner.Add(&corev1.Pod{})
		if !eventually(t, 5*time.Second, func() bool { return len(inner.ResultChan()) == 0 }) {
			t.Fatal("not taken")
		}
		w.Stop()
		time.Sleep(100 * time.Millisecond)
		select {
		case _, held := <-w.ResultChan():
			if held {
				t.Errorf("%s watch still hands an event after Stop", name)
			}
		case <-time.After(5 * time.Second):
			t.Errorf("%s watch did not end", name)
		}
	}
}

// The watch the informers open is noted with the timeout they asked of it.
func TestTheInformersPodWatchIsNotedWithItsTimeout(t *testing.T) {
	_, b, _ := watchedService(t, &watchedAuthz{allow: true})
	watchPods(t, b)
	p := &b.syncedInformers().podWatch
	p.mu.Lock()
	defer p.mu.Unlock()
	if left := time.Until(p.overdue); left < 5*time.Minute || left > 10*time.Minute+podWatchOverrun {
		t.Errorf("overdue in %s", left)
	}
}
