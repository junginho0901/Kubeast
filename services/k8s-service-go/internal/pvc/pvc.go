// Package pvc is a PersistentVolumeClaim as Kubeast lists it, one row for the list, the drawer and the live list
// updates alike.
package pvc

import (
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	utiljson "k8s.io/apimachinery/pkg/util/json"
)

// Info is the claim's row. Capacity and access modes are the volume's, once the claim is bound to one, as kubectl's
// printPersistentVolumeClaim (v1.37) prints them; requested and requested_access_modes are what the claim asks for.
func Info(c *corev1.PersistentVolumeClaim) map[string]interface{} {
	capacity := ""
	accessModes := make([]string, 0, len(c.Status.AccessModes))
	if c.Spec.VolumeName != "" {
		if q, ok := c.Status.Capacity[corev1.ResourceStorage]; ok {
			capacity = q.String()
		}
		for _, am := range c.Status.AccessModes {
			accessModes = append(accessModes, string(am))
		}
	}
	requested := ""
	if q, ok := c.Spec.Resources.Requests[corev1.ResourceStorage]; ok {
		requested = q.String()
	}
	requestedModes := make([]string, 0, len(c.Spec.AccessModes))
	for _, am := range c.Spec.AccessModes {
		requestedModes = append(requestedModes, string(am))
	}
	storageClass := ""
	if c.Spec.StorageClassName != nil {
		storageClass = *c.Spec.StorageClassName
	}
	created := ""
	if !c.CreationTimestamp.IsZero() {
		created = c.CreationTimestamp.UTC().Format(time.RFC3339)
	}
	return map[string]interface{}{
		"name":                   c.Name,
		"namespace":              c.Namespace,
		"status":                 string(c.Status.Phase),
		"volume_name":            c.Spec.VolumeName,
		"capacity":               capacity,
		"requested":              requested,
		"access_modes":           accessModes,
		"requested_access_modes": requestedModes,
		"storage_class":          storageClass,
		"created_at":             created,
	}
}

// RowOfJSON is Info's row of one claim of a list as the API server sends it in JSON, decoded only as far as Info reads
// it (listed): no label, annotation, field manager, condition or selector. An item with a field of another type than an
// API server sends is decoded whole, as the typed client decodes it, and gives its row or that decoder's error.
func RowOfJSON(raw []byte) (map[string]interface{}, error) {
	var l listed
	if err := utiljson.Unmarshal(raw, &l); err == nil {
		return Info(l.claim()), nil
	}
	var c corev1.PersistentVolumeClaim
	if err := utiljson.Unmarshal(raw, &c); err != nil {
		return nil, err
	}
	return Info(&c), nil
}

// listed is what Info reads of a claim, in the types corev1.PersistentVolumeClaim gives those fields.
type listed struct {
	Metadata struct {
		Name              string      `json:"name"`
		Namespace         string      `json:"namespace"`
		CreationTimestamp metav1.Time `json:"creationTimestamp"`
	} `json:"metadata"`
	Spec struct {
		AccessModes []corev1.PersistentVolumeAccessMode `json:"accessModes"`
		Resources   struct {
			Requests corev1.ResourceList `json:"requests"`
		} `json:"resources"`
		VolumeName       string  `json:"volumeName"`
		StorageClassName *string `json:"storageClassName"`
	} `json:"spec"`
	Status struct {
		Phase       corev1.PersistentVolumeClaimPhase   `json:"phase"`
		AccessModes []corev1.PersistentVolumeAccessMode `json:"accessModes"`
		Capacity    corev1.ResourceList                 `json:"capacity"`
	} `json:"status"`
}

// claim is the part of the claim l read, as the whole decoder would have made it.
func (l *listed) claim() *corev1.PersistentVolumeClaim {
	c := &corev1.PersistentVolumeClaim{ObjectMeta: metav1.ObjectMeta{
		Name: l.Metadata.Name, Namespace: l.Metadata.Namespace, CreationTimestamp: l.Metadata.CreationTimestamp,
	}}
	c.Spec.AccessModes, c.Spec.Resources.Requests = l.Spec.AccessModes, l.Spec.Resources.Requests
	c.Spec.VolumeName, c.Spec.StorageClassName = l.Spec.VolumeName, l.Spec.StorageClassName
	c.Status.Phase, c.Status.AccessModes, c.Status.Capacity = l.Status.Phase, l.Status.AccessModes, l.Status.Capacity
	return c
}
