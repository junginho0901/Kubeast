package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	authorizationv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	k8sruntime "k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// graphPod is a pod with everything a graph reads drawn at random: owners, volumes, env, pull secrets, the host
// network, restarts of init, sidecar and main containers, and the marks of an application.
func graphPod(rng *rand.Rand, ns string, i int) corev1.Pod {
	p := randomPod(rng, i)
	p.Namespace = ns
	some := func(n int) bool { return rng.Intn(n) == 0 }
	name := func(kind string) string { return fmt.Sprintf("%s-%d", kind, rng.Intn(4)) }
	p.Labels = map[string]string{"app": name("app"), "app.kubernetes.io/instance": name("rel")}
	if some(5) {
		p.Labels = nil
	}
	p.OwnerReferences = nil
	for range rng.Intn(3) {
		o := metav1.OwnerReference{APIVersion: "apps/v1", Kind: []string{"ReplicaSet", "StatefulSet", "Job"}[rng.Intn(3)], Name: name("own")}
		if !some(3) {
			o.Controller = ptrTo(some(2))
		}
		p.OwnerReferences = append(p.OwnerReferences, o)
	}
	p.Spec.HostNetwork = some(4)
	p.Spec.ServiceAccountName = name("sa")
	var optional *bool
	if some(2) {
		optional = ptrTo(some(2))
	}
	cm := func() corev1.LocalObjectReference { return corev1.LocalObjectReference{Name: name("cm")} }
	if some(2) {
		p.Spec.Volumes = append(p.Spec.Volumes,
			corev1.Volume{Name: "c", VolumeSource: corev1.VolumeSource{ConfigMap: &corev1.ConfigMapVolumeSource{LocalObjectReference: cm(), Optional: optional}}},
			corev1.Volume{Name: "s", VolumeSource: corev1.VolumeSource{Secret: &corev1.SecretVolumeSource{SecretName: name("sec")}}},
			corev1.Volume{Name: "p", VolumeSource: corev1.VolumeSource{Projected: &corev1.ProjectedVolumeSource{Sources: []corev1.VolumeProjection{
				{ConfigMap: &corev1.ConfigMapProjection{LocalObjectReference: corev1.LocalObjectReference{Name: rootCAConfigMap}}},
				{Secret: &corev1.SecretProjection{LocalObjectReference: corev1.LocalObjectReference{Name: name("sec")}, Optional: optional}}}}}})
	}
	if some(3) {
		// a StatefulSet's claim ends in the pod's name; another does not
		claim := "data-" + p.Name
		if some(2) {
			claim = name("claim")
		}
		p.Spec.Volumes = append(p.Spec.Volumes, corev1.Volume{Name: "d", VolumeSource: corev1.VolumeSource{PersistentVolumeClaim: &corev1.PersistentVolumeClaimVolumeSource{ClaimName: claim}}})
	}
	if some(6) {
		p.Spec.Volumes = append(p.Spec.Volumes, corev1.Volume{Name: "scratch", VolumeSource: corev1.VolumeSource{Ephemeral: &corev1.EphemeralVolumeSource{}}})
	}
	if some(3) {
		p.Spec.ImagePullSecrets = []corev1.LocalObjectReference{{Name: name("sec")}}
	}
	always := corev1.ContainerRestartPolicyAlways
	main := corev1.Container{Name: "app"}
	if some(3) {
		main.EnvFrom = []corev1.EnvFromSource{{ConfigMapRef: &corev1.ConfigMapEnvSource{LocalObjectReference: cm(), Optional: optional}}}
		main.Env = []corev1.EnvVar{{Name: "K", ValueFrom: &corev1.EnvVarSource{SecretKeyRef: &corev1.SecretKeySelector{LocalObjectReference: corev1.LocalObjectReference{Name: name("sec")}, Key: "k"}}}}
	}
	p.Spec.Containers = []corev1.Container{main}
	p.Status.ContainerStatuses = []corev1.ContainerStatus{{Name: "app", RestartCount: int32(rng.Intn(3)), Ready: some(2), State: corev1.ContainerState{Running: &corev1.ContainerStateRunning{}}}}
	if some(3) {
		p.Spec.InitContainers = []corev1.Container{{Name: "side", RestartPolicy: &always}, {Name: "init"}}
		p.Status.InitContainerStatuses = []corev1.ContainerStatus{{Name: "side", RestartCount: int32(rng.Intn(5)), Started: ptrTo(true), Ready: true, State: corev1.ContainerState{Running: &corev1.ContainerStateRunning{}}},
			{Name: "init", RestartCount: int32(rng.Intn(5)), State: corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{Reason: "Completed"}}}}
	}
	if some(4) {
		p.Annotations = map[string]string{"argocd.argoproj.io/tracking-id": name("argo") + ":apps/Deployment:x", rgHelmNameAnnotation: name("helm"), rgHelmNamespaceAnnotation: ns}
	}
	return *p
}

// A row makes the same pod of a graph as the pod listed.
func TestAWatchedRowMakesTheGraphPodOfTheListedOne(t *testing.T) {
	rng := rand.New(rand.NewSource(1))
	in := newInterner()
	made := rowGraphPods{labels: map[string]map[string]string{}, owners: map[*podShared][]metav1.OwnerReference{}}
	for i := range 20_000 {
		p := graphPod(rng, "ns", i)
		got, want := made.pod(toPodRow(&p, in)), toRGPod(&p)
		if len(want.labels) == 0 {
			want.labels = nil
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("pod %d\n rows %#v\n list %#v", i, got, want)
		}
	}
}

// graphClusterAPI is two namespaces of a large graph and one of a small, listed as the caller and watched; authz
// answers the reviews, refusing the namespaces in deny.
type graphAuthz struct {
	mu    sync.Mutex
	deny  []string
	err   error
	asked []string
	// run at each question, before it is answered
	on func()
}

func (a *graphAuthz) questions() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := slices.Clone(a.asked)
	a.asked = nil
	slices.Sort(out)
	return out
}

func graphCluster(t *testing.T, a *graphAuthz) (*Service, *clientBundle, *listAPI) {
	t.Helper()
	rng := rand.New(rand.NewSource(2))
	var pods []corev1.Pod
	for ns, n := range map[string]int{"big": 620, "big-b": 540, "small": 7} {
		for i := range n {
			pods = append(pods, graphPod(rng, ns, len(ns)*100_000+i))
		}
	}
	slices.SortFunc(pods, func(x, y corev1.Pod) int { return strings.Compare(x.Namespace+"/"+x.Name, y.Namespace+"/"+y.Name) })
	api := &listAPI{pods: pods, refused: map[string]bool{}}
	s := api.serve(t)
	var objs []k8sruntime.Object
	for i := range api.pods {
		objs = append(objs, &api.pods[i])
	}
	authz := fake.NewSimpleClientset()
	authz.PrependReactor("create", "selfsubjectaccessreviews", func(act k8stesting.Action) (bool, k8sruntime.Object, error) {
		review := act.(k8stesting.CreateAction).GetObject().(*authorizationv1.SelfSubjectAccessReview).DeepCopy()
		ra := review.Spec.ResourceAttributes
		if ra.Verb != "list" || ra.Resource != "pods" || ra.Group != "" {
			t.Errorf("asked %+v", ra)
		}
		if a.on != nil {
			a.on()
		}
		a.mu.Lock()
		defer a.mu.Unlock()
		a.asked = append(a.asked, ra.Namespace)
		review.Status.Allowed = !slices.Contains(a.deny, ra.Namespace)
		return true, review, a.err
	})
	b := &clientBundle{clientset: s.clientsetCtx(context.Background()), cacheClient: fake.NewSimpleClientset(objs...), authz: authz.AuthorizationV1()}
	s.defaultBundle.Store(b)
	t.Cleanup(func() { _ = b.Close() })
	return s, b, api
}

func graphAnswer(t *testing.T, s *Service, ctx context.Context, namespaces []string, opts ResourceGraphOptions) string {
	t.Helper()
	var place graphPlace
	defer place.done()
	nodes, edges, forbidden, err := s.resourceGraphParts(ctx, namespaces, opts, &place)
	if err != nil {
		t.Fatal(err)
	}
	answer := buildResourceGraphAnswer(nodes, edges)
	if opts.GroupBy == "app" {
		answer.GroupNames = graphGroupNames(nodes)
	}
	answer.ForbiddenKinds = forbidden
	body, err := json.Marshal(answer)
	if err != nil {
		t.Fatal(err)
	}
	return string(body)
}

// podListsOf takes the pod list paths asked since the last call.
func podListsOf(api *listAPI) []string {
	api.mu.Lock()
	defer api.mu.Unlock()
	var out []string
	for _, p := range api.paths {
		if strings.HasSuffix(p, "/pods") {
			out = append(out, p)
		}
	}
	api.paths = nil
	slices.Sort(out)
	return slices.Compact(out)
}

func TestTheGraphOfWatchedRowsIsTheListedOne(t *testing.T) {
	a := &graphAuthz{}
	s, b, api := graphCluster(t, a)
	chosen := [][]string{{"big"}, {"big", "small", "big-b"}, nil, {"big", "big"}}
	options := []ResourceGraphOptions{{}, {GroupPods: true}, {GroupPods: true, GroupBy: "app"}, {GroupPods: true, GroupBy: "instance"}}
	var listed []string
	for _, namespaces := range chosen {
		for _, o := range options {
			listed = append(listed, graphAnswer(t, s, context.Background(), namespaces, o))
		}
	}
	if q := a.questions(); q != nil {
		t.Fatalf("asked %q with no watch", q)
	}
	if b.syncedInformers() != nil {
		t.Fatal("the graph started the watches")
	}
	podListsOf(api)
	watchPods(t, b)
	podListsOf(api)
	i := 0
	for _, namespaces := range chosen {
		for _, o := range options {
			if got := graphAnswer(t, s, context.Background(), namespaces, o); got != listed[i] {
				at := 0
				for at < min(len(got), len(listed[i])) && got[at] == listed[i][at] {
					at++
				}
				t.Fatalf("%q %+v: differs at %d\n rows %.300s\n list %.300s", namespaces, o, at, got[max(at-100, 0):], listed[i][max(at-100, 0):])
			}
			i++
		}
		var lists []string
		if slices.Contains(namespaces, "small") {
			lists = []string{"/api/v1/namespaces/small/pods"}
		}
		if got := podListsOf(api); !slices.Equal(got, lists) {
			t.Errorf("%q: listed %q, want %q", namespaces, got, lists)
		}
		var asked []string
		for _, ns := range namespaces {
			if ns != "small" {
				asked = append(asked, ns)
			}
		}
		if namespaces == nil {
			asked = []string{""}
		}
		slices.Sort(asked)
		// one question a namespace at every open, never a kept answer
		var want []string
		for _, ns := range asked {
			for range options {
				want = append(want, ns)
			}
		}
		if got := a.questions(); !slices.Equal(got, want) {
			t.Errorf("%q: asked %q, want %q", namespaces, got, want)
		}
	}
}

func TestTheGraphListsThePodsItMayNotReadFromRows(t *testing.T) {
	a := &graphAuthz{}
	s, b, api := graphCluster(t, a)
	watchPods(t, b)
	podListsOf(api)
	all := []string{"big", "big-b", "small"}
	allowed := graphAnswer(t, s, context.Background(), all, ResourceGraphOptions{})
	podListsOf(api)
	a.questions()

	// one namespace refused: its pods are asked of the cluster, which refuses them, as ever
	a.deny, api.refused["/api/v1/namespaces/big-b/pods"] = []string{"big-b"}, true
	got := graphAnswer(t, s, context.Background(), all, ResourceGraphOptions{})
	if want := []string{"/api/v1/namespaces/big-b/pods", "/api/v1/namespaces/small/pods"}; !slices.Equal(podListsOf(api), want) {
		t.Errorf("one refused: did not list %q", want)
	}
	if got == allowed || !strings.Contains(got, `"Pod (big-b)"`) || strings.Contains(got, `"Pod/big-b/`) {
		t.Errorf("one refused: %.200s", got)
	}
	// the rows are not given on a no, whatever the list would say
	delete(api.refused, "/api/v1/namespaces/big-b/pods")
	graphAnswer(t, s, context.Background(), []string{"big-b"}, ResourceGraphOptions{})
	if want := []string{"/api/v1/namespaces/big-b/pods"}; !slices.Equal(podListsOf(api), want) {
		t.Errorf("refused: did not list %q", want)
	}

	// no answer to the question
	a.deny, a.err = nil, errors.New("no answer")
	if got := graphAnswer(t, s, context.Background(), all, ResourceGraphOptions{}); got != allowed {
		t.Error("no answer: another graph")
	}
	if got := podListsOf(api); len(got) != 3 {
		t.Errorf("no answer: listed %q", got)
	}
}

func TestTheGraphReadsNoRowsItShouldNot(t *testing.T) {
	a := &graphAuthz{}
	s, b, api := graphCluster(t, a)
	watchPods(t, b)
	ns := []string{"big"}
	lists := func(why string, ctx context.Context, asked int) {
		t.Helper()
		podListsOf(api)
		a.questions()
		graphAnswer(t, s, ctx, ns, ResourceGraphOptions{})
		if got := podListsOf(api); len(got) != 1 {
			t.Errorf("%s: listed %q", why, got)
		}
		if got := a.questions(); len(got) != asked {
			t.Errorf("%s: asked %q, want %d", why, got, asked)
		}
	}
	scoped := auth.WithPayload(context.Background(), auth.TokenPayload{Namespaces: map[string][]string{string(ctxClusterID(context.Background())): {"other"}}})
	lists("a grant of other namespaces", scoped, 0)

	s.gitops.TrackingAnnotation = "example.com/id"
	lists("another tracking annotation", context.Background(), 0)
	s.gitops.TrackingAnnotation = podTrackingAnnotation

	ci := b.syncedInformers()
	n := ci.podWatch.n
	ci.podWatch.closed(n)
	lists("the watch broken", context.Background(), 0)
	ci.podWatch.mu.Lock()
	ci.podWatch.open, ci.podWatch.behind, ci.podWatch.since = true, false, time.Now()
	ci.podWatch.mu.Unlock()

	// a silent watch ended and the next one opened at once: its rows are not caught up yet
	settle := podWatchSettle
	t.Cleanup(func() { podWatchSettle = settle })
	podWatchSettle = time.Hour
	ci.podWatch.mu.Lock()
	ci.podWatch.bookmarks, ci.podWatch.heard = 2, time.Now().Add(-podWatchQuiet)
	n = ci.podWatch.n
	ci.podWatch.mu.Unlock()
	ci.podWatch.closed(n)
	ci.podWatch.opened(false, 0)
	lists("a watch opened after a silent one", context.Background(), 0)
	ci.podWatch.mu.Lock()
	ci.podWatch.behind = false
	ci.podWatch.mu.Unlock()

	// a wait for the place outlives the yes: asked again, and a no then is a list
	wait := graphAskAgainAfter
	graphAskAgainAfter = 0
	t.Cleanup(func() { graphAskAgainAfter = wait })
	podListsOf(api)
	a.questions()
	graphAnswer(t, s, context.Background(), ns, ResourceGraphOptions{})
	if got := a.questions(); len(got) != 2 {
		t.Errorf("after a wait: asked %q", got)
	}
	if got := podListsOf(api); len(got) != 0 {
		t.Errorf("after a wait: listed %q", got)
	}

	// what changes during the wait: a no, no answer, the watch breaking
	questions := 0
	atSecond := func(change func()) {
		questions = 0
		a.on = func() {
			if questions++; questions == 2 {
				change()
			}
		}
	}
	atSecond(func() { a.deny = []string{"big"} })
	lists("a no after a wait", context.Background(), 2)
	a.deny = nil
	atSecond(func() { a.err = errors.New("no answer") })
	lists("no answer after a wait", context.Background(), 2)
	a.err = nil
	atSecond(func() { ci.podWatch.closed(ci.podWatch.n) })
	lists("the watch broken during a wait", context.Background(), 2)
	a.on = nil
}

// A question that is long in being answered is not asked a second time when the place is free.
func TestTheGraphAsksOnceWhenOnlyTheAnswerIsSlow(t *testing.T) {
	a := &graphAuthz{}
	s, b, _ := graphCluster(t, a)
	watchPods(t, b)
	wait := graphAskAgainAfter
	graphAskAgainAfter = 500 * time.Millisecond
	t.Cleanup(func() { graphAskAgainAfter = wait })
	a.on = func() { time.Sleep(700 * time.Millisecond) }
	graphAnswer(t, s, context.Background(), []string{"big", "big-b"}, ResourceGraphOptions{})
	if got := a.questions(); !slices.Equal(got, []string{"big", "big-b"}) {
		t.Errorf("asked %q", got)
	}
}

// The other kinds are read once the graph has its place, not after the last namespace's rows.
func TestTheGraphReadsTheOtherKindsBesideTheNamespacesRows(t *testing.T) {
	a := &graphAuthz{}
	s, b, api := graphCluster(t, a)
	watchPods(t, b)
	podListsOf(api)
	services := func() bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return slices.ContainsFunc(api.paths, func(p string) bool { return strings.HasSuffix(p, "/services") })
	}
	questions, beside := 0, false
	// the second namespace's question is answered only once Services have been asked for, or after a while
	a.on = func() {
		if questions++; questions == 2 {
			beside = eventually(t, 5*time.Second, services)
		}
	}
	graphAnswer(t, s, context.Background(), []string{"big", "big-b"}, ResourceGraphOptions{})
	if !beside {
		t.Error("Services were not asked for before the last namespace's rows")
	}
}

// A grant of namespaces reads the rows of its own, each asked for, and none of another's.
func TestTheGraphOfAGrantOfNamespacesReadsItsOwnRows(t *testing.T) {
	a := &graphAuthz{}
	s, b, api := graphCluster(t, a)
	scoped := auth.WithPayload(context.Background(), auth.TokenPayload{Namespaces: map[string][]string{string(ctxClusterID(context.Background())): {"big", "big-b"}}})
	listed := graphAnswer(t, s, scoped, graphNamespaces(scoped, nil), ResourceGraphOptions{})
	watchPods(t, b)
	podListsOf(api)
	a.questions()
	if got := graphAnswer(t, s, scoped, graphNamespaces(scoped, nil), ResourceGraphOptions{}); got != listed || strings.Contains(got, `"Pod/small/`) {
		t.Error("another graph from the rows")
	}
	if got := podListsOf(api); len(got) != 0 {
		t.Errorf("listed %q", got)
	}
	if got := a.questions(); !slices.Equal(got, []string{"big", "big-b"}) {
		t.Errorf("asked %q", got)
	}
}

// A name no check of the cluster's holds to a form may have any byte, the ones a row joins with included: the graph is
// then the listed one.
func TestTheGraphListsPodsARowCannotKeep(t *testing.T) {
	for _, c := range []struct {
		what string
		set  func(p *corev1.Pod)
	}{
		{"an owner's name", func(p *corev1.Pod) {
			p.OwnerReferences = []metav1.OwnerReference{{APIVersion: "v1", Kind: "Job", Name: "a\x1fb\x1ec"}}
		}},
		{"an owner's kind", func(p *corev1.Pod) {
			p.OwnerReferences = []metav1.OwnerReference{{APIVersion: "v1", Kind: "a\x1db", Name: "a"}}
		}},
		{"a ConfigMap's name", func(p *corev1.Pod) {
			p.Spec.ImagePullSecrets = []corev1.LocalObjectReference{{Name: "a\x1eb"}}
		}},
		{"a name ending as a pod's own is kept", func(p *corev1.Pod) {
			p.Spec.ImagePullSecrets = []corev1.LocalObjectReference{{Name: "a\x01"}}
		}},
		{"an annotation", func(p *corev1.Pod) {
			p.Annotations = map[string]string{rgHelmNameAnnotation: "a\x1fb", rgHelmNamespaceAnnotation: "big"}
		}},
	} {
		t.Run(c.what, func(t *testing.T) {
			a := &graphAuthz{}
			s, b, api := graphCluster(t, a)
			i := slices.IndexFunc(api.pods, func(p corev1.Pod) bool { return p.Namespace == "big" })
			c.set(&api.pods[i])
			b.cacheClient = fake.NewSimpleClientset(func() (objs []k8sruntime.Object) {
				for i := range api.pods {
					objs = append(objs, &api.pods[i])
				}
				return objs
			}()...)
			opts := ResourceGraphOptions{GroupBy: "app"}
			listed := graphAnswer(t, s, context.Background(), []string{"big"}, opts)
			watchPods(t, b)
			podListsOf(api)
			if got := graphAnswer(t, s, context.Background(), []string{"big"}, opts); got != listed {
				t.Error("another graph")
			}
			if got := podListsOf(api); len(got) != 1 {
				t.Errorf("listed %q", got)
			}
		})
	}
}

// The claims a StatefulSet makes are named after each pod; its pods still share what a row keeps for them.
func TestPodsOfASetWithClaimsOfTheirOwnShareThem(t *testing.T) {
	in := newInterner()
	row := func(name string) *podRow {
		return toPodRow(&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Namespace: "ns", Name: name, GenerateName: "web-",
			OwnerReferences: []metav1.OwnerReference{{APIVersion: "apps/v1", Kind: "StatefulSet", Name: "web", Controller: ptrTo(true)}}},
			Spec: corev1.PodSpec{Volumes: []corev1.Volume{{Name: "d", VolumeSource: corev1.VolumeSource{PersistentVolumeClaim: &corev1.PersistentVolumeClaimVolumeSource{ClaimName: "data-" + name}}}}}}, in)
	}
	if a, b := row("web-0"), row("web-1"); a.shared != b.shared {
		t.Errorf("%q and %q", a.common().graph, b.common().graph)
	}
}
