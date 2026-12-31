package k8s

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	k8sruntime "k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// Pods of one level say the same reason and stand in one order however they are read: the first by name, whether
// they are listed as the person or folded from the informers, whose order changes from read to read.
func TestApplicationReasonIsTheSameEveryRead(t *testing.T) {
	words := []string{"CrashLoopBackOff", "ImagePullBackOff", "ErrImagePull"}
	at := metav1.Unix(1767225600, 0)
	pod := func(name, app, chart, word string, failed bool) *corev1.Pod {
		p := &corev1.Pod{TypeMeta: metav1.TypeMeta{APIVersion: "v1", Kind: "Pod"},
			ObjectMeta: metav1.ObjectMeta{Namespace: "shop", Name: name, CreationTimestamp: at,
				Labels: map[string]string{"app.kubernetes.io/name": app, "helm.sh/chart": chart}},
			Spec:   corev1.PodSpec{Containers: []corev1.Container{{Name: "c"}}},
			Status: corev1.PodStatus{Phase: corev1.PodPending}}
		state := corev1.ContainerState{Waiting: &corev1.ContainerStateWaiting{Reason: word}}
		if failed {
			p.Status.Phase = corev1.PodFailed
			state = corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{Reason: word, ExitCode: 1, FinishedAt: at}}
		}
		p.Status.ContainerStatuses = []corev1.ContainerStatus{{Name: "c", State: state}}
		return p
	}
	three := func(failed bool) (pods []*corev1.Pod) {
		for i, word := range words {
			pods = append(pods, pod(fmt.Sprintf("tool-%d", i), "web", "web-1", word, failed))
		}
		return pods
	}
	many := func(failed bool) (pods []*corev1.Pod) {
		for i := range appObjectsListed + 50 {
			pods = append(pods, pod(fmt.Sprintf("tool-%03d", i), "web", "web-1", words[i%len(words)], failed))
		}
		return pods
	}
	// the orders a direct read is given: as named, turned round, and each rotated
	orders := func(pods []*corev1.Pod) (out [][]*corev1.Pod) {
		back := slices.Clone(pods)
		slices.Reverse(back)
		for _, in := range [][]*corev1.Pod{pods, back} {
			for i := range 3 {
				out = append(out, slices.Concat(in[i:], in[:i]))
			}
		}
		return out
	}
	both := func(pods []*corev1.Pod) (c *appCluster, objects []k8sruntime.Object) {
		c = &appCluster{items: map[string][]string{}}
		for _, p := range pods {
			raw, err := json.Marshal(p)
			if err != nil {
				t.Fatal(err)
			}
			c.items["pods"] = append(c.items["pods"], string(raw))
			objects = append(objects, p.DeepCopy())
		}
		return c, objects
	}
	// appService without the client's request limit, which would take a minute over the reads here
	direct := func(c *appCluster) *Service {
		srv := httptest.NewServer(http.HandlerFunc(c.serve))
		t.Cleanup(srv.Close)
		cfg := &rest.Config{Host: srv.URL, QPS: -1}
		cs := kubernetes.NewForConfigOrDie(cfg)
		s := appPlainService()
		s.defaultBundle.Store(&clientBundle{clientset: cs, dynamic: dynamic.NewForConfigOrDie(cfg), discovery: cs.Discovery()})
		return s
	}
	for name, tc := range map[string]struct {
		pods  []*corev1.Pod
		first string
	}{
		"failing":            {three(false), "tool-0"},
		"failed at one time": {three(true), "tool-0"},
		"two sets of labels": {[]*corev1.Pod{pod("a", "web", "web-1", words[0], false), pod("b", "web", "web-2", words[1], false),
			pod("c", "web", "web-2", words[2], false), pod("d", "web", "web-1", words[2], false)}, "a"},
		"more failing than are listed": {many(false), "tool-000"},
		"more failed than are listed":  {many(true), "tool-000"},
	} {
		want := ""
		check := func(how string, out *ApplicationObjects, err error) {
			t.Helper()
			if err != nil {
				t.Fatal(name, how, err)
			}
			if out.Reason == nil || out.Reason.Name != tc.first || len(out.Objects) == 0 || out.Objects[0].Name != tc.first {
				t.Errorf("%s, %s: reason %+v, want the Pod %s first", name, how, out.Reason, tc.first)
				return
			}
			raw, err := json.Marshal([]any{out.Status, out.Reason, out.Objects})
			if err != nil {
				t.Fatal(err)
			}
			if want == "" {
				want = string(raw)
			}
			if string(raw) != want {
				t.Errorf("%s, %s: another answer, reason %+v", name, how, out.Reason)
			}
		}
		for i, order := range orders(tc.pods) {
			c, _ := both(order)
			out, err := direct(c).GetApplicationObjects(appAs("a"), "shop/web", []string{"shop"}, true)
			check(fmt.Sprintf("listed in order %d", i), out, err)
		}
		c, objects := both(tc.pods)
		a := &appShare{c: appCluster{items: c.items}}
		s, _ := a.service(t, objects...)
		for i := range 20 {
			out, err := s.GetApplicationObjects(wideCaller("a@x"), "shop/web", []string{"shop"}, true)
			check(fmt.Sprintf("informer read %d", i), out, err)
		}
	}

	// the application picker of the Pods page: web's first Pod by name is before api's, its last one behind
	pods := []*corev1.Pod{pod("a", "web", "web-1", words[0], false), pod("m", "api", "api-1", words[0], false),
		pod("z", "web", "web-1", words[0], false)}
	picked := func(how string, out *AppMembers, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(how, err)
		}
		var names []string
		for _, app := range out.Apps {
			names = append(names, app.Name)
		}
		if !slices.Equal(names, []string{"web", "api"}) {
			t.Errorf("%s: applications %v", how, names)
		}
	}
	for i, order := range orders(pods) {
		c, _ := both(order)
		out, err := direct(c).podAppMembers(appAs("a"), []string{"shop"}, true)
		picked(fmt.Sprintf("listed in order %d", i), out, err)
	}
	c, objects := both(pods)
	a := &appShare{c: appCluster{items: c.items}}
	s, _ := a.service(t, objects...)
	for i := range 20 {
		out, err := s.podAppMembers(wideCaller("a@x"), []string{"shop"}, true)
		picked(fmt.Sprintf("informer read %d", i), out, err)
	}
}
