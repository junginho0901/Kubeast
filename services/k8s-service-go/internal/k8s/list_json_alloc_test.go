package k8s

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/intstr"
)

// The objects below are shaped as an API server keeps them: field managers, kubectl's last-applied annotation where a
// client-side apply wrote one, the defaults the API server fills in, a running pod's status. "small" objects are those of
// a small manifest applied server-side (no last-applied copy, a container or two), "app" objects those of a service as
// teams deploy it (an environment of 20 values, probes, mounts, a ConfigMap of a few KiB).

var allocCreated = metav1.NewTime(time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC))

func allocUID(prefix string, i int) types.UID {
	return types.UID(fmt.Sprintf("%s-0000-4000-8000-%012d", prefix, i))
}

func fieldsOf(paths ...string) metav1.FieldsV1 {
	// a FieldsV1 set of these paths, as the API server writes one: nested "f:" keys with "." for the object itself
	var b strings.Builder
	b.WriteString(`{"f:metadata":{"f:labels":{".":{},"f:app":{}}},"f:spec":{`)
	for i, p := range paths {
		if i > 0 {
			b.WriteByte(',')
		}
		fmt.Fprintf(&b, `"f:%s":{".":{},"f:name":{},"f:value":{}}`, p)
	}
	b.WriteString(`}}`)
	return metav1.FieldsV1{Raw: []byte(b.String())}
}

func managers(kubectlPaths, controllerPaths []string, applied bool) []metav1.ManagedFieldsEntry {
	op, manager := metav1.ManagedFieldsOperationUpdate, "kubectl-client-side-apply"
	if applied {
		op, manager = metav1.ManagedFieldsOperationApply, "kubectl"
	}
	kubectl, controller := fieldsOf(kubectlPaths...), fieldsOf(controllerPaths...)
	return []metav1.ManagedFieldsEntry{
		{Manager: manager, Operation: op, APIVersion: "v1", Time: &allocCreated, FieldsType: "FieldsV1", FieldsV1: &kubectl},
		{Manager: "kube-controller-manager", Operation: metav1.ManagedFieldsOperationUpdate, APIVersion: "v1", Time: &allocCreated,
			FieldsType: "FieldsV1", FieldsV1: &controller, Subresource: "status"},
	}
}

func lastApplied(manifest interface{}) string {
	b, _ := json.Marshal(manifest)
	return string(b)
}

func appEnv(n int) ([]corev1.EnvVar, []string) {
	env := make([]corev1.EnvVar, 0, n)
	var paths []string
	for i := range n {
		e := corev1.EnvVar{Name: fmt.Sprintf("APP_SETTING_%02d", i), Value: fmt.Sprintf("https://service-%02d.internal.example.com:8443/api/v2?timeout=30s", i)}
		if i%10 == 9 {
			e.Value = ""
			e.ValueFrom = &corev1.EnvVarSource{SecretKeyRef: &corev1.SecretKeySelector{LocalObjectReference: corev1.LocalObjectReference{Name: "app-secrets"}, Key: e.Name}}
		}
		env = append(env, e)
		paths = append(paths, "env-"+e.Name)
	}
	return env, paths
}

func podSpecOf(app bool, i int) (corev1.PodSpec, []string) {
	grace := int64(30)
	pull, policy := corev1.PullIfNotPresent, corev1.TerminationMessageReadFile
	c := corev1.Container{Name: "app", Image: "fake-image", ImagePullPolicy: pull, TerminationMessagePath: "/dev/termination-log", TerminationMessagePolicy: policy}
	spec := corev1.PodSpec{
		Containers: []corev1.Container{c}, RestartPolicy: corev1.RestartPolicyAlways, TerminationGracePeriodSeconds: &grace,
		DNSPolicy: corev1.DNSClusterFirst, SchedulerName: "default-scheduler", SecurityContext: &corev1.PodSecurityContext{},
		NodeSelector: map[string]string{"pool": "web"},
		Tolerations:  []corev1.Toleration{{Key: "example.com/dedicated", Operator: corev1.TolerationOpExists, Effect: corev1.TaintEffectNoSchedule}},
	}
	if !app {
		return spec, nil
	}
	env, paths := appEnv(20)
	probe := &corev1.Probe{ProbeHandler: corev1.ProbeHandler{HTTPGet: &corev1.HTTPGetAction{Path: "/healthz", Port: intstr.FromInt32(8080), Scheme: corev1.URISchemeHTTP}},
		InitialDelaySeconds: 10, PeriodSeconds: 10, TimeoutSeconds: 1, SuccessThreshold: 1, FailureThreshold: 3}
	yes, uid := true, int64(1000)
	app0 := corev1.Container{
		Name: "app", Image: fmt.Sprintf("registry.example.com/team/app-%03d:2026.11.%d", i, i%28), ImagePullPolicy: pull,
		Ports: []corev1.ContainerPort{{Name: "http", ContainerPort: 8080, Protocol: corev1.ProtocolTCP}, {Name: "metrics", ContainerPort: 9090, Protocol: corev1.ProtocolTCP}},
		Env:   env,
		Resources: corev1.ResourceRequirements{
			Requests: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("250m"), corev1.ResourceMemory: resource.MustParse("512Mi")},
			Limits:   corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("1Gi")},
		},
		LivenessProbe: probe, ReadinessProbe: probe,
		VolumeMounts: []corev1.VolumeMount{{Name: "config", MountPath: "/etc/app"}, {Name: "secrets", MountPath: "/etc/secrets", ReadOnly: true}, {Name: "tmp", MountPath: "/tmp"}},
		SecurityContext: &corev1.SecurityContext{RunAsUser: &uid, RunAsNonRoot: &yes, ReadOnlyRootFilesystem: &yes,
			Capabilities: &corev1.Capabilities{Drop: []corev1.Capability{"ALL"}}},
		TerminationMessagePath: "/dev/termination-log", TerminationMessagePolicy: policy,
	}
	sidecar := corev1.Container{Name: "proxy", Image: "registry.example.com/platform/proxy:1.31.2", ImagePullPolicy: pull,
		Args:                   []string{"--listen=:15001", "--upstream=127.0.0.1:8080", "--log-level=info"},
		Resources:              corev1.ResourceRequirements{Requests: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("50m"), corev1.ResourceMemory: resource.MustParse("64Mi")}},
		TerminationMessagePath: "/dev/termination-log", TerminationMessagePolicy: policy}
	spec.Containers = []corev1.Container{app0, sidecar}
	spec.ServiceAccountName = "app"
	spec.DeprecatedServiceAccount = "app"
	spec.Volumes = []corev1.Volume{
		{Name: "config", VolumeSource: corev1.VolumeSource{ConfigMap: &corev1.ConfigMapVolumeSource{LocalObjectReference: corev1.LocalObjectReference{Name: "app-config"}}}},
		{Name: "secrets", VolumeSource: corev1.VolumeSource{Secret: &corev1.SecretVolumeSource{SecretName: "app-secrets"}}},
		{Name: "tmp", VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{}}},
	}
	spec.Affinity = &corev1.Affinity{PodAntiAffinity: &corev1.PodAntiAffinity{PreferredDuringSchedulingIgnoredDuringExecution: []corev1.WeightedPodAffinityTerm{{
		Weight: 100, PodAffinityTerm: corev1.PodAffinityTerm{TopologyKey: "kubernetes.io/hostname", LabelSelector: &metav1.LabelSelector{MatchLabels: map[string]string{"app": "app"}}},
	}}}}
	return spec, paths
}

func allocDeployments(n int, app bool) *appsv1.DeploymentList {
	l := &appsv1.DeploymentList{ListMeta: metav1.ListMeta{ResourceVersion: "100"}}
	for i := range n {
		name := fmt.Sprintf("dep-%03d", i)
		spec, paths := podSpecOf(app, i)
		replicas, history, progress := int32(2), int32(10), int32(600)
		labels := map[string]string{"app": name, "team": "search"}
		d := appsv1.Deployment{
			ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: fmt.Sprintf("team-ns-%02d", i%20), UID: allocUID("6a1f0c2e", i),
				ResourceVersion: fmt.Sprint(1000 + i), Generation: 1, CreationTimestamp: allocCreated, Labels: labels,
				Annotations: map[string]string{"deployment.kubernetes.io/revision": "1"}},
			Spec: appsv1.DeploymentSpec{Replicas: &replicas, Selector: &metav1.LabelSelector{MatchLabels: map[string]string{"app": name}},
				Template:             corev1.PodTemplateSpec{ObjectMeta: metav1.ObjectMeta{Labels: labels}, Spec: spec},
				Strategy:             appsv1.DeploymentStrategy{Type: appsv1.RollingUpdateDeploymentStrategyType, RollingUpdate: &appsv1.RollingUpdateDeployment{}},
				RevisionHistoryLimit: &history, ProgressDeadlineSeconds: &progress},
			Status: appsv1.DeploymentStatus{ObservedGeneration: 1, Replicas: 2, UpdatedReplicas: 2, ReadyReplicas: 2, AvailableReplicas: 2,
				Conditions: []appsv1.DeploymentCondition{
					{Type: appsv1.DeploymentAvailable, Status: corev1.ConditionTrue, Reason: "MinimumReplicasAvailable", Message: "Deployment has minimum availability.", LastUpdateTime: allocCreated, LastTransitionTime: allocCreated},
					{Type: appsv1.DeploymentProgressing, Status: corev1.ConditionTrue, Reason: "NewReplicaSetAvailable", Message: fmt.Sprintf(`ReplicaSet "%s-5d8f7c9b6d" has successfully progressed.`, name), LastUpdateTime: allocCreated, LastTransitionTime: allocCreated},
				}},
		}
		d.ManagedFields = managers(append(paths, "replicas", "selector", "template"), []string{"status", "conditions"}, !app)
		if app {
			d.Annotations["kubectl.kubernetes.io/last-applied-configuration"] = lastApplied(map[string]interface{}{
				"apiVersion": "apps/v1", "kind": "Deployment", "metadata": map[string]interface{}{"name": name, "namespace": d.Namespace, "labels": labels}, "spec": d.Spec,
			})
		}
		l.Items = append(l.Items, d)
	}
	return l
}

func allocConfigMaps(n int, app bool) *corev1.ConfigMapList {
	l := &corev1.ConfigMapList{ListMeta: metav1.ListMeta{ResourceVersion: "100"}}
	for i := range n {
		name := fmt.Sprintf("cm-%03d", i)
		data := map[string]string{"app.conf": "level=info\n", "mode": "test", "n": fmt.Sprint(i)}
		if app {
			var yaml, xml strings.Builder
			for j := range 80 {
				fmt.Fprintf(&yaml, "service.section%02d.endpoint: https://svc-%02d.internal.example.com:8443/v1\n", j, j)
			}
			for j := range 30 {
				fmt.Fprintf(&xml, `<logger name="com.example.module%02d" level="INFO" additivity="false"><appender-ref ref="JSON"/></logger>`+"\n", j)
			}
			data = map[string]string{"application.yaml": yaml.String(), "logback.xml": xml.String(), "FEATURE_FLAGS": "search=on,checkout=on,ranking=v3,banner=off", "env": "production"}
		}
		cm := corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: fmt.Sprintf("team-ns-%02d", i%20), UID: allocUID("7b2e1d3f", i),
			ResourceVersion: fmt.Sprint(2000 + i), CreationTimestamp: allocCreated, Labels: map[string]string{"team": "search"}}, Data: data}
		var keys []string
		for k := range data {
			keys = append(keys, "data-"+k)
		}
		cm.ManagedFields = managers(keys, nil, !app)[:1]
		if app {
			cm.Annotations = map[string]string{"kubectl.kubernetes.io/last-applied-configuration": lastApplied(map[string]interface{}{
				"apiVersion": "v1", "kind": "ConfigMap", "metadata": map[string]interface{}{"name": name, "namespace": cm.Namespace}, "data": data,
			})}
		}
		l.Items = append(l.Items, cm)
	}
	return l
}

func allocPVCs(n int, app bool) *corev1.PersistentVolumeClaimList {
	l := &corev1.PersistentVolumeClaimList{ListMeta: metav1.ListMeta{ResourceVersion: "100"}}
	for i := range n {
		name, class, mode := fmt.Sprintf("pvc-%03d", i), "standard", corev1.PersistentVolumeFilesystem
		c := corev1.PersistentVolumeClaim{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: fmt.Sprintf("team-ns-%02d", i%20), UID: allocUID("8c3f2e40", i),
			ResourceVersion: fmt.Sprint(3000 + i), CreationTimestamp: allocCreated, Labels: map[string]string{"team": "search"}, Finalizers: []string{"kubernetes.io/pvc-protection"}},
			Spec: corev1.PersistentVolumeClaimSpec{AccessModes: []corev1.PersistentVolumeAccessMode{corev1.ReadWriteOnce}, StorageClassName: &class, VolumeMode: &mode,
				Resources: corev1.VolumeResourceRequirements{Requests: corev1.ResourceList{corev1.ResourceStorage: resource.MustParse("1Gi")}}},
			Status: corev1.PersistentVolumeClaimStatus{Phase: corev1.ClaimPending}}
		c.ManagedFields = managers([]string{"accessModes", "resources", "storageClassName"}, nil, !app)[:1]
		if app {
			class = "gp3"
			c.Spec.StorageClassName = &class
			c.Spec.VolumeName = fmt.Sprintf("pvc-8c3f2e40-0000-4000-8000-00000000%04d", i)
			c.Spec.Resources.Requests[corev1.ResourceStorage] = resource.MustParse("20Gi")
			c.Annotations = map[string]string{"pv.kubernetes.io/bind-completed": "yes", "pv.kubernetes.io/bound-by-controller": "yes",
				"volume.beta.kubernetes.io/storage-provisioner": "ebs.csi.aws.com", "volume.kubernetes.io/storage-provisioner": "ebs.csi.aws.com",
				"volume.kubernetes.io/selected-node": fmt.Sprintf("ip-10-0-%d-%d.ap-northeast-2.compute.internal", i%4, i%250)}
			c.Status = corev1.PersistentVolumeClaimStatus{Phase: corev1.ClaimBound, AccessModes: []corev1.PersistentVolumeAccessMode{corev1.ReadWriteOnce},
				Capacity: corev1.ResourceList{corev1.ResourceStorage: resource.MustParse("20Gi")}}
			c.ManagedFields = managers([]string{"accessModes", "resources", "storageClassName", "volumeName", "volumeMode"}, []string{"phase", "capacity", "accessModes"}, false)
		}
		l.Items = append(l.Items, c)
	}
	return l
}

func allocPods(n int, app bool) *corev1.PodList {
	l := &corev1.PodList{ListMeta: metav1.ListMeta{ResourceVersion: "100"}}
	for i := range n {
		spec, paths := podSpecOf(app, i)
		name, ns := fmt.Sprintf("dep-%03d-5d8f7c9b6d-%05d", i/2, i), "team-ns-00"
		expire := int64(3607)
		spec.NodeName = fmt.Sprintf("node-%04d", i%1000)
		spec.Volumes = append(spec.Volumes, corev1.Volume{Name: "kube-api-access-x7k2p", VolumeSource: corev1.VolumeSource{Projected: &corev1.ProjectedVolumeSource{Sources: []corev1.VolumeProjection{
			{ServiceAccountToken: &corev1.ServiceAccountTokenProjection{ExpirationSeconds: &expire, Path: "token"}},
			{ConfigMap: &corev1.ConfigMapProjection{LocalObjectReference: corev1.LocalObjectReference{Name: "kube-root-ca.crt"}, Items: []corev1.KeyToPath{{Key: "ca.crt", Path: "ca.crt"}}}},
			{DownwardAPI: &corev1.DownwardAPIProjection{Items: []corev1.DownwardAPIVolumeFile{{Path: "namespace", FieldRef: &corev1.ObjectFieldSelector{APIVersion: "v1", FieldPath: "metadata.namespace"}}}}},
		}}}})
		for c := range spec.Containers {
			spec.Containers[c].VolumeMounts = append(spec.Containers[c].VolumeMounts, corev1.VolumeMount{Name: "kube-api-access-x7k2p", MountPath: "/var/run/secrets/kubernetes.io/serviceaccount", ReadOnly: true})
		}
		started := true
		var statuses []corev1.ContainerStatus
		for _, c := range spec.Containers {
			statuses = append(statuses, corev1.ContainerStatus{Name: c.Name, Ready: true, Started: &started, Image: c.Image, ImageID: "docker-pullable://" + c.Image + "@sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
				ContainerID: fmt.Sprintf("containerd://%064d", i), State: corev1.ContainerState{Running: &corev1.ContainerStateRunning{StartedAt: allocCreated}},
				VolumeMounts: []corev1.VolumeMountStatus{{Name: "kube-api-access-x7k2p", MountPath: "/var/run/secrets/kubernetes.io/serviceaccount", ReadOnly: true}}})
		}
		var conditions []corev1.PodCondition
		for _, t := range []corev1.PodConditionType{"PodReadyToStartContainers", corev1.PodInitialized, corev1.PodReady, corev1.ContainersReady, corev1.PodScheduled} {
			conditions = append(conditions, corev1.PodCondition{Type: t, Status: corev1.ConditionTrue, LastTransitionTime: allocCreated})
		}
		p := corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: name, GenerateName: name[:len(name)-5], Namespace: ns, UID: allocUID("9d4a3f51", i),
			ResourceVersion: fmt.Sprint(4000 + i), CreationTimestamp: allocCreated, Labels: map[string]string{"app": fmt.Sprintf("dep-%03d", i/2), "pod-template-hash": "5d8f7c9b6d"},
			OwnerReferences: []metav1.OwnerReference{{APIVersion: "apps/v1", Kind: "ReplicaSet", Name: name[:len(name)-6], UID: "aa", Controller: ptrBool(true), BlockOwnerDeletion: ptrBool(true)}}},
			Spec: spec,
			Status: corev1.PodStatus{Phase: corev1.PodRunning, Conditions: conditions, HostIP: "172.18.0.4", HostIPs: []corev1.HostIP{{IP: "172.18.0.4"}},
				PodIP: fmt.Sprintf("10.244.%d.%d", i/250, i%250), PodIPs: []corev1.PodIP{{IP: fmt.Sprintf("10.244.%d.%d", i/250, i%250)}}, StartTime: &allocCreated,
				QOSClass: corev1.PodQOSBurstable, ContainerStatuses: statuses}}
		p.ManagedFields = managers(append(paths, "containers", "volumes", "nodeSelector", "tolerations"), []string{"conditions", "containerStatuses", "podIP", "hostIP"}, false)
		l.Items = append(l.Items, p)
	}
	return l
}

// TestTheScreenListsAllocateAFractionOfTheWholeDecode reads one list GET of each screen kind both ways against a fake
// API server that answers the typed client protobuf and the list GET JSON, as an API server does: the rows are the
// same, and reading them one item at a time allocates (all of it, the HTTP answer's reading too) a fraction of what the
// typed client's whole decode of the protobuf did: measured, about 0.4–0.56 of it for the small objects and a tenth to a
// thirtieth for the Deployments and ConfigMaps a client-side apply annotates, the pods' rows themselves being most of
// what is left. The numbers are logged.
func TestTheScreenListsAllocateAFractionOfTheWholeDecode(t *testing.T) {
	if testing.Short() {
		t.Skip("reads lists of up to a few MB several times")
	}
	type list struct {
		name, resource string
		obj            runtime.Object
		maxShare       float64 // the most the list GET may allocate of the whole decode's bytes
	}
	lists := []list{
		// the most allowed is about 1.35 times the share measured (Go 1.27, 11-28): 0.42 · 0.11 · 0.55 · 0.03 · 0.47 · 0.35 · 0.56 · 0.52
		{"small deployments x100", "deployments", allocDeployments(100, false), 0.57},
		{"app deployments x200", "deployments", allocDeployments(200, true), 0.15},
		{"small configmaps x100", "configmaps", allocConfigMaps(100, false), 0.75},
		{"app configmaps x200", "configmaps", allocConfigMaps(200, true), 0.05},
		{"small pvcs x100", "persistentvolumeclaims", allocPVCs(100, false), 0.65},
		{"app pvcs x200", "persistentvolumeclaims", allocPVCs(200, true), 0.48},
		{"small pods x100", "pods", allocPods(100, false), 0.76},
		{"app pods x500", "pods", allocPods(500, true), 0.7},
	}
	for _, l := range lists {
		api := &screenListAPI{}
		api.set(t, l.resource, l.obj)
		s := api.service(t)
		var got, want []map[string]interface{}
		read := func() {
			var err error
			if got, err = screenRows(s, l.resource, "demo"); err != nil {
				t.Fatal(err)
			}
		}
		whole := func() {
			var err error
			if want, err = wholeRows(t, s, l.resource, "demo"); err != nil {
				t.Fatal(err)
			}
		}
		read() // the clients' first allocations are not the list's
		whole()
		readBytes, wholeBytes := allocated(read), allocated(whole)
		var answer []byte
		readAnswer := allocated(func() { read(); answer, _ = json.Marshal(got) })
		wholeAnswer := allocated(func() { whole(); answer, _ = json.Marshal(want) })
		if g, w := rowsJSON(t, got), rowsJSON(t, want); g != w {
			t.Fatalf("%s: the rows differ from the whole decode's", l.name)
		}
		api.mu.Lock()
		protoLen, jsonLen := len(api.proto[l.resource]), len(api.json[l.resource])
		api.mu.Unlock()
		share := float64(readBytes) / float64(wholeBytes)
		t.Logf("%-22s protobuf %8d B, JSON %8d B, answer %7d B | allocated: whole decode %9d, one item at a time %9d (%.2f) | with the answer's JSON %9d, %9d (%.2f)",
			l.name, protoLen, jsonLen, len(answer), wholeBytes, readBytes, share, wholeAnswer, readAnswer, float64(readAnswer)/float64(wholeAnswer))
		if share > l.maxShare {
			t.Errorf("%s: the list GET allocated %d bytes, %.2f of the whole decode's %d (at most %.2f)", l.name, readBytes, share, wholeBytes, l.maxShare)
		}
	}
}
