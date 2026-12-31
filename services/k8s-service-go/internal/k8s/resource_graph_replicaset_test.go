package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

const rsTracking = "example.io/tracking-id"

// rsFixtures is the ReplicaSets, Deployments and pods of namespaces "a" and "b": owned by a Deployment, by nothing and
// by two owners with the controller second; scaled to zero with and without pods left; no replicas given; and each of
// the marks and labels an application is read from.
func rsFixtures(ns string) (sets []appsv1.ReplicaSet, deployments []appsv1.Deployment, pods []corev1.Pod) {
	yes, zero, two := true, int32(0), int32(2)
	ctrl := func(kind, name string) metav1.OwnerReference {
		return metav1.OwnerReference{APIVersion: "apps/v1", Kind: kind, Name: name, UID: "u-" + "1", Controller: &yes, BlockOwnerDeletion: &yes}
	}
	add := func(name string, replicas *int32, status appsv1.ReplicaSetStatus, labels, annotations map[string]string, owners ...metav1.OwnerReference) {
		sets = append(sets, appsv1.ReplicaSet{
			ObjectMeta: metav1.ObjectMeta{Namespace: ns, Name: name, UID: "uid", ResourceVersion: "7", Labels: labels, Annotations: annotations, OwnerReferences: owners,
				ManagedFields: []metav1.ManagedFieldsEntry{{Manager: "kube-controller-manager"}}},
			Spec: appsv1.ReplicaSetSpec{Replicas: replicas, Selector: &metav1.LabelSelector{MatchLabels: labels},
				Template: corev1.PodTemplateSpec{ObjectMeta: metav1.ObjectMeta{Labels: labels}, Spec: corev1.PodSpec{Containers: []corev1.Container{{Name: "c", Image: "i"}}}}},
			Status: status,
		})
		pods = append(pods, corev1.Pod{ObjectMeta: metav1.ObjectMeta{Namespace: ns, Name: name + "-p", Labels: labels,
			OwnerReferences: []metav1.OwnerReference{ctrl("ReplicaSet", name)}}})
	}
	ready := appsv1.ReplicaSetStatus{Replicas: 2, ReadyReplicas: 2, AvailableReplicas: 2}
	add("tracked-1", &two, ready, map[string]string{"app": "t"}, map[string]string{
		rsTracking: "shop:apps/Deployment:" + ns + "/tracked", "argocd.argoproj.io/installation-id": "one", "deployment.kubernetes.io/revision": "3"}, ctrl("Deployment", "tracked"))
	add("helm-1", &two, appsv1.ReplicaSetStatus{Replicas: 2, ReadyReplicas: 1}, map[string]string{"app.kubernetes.io/managed-by": "Helm", "app.kubernetes.io/instance": "rel"},
		map[string]string{"meta.helm.sh/release-name": "rel", "meta.helm.sh/release-namespace": ns}, ctrl("Deployment", "helm"))
	add("named-1", &two, ready, map[string]string{"app.kubernetes.io/name": "n", "app.kubernetes.io/part-of": "suite", "app.kubernetes.io/instance": "inst"}, nil)
	add("orphan", nil, appsv1.ReplicaSetStatus{}, nil, nil)
	add("two-owners", &two, appsv1.ReplicaSetStatus{}, map[string]string{"app": "o"}, nil,
		metav1.OwnerReference{APIVersion: "example.io/v1", Kind: "Extra", Name: "x"}, ctrl("Deployment", "tracked"))
	add("old-0", &zero, appsv1.ReplicaSetStatus{}, map[string]string{"app.kubernetes.io/name": "old"}, nil, ctrl("Deployment", "tracked"))
	add("leaving-0", &zero, appsv1.ReplicaSetStatus{Replicas: 1, ReadyReplicas: 1}, nil, nil, ctrl("Deployment", "helm"))
	for _, name := range []string{"tracked", "helm"} {
		deployments = append(deployments, appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Namespace: ns, Name: name}, Spec: appsv1.DeploymentSpec{Replicas: &two}})
	}
	return sets, deployments, pods
}

// rsServer serves the fixtures, refuses the ReplicaSets of the named namespaces ("" for the cluster-wide list) and
// writes down each request.
func rsServer(t *testing.T, refused []string, asked *[]string) *Service {
	t.Helper()
	var mu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		mu.Lock()
		*asked = append(*asked, r.Method+" "+r.URL.RequestURI())
		mu.Unlock()
		namespaces := []string{"a", "b"}
		ns := ""
		if _, rest, ok := strings.Cut(r.URL.Path, "/namespaces/"); ok {
			ns, _, _ = strings.Cut(rest, "/")
			namespaces = []string{ns}
		}
		var sets appsv1.ReplicaSetList
		var deployments appsv1.DeploymentList
		var pods corev1.PodList
		for _, n := range namespaces {
			s, d, p := rsFixtures(n)
			sets.Items, deployments.Items, pods.Items = append(sets.Items, s...), append(deployments.Items, d...), append(pods.Items, p...)
		}
		var out any
		switch r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:] {
		case "replicasets":
			if slices.Contains(refused, ns) {
				w.WriteHeader(http.StatusForbidden)
				_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403}`))
				return
			}
			out = sets
		case "deployments":
			out = deployments
		case "pods":
			out = pods
		default:
			out = map[string]any{"items": []any{}}
		}
		_ = json.NewEncoder(w).Encode(out)
	}))
	t.Cleanup(srv.Close)
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL, QPS: -1})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{cache: cache.New("", 0, 0, ""), gitops: gitops.Config{Enabled: true, TrackingAnnotation: rsTracking, InstanceLabel: "app.kubernetes.io/instance"}}
	s.defaultBundle.Store(&clientBundle{clientset: cs})
	return s
}

// The graph's answer and its requests are byte for byte those of the code that held whole ReplicaSets. The file is
// written by running this test on that code with UPDATE_GRAPH_GOLDEN=1.
func TestResourceGraphReplicaSetAnswerUnchanged(t *testing.T) {
	cases := []struct {
		name       string
		namespaces []string
		refused    []string
	}{
		{"two namespaces", []string{"a", "b"}, nil},
		{"the cluster", nil, nil},
		{"one namespace of a narrow grant", []string{"a"}, nil},
		{"refused in one namespace", []string{"a", "b"}, []string{"b"}},
		{"refused everywhere", []string{"a", "b"}, []string{"a", "b"}},
	}
	got := map[string]any{}
	for _, c := range cases {
		for _, o := range []ResourceGraphOptions{{}, {GroupBy: "app"}, {GroupBy: "part-of"}, {GroupBy: "instance"}, {GroupBy: "name"}, {GroupBy: "node", GroupPods: true}, {GroupBy: "app", GroupPods: true}} {
			var asked []string
			answer, err := rsServer(t, c.refused, &asked).GetResourceGraph(context.Background(), c.namespaces, o)
			if err != nil {
				t.Fatal(err)
			}
			slices.Sort(asked)
			got[fmt.Sprintf("%s, by=%s pods=%v", c.name, o.GroupBy, o.GroupPods)] = map[string]any{"answer": answer, "asked": asked}
		}
	}
	raw, err := json.MarshalIndent(got, "", " ")
	if err != nil {
		t.Fatal(err)
	}
	const file = "testdata/resource_graph_replicaset_golden.json"
	if os.Getenv("UPDATE_GRAPH_GOLDEN") == "1" {
		if err := os.WriteFile(file, raw, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(file)
	if errors.Is(err, fs.ErrNotExist) {
		t.Fatal("no " + file + ": see the comment above")
	}
	if err != nil {
		t.Fatal(err)
	}
	if string(raw) != string(want) {
		out := t.TempDir() + "/got.json"
		_ = os.WriteFile(out, raw, 0o644)
		t.Errorf("answer differs from %s (%d bytes, want %d)", file, len(raw), len(want))
	}
}
