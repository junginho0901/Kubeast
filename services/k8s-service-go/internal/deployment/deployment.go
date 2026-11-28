// Package deployment is a Deployment as Kubeast lists it, one row for the list, the drawer and the live list updates
// alike.
package deployment

import (
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	utiljson "k8s.io/apimachinery/pkg/util/json"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/deploystatus"
)

// Info is the Deployment's row: its counts, images, and the status and reason deploystatus reads from its conditions.
// current_replicas is status.replicas, the pods its ReplicaSets hold, which kubectl describe prints as "total".
func Info(d *appsv1.Deployment) map[string]interface{} {
	replicas := int32(0)
	if d.Spec.Replicas != nil {
		replicas = *d.Spec.Replicas
	}

	images := make([]string, 0, len(d.Spec.Template.Spec.Containers))
	for _, c := range d.Spec.Template.Spec.Containers {
		images = append(images, c.Image)
	}
	image := ""
	if len(images) > 0 {
		image = images[0]
	}

	status, progressingReason := deploystatus.Of(d)

	var selector interface{}
	if d.Spec.Selector != nil && d.Spec.Selector.MatchLabels != nil {
		selector = d.Spec.Selector.MatchLabels
	} else {
		selector = map[string]string{}
	}

	created := ""
	if !d.CreationTimestamp.IsZero() {
		created = d.CreationTimestamp.UTC().Format(time.RFC3339)
	}

	return map[string]interface{}{
		"name":                 d.Name,
		"namespace":            d.Namespace,
		"replicas":             replicas,
		"current_replicas":     d.Status.Replicas,
		"ready_replicas":       d.Status.ReadyReplicas,
		"available_replicas":   d.Status.AvailableReplicas,
		"updated_replicas":     d.Status.UpdatedReplicas,
		"unavailable_replicas": d.Status.UnavailableReplicas,
		"progressing_reason":   progressingReason,
		"image":                image,
		"images":               images,
		"labels":               d.Labels,
		"selector":             selector,
		"status":               status,
		"created_at":           created,
	}
}

// RowOfJSON is Info's row of one Deployment of a list as the API server sends it in JSON, decoded only as far as Info
// reads it (listed): no field manager, annotation (kubectl's copy of the object among them) or pod template but its
// images. An item with a field of another type than an API server sends is decoded whole, as the typed client decodes
// it, and gives its row or that decoder's error.
func RowOfJSON(raw []byte) (map[string]interface{}, error) {
	var l listed
	if err := utiljson.Unmarshal(raw, &l); err == nil {
		return Info(l.deployment()), nil
	}
	var d appsv1.Deployment
	if err := utiljson.Unmarshal(raw, &d); err != nil {
		return nil, err
	}
	return Info(&d), nil
}

// listed is what Info reads of a Deployment, in the types appsv1.Deployment gives those fields.
type listed struct {
	Metadata struct {
		Name              string            `json:"name"`
		Namespace         string            `json:"namespace"`
		Labels            map[string]string `json:"labels"`
		CreationTimestamp metav1.Time       `json:"creationTimestamp"`
	} `json:"metadata"`
	Spec struct {
		Replicas *int32 `json:"replicas"`
		Selector *struct {
			MatchLabels map[string]string `json:"matchLabels"`
		} `json:"selector"`
		Template struct {
			Spec struct {
				Containers []struct {
					Image string `json:"image"`
				} `json:"containers"`
			} `json:"spec"`
		} `json:"template"`
	} `json:"spec"`
	Status struct {
		Replicas            int32 `json:"replicas"`
		UpdatedReplicas     int32 `json:"updatedReplicas"`
		ReadyReplicas       int32 `json:"readyReplicas"`
		AvailableReplicas   int32 `json:"availableReplicas"`
		UnavailableReplicas int32 `json:"unavailableReplicas"`
		Conditions          []struct {
			Type   appsv1.DeploymentConditionType `json:"type"`
			Status corev1.ConditionStatus         `json:"status"`
			Reason string                         `json:"reason"`
		} `json:"conditions"`
	} `json:"status"`
}

// deployment is the part of the Deployment l read, as the whole decoder would have made it.
func (l *listed) deployment() *appsv1.Deployment {
	d := &appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{
		Name: l.Metadata.Name, Namespace: l.Metadata.Namespace, Labels: l.Metadata.Labels, CreationTimestamp: l.Metadata.CreationTimestamp,
	}}
	d.Spec.Replicas = l.Spec.Replicas
	if l.Spec.Selector != nil {
		d.Spec.Selector = &metav1.LabelSelector{MatchLabels: l.Spec.Selector.MatchLabels}
	}
	if l.Spec.Template.Spec.Containers != nil {
		d.Spec.Template.Spec.Containers = make([]corev1.Container, len(l.Spec.Template.Spec.Containers))
		for i, c := range l.Spec.Template.Spec.Containers {
			d.Spec.Template.Spec.Containers[i].Image = c.Image
		}
	}
	d.Status.Replicas, d.Status.UpdatedReplicas, d.Status.ReadyReplicas = l.Status.Replicas, l.Status.UpdatedReplicas, l.Status.ReadyReplicas
	d.Status.AvailableReplicas, d.Status.UnavailableReplicas = l.Status.AvailableReplicas, l.Status.UnavailableReplicas
	if l.Status.Conditions != nil {
		d.Status.Conditions = make([]appsv1.DeploymentCondition, len(l.Status.Conditions))
		for i, c := range l.Status.Conditions {
			d.Status.Conditions[i] = appsv1.DeploymentCondition{Type: c.Type, Status: c.Status, Reason: c.Reason}
		}
	}
	return d
}
