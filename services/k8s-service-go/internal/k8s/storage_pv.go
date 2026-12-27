package k8s

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"sync"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	pvrow "github.com/junginho0901/kubeast/services/k8s-service-go/internal/pv"
	pvcrow "github.com/junginho0901/kubeast/services/k8s-service-go/internal/pvc"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// --- PersistentVolumes ---

// GetPVs lists all PVs.
func (s *Service) GetPVs(ctx context.Context) ([]map[string]interface{}, error) {
	pvList, err := s.clientsetCtx(ctx).CoreV1().PersistentVolumes().List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, fmt.Errorf("list pvs: %w", err)
	}
	return formatPVList(pvList.Items), nil
}

// GetPV returns a single PV.
func (s *Service) GetPV(ctx context.Context, name string) (map[string]interface{}, error) {
	pv, err := s.clientsetCtx(ctx).CoreV1().PersistentVolumes().Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, fmt.Errorf("get pv %s: %w", name, err)
	}
	return pvrow.Info(pv), nil
}

// DescribePV returns detailed info about a PV.
func (s *Service) DescribePV(ctx context.Context, name string) (map[string]interface{}, error) {
	pv, err := s.clientsetCtx(ctx).CoreV1().PersistentVolumes().Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, fmt.Errorf("get pv %s: %w", name, err)
	}

	// The bound claim and then its pods, beside the events
	var boundPVC *corev1.PersistentVolumeClaim
	var pods []corev1.Pod
	var events *corev1.EventList
	var pvcErr, podsErr, eventsErr error

	var wg sync.WaitGroup
	var users pvcUsers
	wg.Add(2)
	go func() {
		defer wg.Done()
		// A claim in a namespace outside a limited grant stays unread; the volume's own claimRef still names it.
		if pv.Spec.ClaimRef == nil || pv.Spec.ClaimRef.Name == "" || !inCallerScope(ctx, pv.Spec.ClaimRef.Namespace) {
			return
		}
		// the claim first: its users are the PVC drawer's (kubectl's getPodsForPVC), its owner pod among them
		boundPVC, pvcErr = s.clientsetCtx(ctx).CoreV1().PersistentVolumeClaims(pv.Spec.ClaimRef.Namespace).Get(ctx, pv.Spec.ClaimRef.Name, metav1.GetOptions{})
		var claim *corev1.PersistentVolumeClaim
		if pvcErr == nil {
			claim = boundPVC
		}
		users = newPVCUsers(pv.Spec.ClaimRef.Name, claim)
		// a page at a time (the whole namespace in one list took k8s-service past 512 Mi)
		podsErr = eachPod(ctx, s.clientsetCtx(ctx).CoreV1(), pv.Spec.ClaimRef.Namespace, metav1.ListOptions{}, func(p *corev1.Pod) {
			if users.keeps(p) {
				pods = append(pods, *p.DeepCopy())
			}
		})
	}()
	go func() {
		defer wg.Done()
		events, eventsErr = s.objectEvents(ctx, "", "PersistentVolume", name)
	}()
	wg.Wait()

	result := pvrow.Info(pv)

	// Additional describe fields
	result["uid"] = string(pv.UID)
	result["resource_version"] = pv.ResourceVersion
	result["finalizers"] = pv.Finalizers
	result["labels"] = pv.Labels
	result["annotations"] = pv.Annotations

	// the CSI volume's attributes, which the list's row leaves out: the drawer shows the same opened from the list
	if pv.Spec.CSI != nil && len(pv.Spec.CSI.VolumeAttributes) > 0 {
		result["volume_attributes"] = pv.Spec.CSI.VolumeAttributes
	}

	// Node affinity
	if pv.Spec.NodeAffinity != nil {
		naBytes, err := json.Marshal(pv.Spec.NodeAffinity)
		if err == nil {
			result["node_affinity"] = string(naBytes)
		}
	}

	// Last phase transition time
	if pv.Status.LastPhaseTransitionTime != nil {
		result["last_phase_transition_time"] = toISO(pv.Status.LastPhaseTransitionTime)
	}

	// Bound PVC summary
	if pvcErr == nil && boundPVC != nil {
		// the claim's row's access modes: the volume's, as the claims list shows them
		pvcAccessModes, _ := pvcrow.Info(boundPVC)["access_modes"].([]string)
		pvcCapacity := ""
		if boundPVC.Status.Capacity != nil {
			if q, ok := boundPVC.Status.Capacity[corev1.ResourceStorage]; ok {
				pvcCapacity = q.String()
			}
		}
		pvcRequested := ""
		if boundPVC.Spec.Resources.Requests != nil {
			if q, ok := boundPVC.Spec.Resources.Requests[corev1.ResourceStorage]; ok {
				pvcRequested = q.String()
			}
		}
		pvcVolumeMode := ""
		if boundPVC.Spec.VolumeMode != nil {
			pvcVolumeMode = string(*boundPVC.Spec.VolumeMode)
		}
		pvcStorageClass := ""
		if boundPVC.Spec.StorageClassName != nil {
			pvcStorageClass = *boundPVC.Spec.StorageClassName
		}
		result["bound_claim"] = map[string]interface{}{
			"namespace":     boundPVC.Namespace,
			"name":          boundPVC.Name,
			"status":        string(boundPVC.Status.Phase),
			"requested":     pvcRequested,
			"capacity":      pvcCapacity,
			"storage_class": pvcStorageClass,
			"volume_mode":   pvcVolumeMode,
			"access_modes":  pvcAccessModes,
		}
	}

	// Used by pods (pods using the PVC bound to this PV)
	if ref := pv.Spec.ClaimRef; ref != nil && ref.Name != "" {
		switch {
		case !inCallerScope(ctx, ref.Namespace):
			const reason = "the claim is in a namespace outside yours"
			result["bound_claim_error"], result["used_by_pods_error"] = reason, reason
		default:
			// a claim that is not there is not an error: the claimRef still names it
			if pvcErr != nil && !apierrors.IsNotFound(pvcErr) {
				result["bound_claim_error"] = cmp.Or(response.Public(pvcErr), "the claim could not be read")
			}
			if podsErr == nil {
				result["used_by_pods"] = findPodsUsingPVC(pods, users)
			} else {
				result["used_by_pods_error"] = cmp.Or(response.Public(podsErr), "the pods of the claim could not be listed")
			}
		}
	}

	// Conditions
	conditions := make([]map[string]interface{}, 0)
	// PV doesn't have status.conditions in the same way, but we include them if present
	// (future-proofing for when the API adds them)
	result["conditions"] = conditions

	// Events
	setEvents(result, events, eventsErr, about(pv.UID))

	return result, nil
}

// DeletePV deletes a PV.
func (s *Service) DeletePV(ctx context.Context, name string) error {
	return s.clientsetCtx(ctx).CoreV1().PersistentVolumes().Delete(ctx, name, metav1.DeleteOptions{})
}

func formatPVList(pvs []corev1.PersistentVolume) []map[string]interface{} {
	result := make([]map[string]interface{}, 0, len(pvs))
	for i := range pvs {
		result = append(result, pvrow.Info(&pvs[i]))
	}
	return result
}
