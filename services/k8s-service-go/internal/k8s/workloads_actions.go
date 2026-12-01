package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	autoscalingv1 "k8s.io/api/autoscaling/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes/scheme"
)

// The buttons on a Deployment, StatefulSet or DaemonSet: restart, scale and set image, each as kubectl makes it
// (rollout restart, scale, set image) and as the person.

// RestartedAtAnnotation is the pod template annotation `kubectl rollout restart` sets.
const RestartedAtAnnotation = "kubectl.kubernetes.io/restartedAt"

// workloadPlurals are the kinds the buttons act on, by their resource names.
var workloadPlurals = map[string]string{"Deployment": "deployments", "StatefulSet": "statefulsets", "DaemonSet": "daemonsets"}

// ScaleResult is a scale's replicas before and after.
type ScaleResult struct {
	Previous int32 `json:"previous"`
	Replicas int32 `json:"replicas"`
}

// ImageResult is a set image's container and its image before and after; Unchanged when it had that image already and
// nothing was sent, as kubectl sends nothing then.
type ImageResult struct {
	Container string `json:"container"`
	Previous  string `json:"previous"`
	Image     string `json:"image"`
	Unchanged bool   `json:"unchanged,omitempty"`
}

// RestartWorkload sets the pod template's restartedAt to now, which rolls the pods. A paused Deployment is refused as
// kubectl refuses it. It answers the time it set.
func (s *Service) RestartWorkload(ctx context.Context, namespace, name, kind string) (string, error) {
	plural, ok := workloadPlurals[kind]
	if !ok {
		return "", badInput("restarting a %s is not supported", kind)
	}
	apps := s.clientsetCtx(ctx).AppsV1()
	if kind == "Deployment" {
		d, err := apps.Deployments(namespace).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return "", fmt.Errorf("get deployment %s/%s: %w", namespace, name, err)
		}
		if d.Spec.Paused {
			return "", apierrors.NewConflict(appsv1.Resource(plural), name, errors.New("can't restart paused deployment (run rollout resume first)"))
		}
	}
	at := time.Now().Format(time.RFC3339)
	patch, _ := json.Marshal(map[string]any{"spec": map[string]any{"template": map[string]any{"metadata": map[string]any{
		"annotations": map[string]string{RestartedAtAnnotation: at},
	}}}})
	if err := s.patchWorkload(ctx, namespace, name, plural, patch); err != nil {
		return "", fmt.Errorf("restart %s %s/%s: %w", plural, namespace, name, err)
	}
	return at, nil
}

// ScaleWorkload sets a Deployment's or StatefulSet's replicas through its scale subresource, as kubectl scale does.
func (s *Service) ScaleWorkload(ctx context.Context, namespace, name, kind string, replicas int32) (ScaleResult, error) {
	plural, ok := workloadPlurals[kind]
	if !ok || kind == "DaemonSet" {
		return ScaleResult{}, badInput("scaling a %s is not supported", kind)
	}
	rest := s.clientsetCtx(ctx).AppsV1().RESTClient()
	var before autoscalingv1.Scale
	if err := rest.Get().Namespace(namespace).Resource(plural).Name(name).SubResource("scale").
		VersionedParams(&metav1.GetOptions{}, scheme.ParameterCodec).Do(ctx).Into(&before); err != nil {
		return ScaleResult{}, fmt.Errorf("get %s %s/%s scale: %w", plural, namespace, name, err)
	}
	body, _ := json.Marshal(map[string]any{"spec": map[string]int32{"replicas": replicas}})
	var after autoscalingv1.Scale
	if err := rest.Patch(types.MergePatchType).Namespace(namespace).Resource(plural).Name(name).SubResource("scale").
		VersionedParams(&metav1.PatchOptions{FieldManager: "k8s-service"}, scheme.ParameterCodec).Body(body).Do(ctx).Into(&after); err != nil {
		return ScaleResult{Previous: before.Spec.Replicas}, fmt.Errorf("scale %s %s/%s: %w", plural, namespace, name, err)
	}
	return ScaleResult{Previous: before.Spec.Replicas, Replicas: after.Spec.Replicas}, nil
}

// SetWorkloadImage sets one container's image in the pod template, an init container's too, as kubectl set image
// does. A name no container has is the caller's mistake, in kubectl's words.
func (s *Service) SetWorkloadImage(ctx context.Context, namespace, name, kind, container, image string) (ImageResult, error) {
	plural, ok := workloadPlurals[kind]
	if !ok {
		return ImageResult{}, badInput("setting the image of a %s is not supported", kind)
	}
	spec, err := s.workloadPodSpec(ctx, namespace, name, kind)
	if err != nil {
		return ImageResult{}, fmt.Errorf("get %s %s/%s: %w", plural, namespace, name, err)
	}
	field, previous, found := "", "", false
	for _, list := range []struct {
		field      string
		containers []corev1.Container
	}{{"initContainers", spec.InitContainers}, {"containers", spec.Containers}} {
		for _, c := range list.containers {
			if c.Name == container {
				field, previous, found = list.field, c.Image, true
			}
		}
	}
	res := ImageResult{Container: container, Previous: previous, Image: image}
	if !found {
		return res, badInput("unable to find container named %q", container)
	}
	if previous == image {
		res.Unchanged = true
		return res, nil
	}
	patch, _ := json.Marshal(map[string]any{"spec": map[string]any{"template": map[string]any{"spec": map[string]any{
		field: []map[string]string{{"name": container, "image": image}},
	}}}})
	if err := s.patchWorkload(ctx, namespace, name, plural, patch); err != nil {
		return res, fmt.Errorf("set image of %s %s/%s: %w", plural, namespace, name, err)
	}
	return res, nil
}

// workloadPodSpec reads the pod template's spec of the workload.
func (s *Service) workloadPodSpec(ctx context.Context, namespace, name, kind string) (corev1.PodSpec, error) {
	apps := s.clientsetCtx(ctx).AppsV1()
	switch kind {
	case "Deployment":
		d, err := apps.Deployments(namespace).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return corev1.PodSpec{}, err
		}
		return d.Spec.Template.Spec, nil
	case "StatefulSet":
		st, err := apps.StatefulSets(namespace).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return corev1.PodSpec{}, err
		}
		return st.Spec.Template.Spec, nil
	default:
		ds, err := apps.DaemonSets(namespace).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return corev1.PodSpec{}, err
		}
		return ds.Spec.Template.Spec, nil
	}
}

// patchWorkload sends a strategic merge patch to the workload, which merges containers by name.
func (s *Service) patchWorkload(ctx context.Context, namespace, name, plural string, patch []byte) error {
	return s.clientsetCtx(ctx).AppsV1().RESTClient().Patch(types.StrategicMergePatchType).Namespace(namespace).Resource(plural).Name(name).
		VersionedParams(&metav1.PatchOptions{FieldManager: "k8s-service"}, scheme.ParameterCodec).Body(patch).Do(ctx).Error()
}
