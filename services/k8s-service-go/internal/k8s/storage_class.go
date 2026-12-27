package k8s

import (
	"context"
	"fmt"
	"slices"
	"sync"

	corev1 "k8s.io/api/core/v1"
	storagev1 "k8s.io/api/storage/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	scrow "github.com/junginho0901/kubeast/services/k8s-service-go/internal/storageclass"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// --- StorageClasses ---

// GetStorageClasses lists all storage classes.
func (s *Service) GetStorageClasses(ctx context.Context) ([]map[string]interface{}, error) {
	scList, err := s.clientsetCtx(ctx).StorageV1().StorageClasses().List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, fmt.Errorf("list storage classes: %w", err)
	}
	return formatStorageClassList(scList.Items), nil
}

// callerPVCs is the claims of every namespace, or of each of a limited grant's namespaces; the refused ones are in ctx's notes.
func (s *Service) callerPVCs(ctx context.Context) (*corev1.PersistentVolumeClaimList, error) {
	scope := scopeFromCtx(ctx)
	if len(scope) == 0 {
		return s.clientsetCtx(ctx).CoreV1().PersistentVolumeClaims("").List(ctx, metav1.ListOptions{})
	}
	items, err := fanOutNamespaces(scope, func(ns string) ([]corev1.PersistentVolumeClaim, error) {
		l, err := s.clientsetCtx(ctx).CoreV1().PersistentVolumeClaims(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return nil, err
		}
		return l.Items, nil
	}, noteRefusedTo(ctx))
	if err != nil {
		return nil, err
	}
	return &corev1.PersistentVolumeClaimList{Items: items}, nil
}

// DescribeStorageClass returns detailed info about a storage class.
func (s *Service) DescribeStorageClass(ctx context.Context, name string) (map[string]interface{}, error) {
	// Fetch SC, PVs, PVCs, and events in parallel
	var sc *storagev1.StorageClass
	var pvList *corev1.PersistentVolumeList
	var pvcList *corev1.PersistentVolumeClaimList
	var events *corev1.EventList
	var scErr, pvErr, pvcErr, eventsErr, claimsWhy error
	var claimsLeft []string

	var wg sync.WaitGroup
	wg.Add(4)
	go func() {
		defer wg.Done()
		sc, scErr = s.clientsetCtx(ctx).StorageV1().StorageClasses().Get(ctx, name, metav1.GetOptions{})
	}()
	go func() {
		defer wg.Done()
		pvList, pvErr = s.clientsetCtx(ctx).CoreV1().PersistentVolumes().List(ctx, metav1.ListOptions{})
	}()
	go func() {
		defer wg.Done()
		claimsCtx, refused := noteRefusedNamespaces(ctx)
		pvcList, pvcErr = s.callerPVCs(claimsCtx)
		claimsLeft, claimsWhy = refused.refused()
	}()
	go func() {
		defer wg.Done()
		events, eventsErr = s.objectEvents(ctx, "", "StorageClass", name)
	}()
	wg.Wait()

	if scErr != nil {
		return nil, fmt.Errorf("get storage class %s: %w", name, scErr)
	}

	result := formatStorageClassDetail(sc)

	// Additional describe fields
	result["uid"] = string(sc.UID)
	result["resource_version"] = sc.ResourceVersion
	result["finalizers"] = sc.Finalizers
	result["labels"] = sc.Labels
	result["annotations"] = sc.Annotations
	result["parameters"] = sc.Parameters
	result["mount_options"] = sc.MountOptions

	if sc.AllowedTopologies != nil {
		topos := make([]map[string]interface{}, 0, len(sc.AllowedTopologies))
		for _, t := range sc.AllowedTopologies {
			exprs := make([]map[string]interface{}, 0, len(t.MatchLabelExpressions))
			for _, e := range t.MatchLabelExpressions {
				exprs = append(exprs, map[string]interface{}{
					"key":    e.Key,
					"values": e.Values,
				})
			}
			topos = append(topos, map[string]interface{}{
				"match_label_expressions": exprs,
			})
		}
		result["allowed_topologies"] = topos
	}

	// Usage stats and related resources. A read that failed is said, so that no count is not taken for an unused class.
	unread := pvErr
	if unread == nil {
		unread = pvcErr
	}
	if unread != nil {
		reason := response.Public(unread)
		if reason == "" {
			reason = "volumes and claims could not be listed"
		}
		result["usage_error"] = reason
	}
	// a limited grant's claims are those of its namespaces alone (callerPVCs): said, so that the count is not read as the cluster's
	if scope := scopeFromCtx(ctx); len(scope) > 0 && pvcErr == nil {
		counted := slices.DeleteFunc(slices.Clone(scope), func(ns string) bool { return slices.Contains(claimsLeft, ns) })
		result["claims_counted_in"] = counted
		if len(claimsLeft) > 0 {
			result["claims_not_read_in"] = claimsLeft
			result["usage_partial"] = notReadIn(claimsLeft, response.Public(claimsWhy))
		}
	}
	if pvErr == nil && pvList != nil {
		pvCount := 0
		pvBoundCount := 0
		relatedPVs := make([]map[string]interface{}, 0)
		for _, pv := range pvList.Items {
			if pv.Spec.StorageClassName == name {
				pvCount++
				if pv.Status.Phase == corev1.VolumeBound {
					pvBoundCount++
				}
				pvCapacity := ""
				if pv.Spec.Capacity != nil {
					if q, ok := pv.Spec.Capacity[corev1.ResourceStorage]; ok {
						pvCapacity = q.String()
					}
				}
				pvEntry := map[string]interface{}{
					"name":       pv.Name,
					"status":     string(pv.Status.Phase),
					"capacity":   pvCapacity,
					"created_at": toISO(&pv.CreationTimestamp),
				}
				if pv.Spec.ClaimRef != nil {
					pvEntry["claim_ref"] = map[string]interface{}{
						"namespace": pv.Spec.ClaimRef.Namespace,
						"name":      pv.Spec.ClaimRef.Name,
					}
				}
				relatedPVs = append(relatedPVs, pvEntry)
			}
		}
		result["related_pvs"] = relatedPVs
		// the volumes' counts stand on their own: claims that could not be read take only their own counts away
		usage := map[string]interface{}{"pv_count": pvCount, "pv_bound_count": pvBoundCount}
		result["usage"] = usage

		if pvcErr == nil && pvcList != nil {
			pvcCount := 0
			pvcBoundCount := 0
			relatedPVCs := make([]map[string]interface{}, 0)
			for _, pvc := range pvcList.Items {
				scName := ""
				if pvc.Spec.StorageClassName != nil {
					scName = *pvc.Spec.StorageClassName
				}
				if scName == name {
					pvcCount++
					if pvc.Status.Phase == corev1.ClaimBound {
						pvcBoundCount++
					}
					pvcCapacity := ""
					if pvc.Status.Capacity != nil {
						if q, ok := pvc.Status.Capacity[corev1.ResourceStorage]; ok {
							pvcCapacity = q.String()
						}
					}
					pvcRequested := ""
					if pvc.Spec.Resources.Requests != nil {
						if q, ok := pvc.Spec.Resources.Requests[corev1.ResourceStorage]; ok {
							pvcRequested = q.String()
						}
					}
					relatedPVCs = append(relatedPVCs, map[string]interface{}{
						"name":        pvc.Name,
						"namespace":   pvc.Namespace,
						"status":      string(pvc.Status.Phase),
						"requested":   pvcRequested,
						"capacity":    pvcCapacity,
						"volume_name": pvc.Spec.VolumeName,
						"created_at":  toISO(&pvc.CreationTimestamp),
					})
				}
			}
			result["related_pvcs"] = relatedPVCs
			usage["pvc_count"], usage["pvc_bound_count"] = pvcCount, pvcBoundCount
		}
	}

	// Events
	setEvents(result, events, eventsErr, about(sc.UID))

	return result, nil
}

// DeleteStorageClass deletes a storage class.
func (s *Service) DeleteStorageClass(ctx context.Context, name string) error {
	return s.clientsetCtx(ctx).StorageV1().StorageClasses().Delete(ctx, name, metav1.DeleteOptions{})
}

func formatStorageClassList(scs []storagev1.StorageClass) []map[string]interface{} {
	result := make([]map[string]interface{}, 0, len(scs))
	for _, sc := range scs {
		result = append(result, formatStorageClassDetail(&sc))
	}
	return result
}

// formatStorageClassDetail is the class's row (scrow.Info), the same for the list, describe and the live updates.
func formatStorageClassDetail(sc *storagev1.StorageClass) map[string]interface{} {
	return scrow.Info(sc)
}
