package k8s

import (
	"context"
	"reflect"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	k8sruntime "k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
)

func logPod(name, ownerKind, owner, generateName, hash string, phase corev1.PodPhase) *corev1.Pod {
	yes := true
	p := overviewPod("a", name, phase)
	p.GenerateName = generateName
	if hash != "" {
		p.Labels["pod-template-hash"] = hash
	}
	p.OwnerReferences = []metav1.OwnerReference{{Kind: ownerKind, Name: owner, Controller: &yes}}
	return p
}

func logPodNames(pods []WorkloadLogPod) []string {
	out := []string{}
	for _, p := range pods {
		out = append(out, p.Name)
	}
	return out
}

// A Deployment's pods are those of its ReplicaSets, a CronJob's those of the Jobs it made, a Job's its own, and a pod of
// another workload or namespace is never in the list: the merged log may not take it in.
func TestWorkloadLogPods_FindsThePodsOfEachKind(t *testing.T) {
	objs := []k8sruntime.Object{
		logPod("web-7d9-aaa", "ReplicaSet", "web-7d9", "web-7d9-", "7d9", corev1.PodRunning),
		logPod("web-7d9-bbb", "ReplicaSet", "web-7d9", "web-7d9-", "7d9", corev1.PodRunning),
		logPod("other-5c-xxx", "ReplicaSet", "other-5c", "other-5c-", "5c", corev1.PodRunning),
		logPod("nightly-1700000000-q", "Job", "nightly-1700000000", "nightly-1700000000-", "", corev1.PodSucceeded),
		logPod("db-0", "StatefulSet", "db", "db-", "", corev1.PodRunning),
	}
	s, _, _ := pageBundle(t, fake.NewSimpleClientset(objs...), func(string) bool { return true })
	ctx := context.Background()
	for _, c := range []struct {
		kind, name string
		want       []string
	}{
		{"Deployment", "web", []string{"web-7d9-aaa", "web-7d9-bbb"}},
		{"ReplicaSet", "web-7d9", []string{"web-7d9-aaa", "web-7d9-bbb"}},
		{"CronJob", "nightly", []string{"nightly-1700000000-q"}},
		{"Job", "nightly-1700000000", []string{"nightly-1700000000-q"}},
		{"StatefulSet", "db", []string{"db-0"}},
		{"Deployment", "none", []string{}},
	} {
		got, err := s.WorkloadLogPods(ctx, "a", c.kind, c.name)
		if err != nil {
			t.Fatalf("%s/%s: %v", c.kind, c.name, err)
		}
		g := logPodNames(got)
		slicesSort(g)
		if !reflect.DeepEqual(g, c.want) {
			t.Fatalf("%s/%s: pods %v, want %v", c.kind, c.name, g, c.want)
		}
	}
}

func slicesSort(s []string) {
	for i := 1; i < len(s); i++ {
		for j := i; j > 0 && s[j] < s[j-1]; j-- {
			s[j], s[j-1] = s[j-1], s[j]
		}
	}
}

// Pods not Ready come first, then the newest: with more pods than a merged log follows, the ones that need a look stay in.
func TestWorkloadLogPods_NotReadyFirstThenNewest(t *testing.T) {
	rows := []*podRow{
		{name: "old-ready", namespace: "a", ownerKind: "StatefulSet", ownerName: "db", phase: "Running", ready: 1, containers: 1, created: 100},
		{name: "new-ready", namespace: "a", ownerKind: "StatefulSet", ownerName: "db", phase: "Running", ready: 1, containers: 1, created: 200},
		{name: "crashing", namespace: "a", ownerKind: "StatefulSet", ownerName: "db", phase: "Running", ready: 0, containers: 1, created: 50},
		{name: "elsewhere", namespace: "b", ownerKind: "StatefulSet", ownerName: "db", phase: "Running", ready: 1, containers: 1, created: 300},
	}
	got := logPodNames(workloadLogPodsOf(rows, "a", "StatefulSet", "db"))
	if want := []string{"crashing", "new-ready", "old-ready"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("order %v, want %v", got, want)
	}
}

// A caller who may not list the namespace's pods gets the refusal, not an empty list.
func TestWorkloadLogPods_ARefusalIsNotAnEmptyList(t *testing.T) {
	s, _, _ := pageBundle(t, fake.NewSimpleClientset(logPod("db-0", "StatefulSet", "db", "db-", "", corev1.PodRunning)), func(string) bool { return false })
	if pods, err := s.WorkloadLogPods(context.Background(), "a", "StatefulSet", "db"); err == nil {
		t.Fatalf("pods %v with no error, want a refusal", pods)
	}
}
