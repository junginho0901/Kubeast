package k8s

import (
	"slices"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// What a pod uses through an init container, a projected volume or a pull secret is linked to it, and a
// ServiceAccount to every workload kind whose template names it: without an edge an object in use reads as unused.
func TestResourceGraphReferencesBeyondVolumesAndContainers(t *testing.T) {
	ref := func(name string) corev1.LocalObjectReference { return corev1.LocalObjectReference{Name: name} }
	p := corev1.Pod{ObjectMeta: metav1.ObjectMeta{Namespace: "shop", Name: "web"}, Spec: corev1.PodSpec{
		InitContainers: []corev1.Container{{Name: "init",
			EnvFrom: []corev1.EnvFromSource{{ConfigMapRef: &corev1.ConfigMapEnvSource{LocalObjectReference: ref("init-config")}}},
			Env:     []corev1.EnvVar{{Name: "K", ValueFrom: &corev1.EnvVarSource{SecretKeyRef: &corev1.SecretKeySelector{LocalObjectReference: ref("init-secret")}}}},
		}},
		Containers: []corev1.Container{{Name: "app", EnvFrom: []corev1.EnvFromSource{{ConfigMapRef: &corev1.ConfigMapEnvSource{LocalObjectReference: ref("init-config")}}}}},
		Volumes: []corev1.Volume{{Name: "p", VolumeSource: corev1.VolumeSource{Projected: &corev1.ProjectedVolumeSource{Sources: []corev1.VolumeProjection{
			{ConfigMap: &corev1.ConfigMapProjection{LocalObjectReference: ref("projected-config")}},
			{ConfigMap: &corev1.ConfigMapProjection{LocalObjectReference: ref("kube-root-ca.crt")}},
			{Secret: &corev1.SecretProjection{LocalObjectReference: ref("projected-secret")}},
		}}}}},
		ImagePullSecrets: []corev1.LocalObjectReference{ref("pull")},
	}}
	sa := corev1.PodTemplateSpec{Spec: corev1.PodSpec{ServiceAccountName: "runner"}}
	meta := func(name string) metav1.ObjectMeta { return metav1.ObjectMeta{Namespace: "shop", Name: name} }
	res := &rgResources{
		pods:            []rgPod{toRGPod(&p)},
		serviceAccounts: []corev1.ServiceAccount{{ObjectMeta: meta("runner")}},
		statefulSets:    []appsv1.StatefulSet{{ObjectMeta: meta("db"), Spec: appsv1.StatefulSetSpec{Template: sa}}},
		cronJobs:        []batchv1.CronJob{{ObjectMeta: meta("nightly"), Spec: batchv1.CronJobSpec{JobTemplate: batchv1.JobTemplateSpec{Spec: batchv1.JobSpec{Template: sa}}}}},
		jobs:            []batchv1.Job{{ObjectMeta: meta("once"), Spec: batchv1.JobSpec{Template: sa}}},
	}
	_, edges := buildResourceGraph(res, nil, ResourceGraphOptions{})
	var got []string
	for _, e := range edges {
		if e.Type == RGEdgeMounts || e.Type == RGEdgeSAUsedBy {
			got = append(got, e.Source+" > "+e.Target)
		}
	}
	slices.Sort(got)
	want := []string{
		"Pod/shop/web > ConfigMap/shop/init-config",
		"Pod/shop/web > ConfigMap/shop/projected-config",
		"Pod/shop/web > Secret/shop/init-secret",
		"Pod/shop/web > Secret/shop/projected-secret",
		"Pod/shop/web > Secret/shop/pull",
		"ServiceAccount/shop/runner > CronJob/shop/nightly",
		"ServiceAccount/shop/runner > Job/shop/once",
		"ServiceAccount/shop/runner > StatefulSet/shop/db",
	}
	if !slices.Equal(got, want) {
		t.Errorf("edges %v, want %v", got, want)
	}
}
