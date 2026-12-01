package podrow

import (
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	utiljson "k8s.io/apimachinery/pkg/util/json"
)

// RowOfJSON is Info's row of one pod of a list as the API server sends it in JSON, decoded only as far as Info reads it
// (listed, the fields FromObject reads): no annotation, field manager, environment value, probe, toleration or
// affinity. An item with a field of another type than an API server sends is decoded whole, as the typed client
// decodes it, and gives its row or that decoder's error.
func RowOfJSON(raw []byte) (map[string]interface{}, error) {
	var l listed
	if err := utiljson.Unmarshal(raw, &l); err == nil {
		return Info(l.pod()), nil
	}
	var p corev1.Pod
	if err := utiljson.Unmarshal(raw, &p); err != nil {
		return nil, err
	}
	return Info(&p), nil
}

// listed is what Info reads of a pod, in the types corev1.Pod gives those fields.
type listed struct {
	Metadata struct {
		Name              string                  `json:"name"`
		Namespace         string                  `json:"namespace"`
		CreationTimestamp metav1.Time             `json:"creationTimestamp"`
		DeletionTimestamp *metav1.Time            `json:"deletionTimestamp"`
		Labels            map[string]string       `json:"labels"`
		OwnerReferences   []metav1.OwnerReference `json:"ownerReferences"`
	} `json:"metadata"`
	Spec struct {
		NodeName           string                        `json:"nodeName"`
		ServiceAccountName string                        `json:"serviceAccountName"`
		PriorityClassName  string                        `json:"priorityClassName"`
		RuntimeClassName   *string                       `json:"runtimeClassName"`
		Containers         []listedContainer             `json:"containers"`
		InitContainers     []listedContainer             `json:"initContainers"`
		Volumes            []listedVolume                `json:"volumes"`
		ImagePullSecrets   []corev1.LocalObjectReference `json:"imagePullSecrets"`
		ResourceClaims     []corev1.PodResourceClaim     `json:"resourceClaims"`
	} `json:"spec"`
	Status struct {
		Phase      corev1.PodPhase `json:"phase"`
		Reason     string          `json:"reason"`
		Message    string          `json:"message"`
		PodIP      string          `json:"podIP"`
		Conditions []struct {
			Type   corev1.PodConditionType `json:"type"`
			Status corev1.ConditionStatus  `json:"status"`
			Reason string                  `json:"reason"`
		} `json:"conditions"`
		ContainerStatuses     []listedStatus `json:"containerStatuses"`
		InitContainerStatuses []listedStatus `json:"initContainerStatuses"`
	} `json:"status"`
}

type listedContainer struct {
	Name            string                         `json:"name"`
	Image           string                         `json:"image"`
	Command         []string                       `json:"command"`
	Args            []string                       `json:"args"`
	Ports           []corev1.ContainerPort         `json:"ports"`
	EnvFrom         []corev1.EnvFromSource         `json:"envFrom"`
	Env             []listedEnv                    `json:"env"`
	Resources       corev1.ResourceRequirements    `json:"resources"`
	RestartPolicy   *corev1.ContainerRestartPolicy `json:"restartPolicy"`
	VolumeMounts    []corev1.VolumeMount           `json:"volumeMounts"`
	SecurityContext *corev1.SecurityContext        `json:"securityContext"`
}

// listedEnv is an environment entry without its value: the names it refers to.
type listedEnv struct {
	Name      string `json:"name"`
	ValueFrom *struct {
		ConfigMapKeyRef *corev1.ConfigMapKeySelector `json:"configMapKeyRef"`
		SecretKeyRef    *corev1.SecretKeySelector    `json:"secretKeyRef"`
	} `json:"valueFrom"`
}

type listedVolume struct {
	Name      string                        `json:"name"`
	Secret    *corev1.SecretVolumeSource    `json:"secret"`
	ConfigMap *corev1.ConfigMapVolumeSource `json:"configMap"`
	Projected *corev1.ProjectedVolumeSource `json:"projected"`
}

type listedStatus struct {
	Name                 string                `json:"name"`
	State                corev1.ContainerState `json:"state"`
	LastTerminationState corev1.ContainerState `json:"lastState"`
	Ready                bool                  `json:"ready"`
	RestartCount         int32                 `json:"restartCount"`
	Started              *bool                 `json:"started"`
}

// pod is the part of the pod l read, as the whole decoder would have made it.
func (l *listed) pod() *corev1.Pod {
	m, s, st := &l.Metadata, &l.Spec, &l.Status
	p := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{
		Name: m.Name, Namespace: m.Namespace, CreationTimestamp: m.CreationTimestamp, DeletionTimestamp: m.DeletionTimestamp,
		Labels: m.Labels, OwnerReferences: m.OwnerReferences,
	}}
	p.Spec.NodeName, p.Spec.ServiceAccountName, p.Spec.PriorityClassName = s.NodeName, s.ServiceAccountName, s.PriorityClassName
	p.Spec.RuntimeClassName = s.RuntimeClassName
	p.Spec.Containers, p.Spec.InitContainers = containersOfListed(s.Containers), containersOfListed(s.InitContainers)
	if s.Volumes != nil {
		p.Spec.Volumes = make([]corev1.Volume, len(s.Volumes))
		for i, v := range s.Volumes {
			p.Spec.Volumes[i] = corev1.Volume{Name: v.Name, VolumeSource: corev1.VolumeSource{Secret: v.Secret, ConfigMap: v.ConfigMap, Projected: v.Projected}}
		}
	}
	p.Spec.ImagePullSecrets, p.Spec.ResourceClaims = s.ImagePullSecrets, s.ResourceClaims
	p.Status.Phase, p.Status.Reason, p.Status.Message, p.Status.PodIP = st.Phase, st.Reason, st.Message, st.PodIP
	if st.Conditions != nil {
		p.Status.Conditions = make([]corev1.PodCondition, len(st.Conditions))
		for i, c := range st.Conditions {
			p.Status.Conditions[i] = corev1.PodCondition{Type: c.Type, Status: c.Status, Reason: c.Reason}
		}
	}
	p.Status.ContainerStatuses, p.Status.InitContainerStatuses = statusesOfListed(st.ContainerStatuses), statusesOfListed(st.InitContainerStatuses)
	return p
}

func containersOfListed(list []listedContainer) []corev1.Container {
	if list == nil {
		return nil
	}
	out := make([]corev1.Container, len(list))
	for i := range list {
		c := &list[i]
		out[i] = corev1.Container{
			Name: c.Name, Image: c.Image, Command: c.Command, Args: c.Args, Ports: c.Ports, EnvFrom: c.EnvFrom, Resources: c.Resources,
			RestartPolicy: c.RestartPolicy, VolumeMounts: c.VolumeMounts, SecurityContext: c.SecurityContext,
		}
		if c.Env != nil {
			out[i].Env = make([]corev1.EnvVar, len(c.Env))
			for j, e := range c.Env {
				out[i].Env[j].Name = e.Name
				if e.ValueFrom != nil {
					out[i].Env[j].ValueFrom = &corev1.EnvVarSource{ConfigMapKeyRef: e.ValueFrom.ConfigMapKeyRef, SecretKeyRef: e.ValueFrom.SecretKeyRef}
				}
			}
		}
	}
	return out
}

func statusesOfListed(list []listedStatus) []corev1.ContainerStatus {
	if list == nil {
		return nil
	}
	out := make([]corev1.ContainerStatus, len(list))
	for i, s := range list {
		out[i] = corev1.ContainerStatus{
			Name: s.Name, State: s.State, LastTerminationState: s.LastTerminationState, Ready: s.Ready, RestartCount: s.RestartCount, Started: s.Started,
		}
	}
	return out
}
