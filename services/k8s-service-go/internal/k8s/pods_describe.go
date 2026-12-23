package k8s

import (
	"context"
	"fmt"
	"sync"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
)

// DescribePod returns detailed info about a pod.
func (s *Service) DescribePod(ctx context.Context, namespace, name string) (map[string]interface{}, error) {
	// Fetch pod and events in parallel
	var pod *corev1.Pod
	var events *corev1.EventList
	var podErr, eventsErr error

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		pod, podErr = s.clientsetCtx(ctx).CoreV1().Pods(namespace).Get(ctx, name, metav1.GetOptions{})
	}()
	go func() {
		defer wg.Done()
		events, eventsErr = s.objectEvents(ctx, namespace, "Pod", name)
	}()
	wg.Wait()

	if podErr != nil {
		return nil, fmt.Errorf("get pod %s/%s: %w", namespace, name, podErr)
	}
	result := formatPodDetail(pod)

	// What each container opened of input and terminal: the Attach button needs it (a container that closes its input
	// when a terminal leaves is not offered). Describe-only: the list rows stay as they are.
	if rows, ok := result["containers"].([]map[string]interface{}); ok {
		for i := range rows {
			for _, c := range pod.Spec.Containers {
				if c.Name == rows[i]["name"] {
					rows[i]["stdin"], rows[i]["tty"], rows[i]["stdin_once"] = c.Stdin, c.TTY, c.StdinOnce
					// the user the pod names for it (the container's, else the pod's, when not root): a debug container runs
					// as that user, and as 65532 where the pod names none
					if c.SecurityContext != nil && c.SecurityContext.RunAsUser != nil && *c.SecurityContext.RunAsUser != 0 {
						rows[i]["run_as_user"] = *c.SecurityContext.RunAsUser
					} else if sc := pod.Spec.SecurityContext; sc != nil && sc.RunAsUser != nil && *sc.RunAsUser != 0 {
						rows[i]["run_as_user"] = *sc.RunAsUser
					}
					break
				}
			}
		}
	}

	// Containers added to the pod after it started (debug containers): Kubernetes cannot remove them, so the drawer lists
	// what is there and why. The list is empty, never absent, for a pod with none.
	ephemeral := make([]map[string]interface{}, 0, len(pod.Spec.EphemeralContainers))
	for _, c := range pod.Spec.EphemeralContainers {
		row := map[string]interface{}{"name": c.Name, "image": c.Image, "target": c.TargetContainerName}
		for _, cs := range pod.Status.EphemeralContainerStatuses {
			if cs.Name != c.Name {
				continue
			}
			switch {
			case cs.State.Running != nil:
				row["state"] = "running"
			case cs.State.Terminated != nil:
				row["state"] = "terminated"
			case cs.State.Waiting != nil:
				row["state"] = "waiting"
				if cs.State.Waiting.Reason != "" {
					row["state"] = "waiting: " + cs.State.Waiting.Reason
				}
			}
		}
		ephemeral = append(ephemeral, row)
	}
	result["ephemeral_containers"] = ephemeral

	// Additional describe-only fields (matching Python output)
	result["uid"] = string(pod.UID)
	result["resource_version"] = pod.ResourceVersion

	// QoS class
	result["qos_class"] = string(pod.Status.QOSClass)

	// Multiple pod IPs
	podIPs := make([]string, 0, len(pod.Status.PodIPs))
	for _, ip := range pod.Status.PodIPs {
		podIPs = append(podIPs, ip.IP)
	}
	result["pod_ips"] = podIPs

	// Host IP
	result["host_ip"] = pod.Status.HostIP
	hostIPs := make([]string, 0)
	for _, hip := range pod.Status.HostIPs {
		hostIPs = append(hostIPs, hip.IP)
	}
	result["host_ips"] = hostIPs

	// Nominated node and preemption
	result["nominated_node_name"] = pod.Status.NominatedNodeName
	if pod.Spec.PreemptionPolicy != nil {
		result["preemption_policy"] = string(*pod.Spec.PreemptionPolicy)
	}
	if pod.Spec.RuntimeClassName != nil {
		result["runtime_class_name"] = *pod.Spec.RuntimeClassName
	}

	// Priority
	if pod.Spec.Priority != nil {
		result["priority"] = *pod.Spec.Priority
	}
	result["priority_class_name"] = pod.Spec.PriorityClassName

	// Service account
	result["service_account"] = pod.Spec.ServiceAccountName
	result["restart_policy"] = string(pod.Spec.RestartPolicy)
	result["host_network"] = pod.Spec.HostNetwork
	result["host_pid"] = pod.Spec.HostPID
	result["host_ipc"] = pod.Spec.HostIPC

	// imagePullSecrets — registry 인증용 Secret. 사용자가 Pod 모달에서 어느 Secret
	// 으로 이미지 pull 하는지 즉시 보고 ResourceLink 로 Secret detail 점프하기 위함.
	pullSecrets := make([]string, 0, len(pod.Spec.ImagePullSecrets))
	for _, s := range pod.Spec.ImagePullSecrets {
		pullSecrets = append(pullSecrets, s.Name)
	}
	result["image_pull_secrets"] = pullSecrets

	// Start time and deletion timestamp
	if pod.Status.StartTime != nil {
		result["start_time"] = toISO(pod.Status.StartTime)
	}
	if pod.DeletionTimestamp != nil {
		result["deletion_timestamp"] = toISO(pod.DeletionTimestamp)
	}

	// Owner references
	owners := make([]map[string]interface{}, 0, len(pod.OwnerReferences))
	for _, or := range pod.OwnerReferences {
		owners = append(owners, map[string]interface{}{
			"api_version": or.APIVersion,
			"kind":        or.Kind,
			"name":        or.Name,
			"uid":         string(or.UID),
		})
	}
	result["owner_references"] = owners
	result["finalizers"] = pod.Finalizers
	result["annotations"] = pod.Annotations

	// Events
	setEvents(result, events, eventsErr, about(podEventsUID(pod)))

	// Conditions
	conditions := make([]map[string]interface{}, 0, len(pod.Status.Conditions))
	for _, c := range pod.Status.Conditions {
		conditions = append(conditions, withObservedGeneration(map[string]interface{}{
			"type":                 string(c.Type),
			"status":               string(c.Status),
			"reason":               c.Reason,
			"message":              c.Message,
			"last_transition_time": toISO(&c.LastTransitionTime),
		}, c.ObservedGeneration))
	}
	result["conditions"] = conditions

	// Volumes
	volumes := make([]map[string]interface{}, 0, len(pod.Spec.Volumes))
	for _, v := range pod.Spec.Volumes {
		vol := map[string]interface{}{
			"name": v.Name,
		}
		if v.ConfigMap != nil {
			vol["type"] = "ConfigMap"
			vol["config_map"] = v.ConfigMap.Name
		} else if v.Secret != nil {
			vol["type"] = "Secret"
			vol["secret"] = v.Secret.SecretName
		} else if v.PersistentVolumeClaim != nil {
			vol["type"] = "PersistentVolumeClaim"
			vol["pvc"] = v.PersistentVolumeClaim.ClaimName
		} else if v.EmptyDir != nil {
			vol["type"] = "EmptyDir"
		} else if v.HostPath != nil {
			vol["type"] = "HostPath"
			vol["path"] = v.HostPath.Path
		} else if v.Projected != nil {
			vol["type"] = "Projected"
		} else if v.DownwardAPI != nil {
			vol["type"] = "DownwardAPI"
		} else {
			vol["type"] = "Other"
		}
		volumes = append(volumes, vol)
	}
	result["volumes"] = volumes

	// Tolerations
	tolerations := make([]map[string]interface{}, 0, len(pod.Spec.Tolerations))
	for _, t := range pod.Spec.Tolerations {
		tolerations = append(tolerations, map[string]interface{}{
			"key":                t.Key,
			"operator":           string(t.Operator),
			"value":              t.Value,
			"effect":             string(t.Effect),
			"toleration_seconds": t.TolerationSeconds,
		})
	}
	result["tolerations"] = tolerations

	// Node selector
	nodeSelector := make(map[string]string)
	for k, v := range pod.Spec.NodeSelector {
		nodeSelector[k] = v
	}
	result["node_selector"] = nodeSelector

	return result, nil
}

// podEventsUID is the UID a pod's events name it by: its own, or for a mirror pod the UID of the static pod the kubelet
// runs, which the kubelet writes in the mirror annotation and its events (kubectl describe pod's searchEvents).
func podEventsUID(pod *corev1.Pod) types.UID {
	if mirror, ok := pod.Annotations[corev1.MirrorPodAnnotationKey]; ok {
		return types.UID(mirror)
	}
	return pod.UID
}
