package k8s

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// goldenGraph: 24 pods of a ReplicaSet, and 12 of a StatefulSet with an instance label, each with a claim and its volume.
func goldenGraph() *rgResources {
	const instance = "app.kubernetes.io/instance"
	res := webGraph(24)
	res.statefulSets = []appsv1.StatefulSet{{ObjectMeta: metav1.ObjectMeta{Namespace: "shop", Name: "db", Labels: map[string]string{instance: "db"}},
		Spec: appsv1.StatefulSetSpec{VolumeClaimTemplates: []corev1.PersistentVolumeClaim{{ObjectMeta: metav1.ObjectMeta{Name: "data"}}}}}}
	for i := 0; i < 12; i++ {
		name := fmt.Sprintf("db-%02d", i)
		p := groupTestPod(name, "StatefulSet", "db", "node-a", labelled(instance, "db"), func(p *corev1.Pod) {
			p.Spec.Volumes = append(p.Spec.Volumes, corev1.Volume{Name: "data", VolumeSource: corev1.VolumeSource{
				PersistentVolumeClaim: &corev1.PersistentVolumeClaimVolumeSource{ClaimName: "data-" + name}}})
		})
		res.pods = append(res.pods, toRGPod(&p))
		res.pvcs = append(res.pvcs, corev1.PersistentVolumeClaim{
			ObjectMeta: metav1.ObjectMeta{Namespace: "shop", Name: "data-" + name, Labels: map[string]string{instance: "db"}},
			Spec:       corev1.PersistentVolumeClaimSpec{VolumeName: "pv-" + name},
		})
		res.pvs = append(res.pvs, corev1.PersistentVolume{ObjectMeta: metav1.ObjectMeta{Name: "pv-" + name}})
	}
	return res
}

// The answers without a grouping and by node are byte for byte those of the code before the other groupings. The file
// is written by running this test on that code with UPDATE_GRAPH_GOLDEN=1; it uses nothing that code does not have.
func TestResourceGraphAnswerUnchanged(t *testing.T) {
	answers := map[string]interface{}{}
	for _, by := range []string{"", "node"} {
		nodes, edges := buildResourceGraph(goldenGraph(), []string{"shop"}, ResourceGraphOptions{GroupPods: true, GroupBy: by})
		answers["group_by="+by] = buildResourceGraphResponse(nodes, edges)
	}
	got, err := json.MarshalIndent(answers, "", " ")
	if err != nil {
		t.Fatal(err)
	}
	const file = "testdata/resource_graph_grouping_golden.json"
	if os.Getenv("UPDATE_GRAPH_GOLDEN") == "1" {
		if err := os.WriteFile(file, got, 0o644); err != nil {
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
	if string(got) != string(want) {
		t.Errorf("answer differs from %s:\n%s", file, got)
	}
}
