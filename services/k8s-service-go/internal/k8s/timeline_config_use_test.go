package k8s

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// cfgPod is a running pod of a Deployment's ReplicaSet (named as the controller names them), its one container started at.
func cfgPod(name, deployment string, started time.Time, spec corev1.PodSpec) corev1.Pod {
	hash := "5d9c7f"
	p := corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "shop", GenerateName: deployment + "-" + hash + "-",
			Labels: map[string]string{"pod-template-hash": hash}, OwnerReferences: chgOwner("ReplicaSet", deployment+"-"+hash)},
		Spec:   spec,
		Status: corev1.PodStatus{Phase: corev1.PodRunning, StartTime: &metav1.Time{Time: started}},
	}
	for _, c := range spec.Containers {
		p.Status.ContainerStatuses = append(p.Status.ContainerStatuses, corev1.ContainerStatus{Name: c.Name, Ready: true,
			State: corev1.ContainerState{Running: &corev1.ContainerStateRunning{StartedAt: metav1.NewTime(started)}}})
	}
	return p
}

func cfgVolume(name string, src corev1.VolumeSource) corev1.Volume {
	return corev1.Volume{Name: name, VolumeSource: src}
}

func cfgConfigMapVolume(name, configMap string) corev1.Volume {
	return cfgVolume(name, corev1.VolumeSource{ConfigMap: &corev1.ConfigMapVolumeSource{LocalObjectReference: corev1.LocalObjectReference{Name: configMap}}})
}

// cfgTokenVolume is the volume the ServiceAccount admission plugin gives every pod: a token, the cluster's CA bundle and
// the namespace.
func cfgTokenVolume() corev1.Volume {
	return cfgVolume("kube-api-access-x1", corev1.VolumeSource{Projected: &corev1.ProjectedVolumeSource{Sources: []corev1.VolumeProjection{
		{ServiceAccountToken: &corev1.ServiceAccountTokenProjection{Path: "token"}},
		{ConfigMap: &corev1.ConfigMapProjection{LocalObjectReference: corev1.LocalObjectReference{Name: rootCAConfigMap}}},
		{DownwardAPI: &corev1.DownwardAPIProjection{}},
	}}})
}

func cfgRead(t *testing.T, api *changesAPI, namespace string, since, until time.Time) *TimelineChangesResult {
	t.Helper()
	res, err := api.service(t).GetTimelineChangesWith(context.Background(), namespace, since, until, TimelineChangesMax, ChangesOptions{Quiet: true})
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func cfgWrite(t *testing.T, res *TimelineChangesResult, kind, name string) ConfigWrite {
	t.Helper()
	for _, w := range res.ConfigInUse {
		if w.Kind == kind && w.Name == name {
			return w
		}
	}
	t.Fatalf("%s %s is not in config_in_use: %s", kind, name, chgJSON(t, res.ConfigInUse))
	return ConfigWrite{}
}

// A ConfigMap applied long ago and patched in place minutes ago: its last write names the patch's manager, the key that
// manager sets and the applier before it, and the Deployment whose pod mounts it as a volume, which reads the new data
// with no restart. A pod that uses another ConfigMap, and one that uses none, are no users of it. No value is answered.
func TestConfigUse_AConfigMapPatchedInPlaceNamesItsKeyWritersAndThePodsThatMountIt(t *testing.T) {
	now, since, until := chgWindow()
	old := now.Add(-5 * time.Hour)
	api := &changesAPI{
		cms: []corev1.ConfigMap{
			{ObjectMeta: metav1.ObjectMeta{Name: "storefront-config", Namespace: "shop", CreationTimestamp: metav1.NewTime(old),
				Annotations: map[string]string{"kubectl.kubernetes.io/last-applied-configuration": `{"data":{"cart_path":"/api/v1/cart"}}`},
				ManagedFields: []metav1.ManagedFieldsEntry{
					moreWrite("kubectl-client-side-apply", "", old, `{"f:data":{".":{},"f:cart_path":{},"f:catalog_path":{}},"f:metadata":{"f:annotations":{}}}`),
					moreWrite("kubectl-patch", "", now.Add(-5*time.Minute), `{"f:data":{"f:cart_path":{}}}`),
				}},
				Data: map[string]string{"cart_path": "/api/v2/cart", "catalog_path": "/api/v1/catalog"}},
			{ObjectMeta: metav1.ObjectMeta{Name: "cart-config", Namespace: "shop", CreationTimestamp: metav1.NewTime(old),
				ManagedFields: []metav1.ManagedFieldsEntry{moreWrite("helm", "", old, `{"f:data":{"f:port":{}}}`)}}},
		},
		pods: []corev1.Pod{
			cfgPod("storefront-5d9c7f-a", "storefront", now.Add(-2*time.Hour), corev1.PodSpec{
				Volumes: []corev1.Volume{cfgConfigMapVolume("config", "storefront-config"), cfgTokenVolume()},
				Containers: []corev1.Container{{Name: "web", VolumeMounts: []corev1.VolumeMount{
					{Name: "config", MountPath: "/etc/storefront"}, {Name: "kube-api-access-x1", MountPath: "/var/run/secrets/kubernetes.io/serviceaccount"}}}}}),
			cfgPod("cart-5d9c7f-a", "cart", now.Add(-2*time.Hour), corev1.PodSpec{
				Containers: []corev1.Container{{Name: "cart", EnvFrom: []corev1.EnvFromSource{{ConfigMapRef: &corev1.ConfigMapEnvSource{LocalObjectReference: corev1.LocalObjectReference{Name: "cart-config"}}}}}}}),
			cfgPod("notifier-5d9c7f-a", "notifier", now.Add(-2*time.Hour), corev1.PodSpec{Containers: []corev1.Container{{Name: "notifier"}}}),
		},
	}
	res := cfgRead(t, api, "shop", since, until)
	if len(res.ConfigInUse) != 1 {
		t.Fatalf("config_in_use %s, want storefront-config alone (cart-config was last written before the window)", chgJSON(t, res.ConfigInUse))
	}
	got := res.ConfigInUse[0]
	want := ConfigWrite{
		When: now.Add(-5 * time.Minute).Format(time.RFC3339), Kind: "ConfigMap", Name: "storefront-config", Namespace: "shop", What: "written", By: "kubectl-patch",
		Keys:    []string{"cart_path"},
		Earlier: []ConfigWriter{{When: old.Format(time.RFC3339), By: "kubectl-client-side-apply"}},
		UsedBy:  []ConfigUser{{Workload: "Deployment/storefront", Pods: 1, As: []string{"volume"}, NewData: 1, OldData: 0}},
	}
	got.at, got.users = time.Time{}, nil
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("config_in_use[0]\n%s\nwant\n%s", chgJSON(t, got), chgJSON(t, want))
	}
	answer := chgJSON(t, res)
	for _, value := range []string{"/api/v2/cart", "/api/v1/cart", "/api/v1/catalog"} {
		if strings.Contains(answer, value) {
			t.Fatalf("the answer holds the value %q: %s", value, answer)
		}
	}
	if res.ConfigUsersNotRead != "" {
		t.Fatalf("config_users_not_read %q, the pods were read", res.ConfigUsersNotRead)
	}
}

// A Secret read through env keeps the data from before its write in a container started before it and has the new data in
// one started after; a subPath mount is read when its container starts too. A finished pod and one being deleted use
// nothing. Of a Secret only its key names are answered.
func TestConfigUse_EnvAndSubPathKeepTheOldDataUntilTheirContainerStartsAgain(t *testing.T) {
	now, since, until := chgWindow()
	old := now.Add(-48 * time.Hour)
	written := now.Add(-10 * time.Minute)
	envSpec := corev1.PodSpec{Containers: []corev1.Container{{Name: "api", Env: []corev1.EnvVar{{Name: "DB_PASSWORD", ValueFrom: &corev1.EnvVarSource{
		SecretKeyRef: &corev1.SecretKeySelector{LocalObjectReference: corev1.LocalObjectReference{Name: "db-credentials"}, Key: "password"}}}}}}}
	subPathSpec := corev1.PodSpec{
		Volumes:    []corev1.Volume{cfgVolume("creds", corev1.VolumeSource{Secret: &corev1.SecretVolumeSource{SecretName: "db-credentials"}})},
		Containers: []corev1.Container{{Name: "worker", VolumeMounts: []corev1.VolumeMount{{Name: "creds", MountPath: "/etc/db/password", SubPath: "password"}}}},
	}
	done := cfgPod("api-5d9c7f-done", "api", now.Add(-3*time.Hour), envSpec)
	done.Status.Phase = corev1.PodSucceeded
	leaving := cfgPod("api-5d9c7f-leaving", "api", now.Add(-3*time.Hour), envSpec)
	leaving.DeletionTimestamp = &metav1.Time{Time: now.Add(-time.Minute)}
	api := &changesAPI{
		secrets: []corev1.Secret{{ObjectMeta: metav1.ObjectMeta{Name: "db-credentials", Namespace: "shop", CreationTimestamp: metav1.NewTime(old),
			ManagedFields: []metav1.ManagedFieldsEntry{moreWrite("kubectl-edit", "", written, `{"f:data":{"f:password":{},"f:user":{}},"f:type":{}}`)}},
			Data: map[string][]byte{"password": []byte("hunter2-value"), "user": []byte("app-user-value")}}},
		pods: []corev1.Pod{
			cfgPod("api-5d9c7f-before", "api", now.Add(-time.Hour), envSpec),
			cfgPod("api-5d9c7f-after", "api", now.Add(-2*time.Minute), envSpec),
			cfgPod("worker-5d9c7f-a", "worker", now.Add(-time.Hour), subPathSpec),
			done, leaving,
		},
	}
	res := cfgRead(t, api, "shop", since, until)
	got := cfgWrite(t, res, "Secret", "db-credentials")
	if !reflect.DeepEqual(got.Keys, []string{"password", "user"}) || got.By != "kubectl-edit" {
		t.Fatalf("keys %v by %q, want password and user by kubectl-edit", got.Keys, got.By)
	}
	want := []ConfigUser{
		{Workload: "Deployment/api", Pods: 2, As: []string{"env"}, NewData: 1, OldData: 1},
		{Workload: "Deployment/worker", Pods: 1, As: []string{"subPath"}, NewData: 0, OldData: 1},
	}
	if !reflect.DeepEqual(got.UsedBy, want) {
		t.Fatalf("used_by %s, want %s", chgJSON(t, got.UsedBy), chgJSON(t, want))
	}
	answer := chgJSON(t, res)
	for _, value := range []string{"hunter2-value", "app-user-value"} {
		if strings.Contains(answer, value) {
			t.Fatalf("the answer holds a Secret's value: %s", answer)
		}
	}
}

// A ConfigMap projected into a volume is used by the pods that mount it; the CA bundle in every pod's service account token
// volume is not, so a namespace made in the window does not show it used by every pod. A sidecar is a user like the
// containers, an init container that ran to its end is not.
func TestConfigUse_ProjectedSourcesAndSidecarsCountAndTheTokenVolumesCABundleDoesNot(t *testing.T) {
	now, since, until := chgWindow()
	made := now.Add(-20 * time.Minute)
	always := corev1.ContainerRestartPolicyAlways
	spec := corev1.PodSpec{
		Volumes: []corev1.Volume{cfgTokenVolume(), cfgVolume("bundle", corev1.VolumeSource{Projected: &corev1.ProjectedVolumeSource{Sources: []corev1.VolumeProjection{
			{ConfigMap: &corev1.ConfigMapProjection{LocalObjectReference: corev1.LocalObjectReference{Name: "routes"}}}}}})},
		InitContainers: []corev1.Container{
			{Name: "proxy", RestartPolicy: &always, VolumeMounts: []corev1.VolumeMount{{Name: "bundle", MountPath: "/etc/proxy"}}},
			{Name: "migrate", EnvFrom: []corev1.EnvFromSource{{ConfigMapRef: &corev1.ConfigMapEnvSource{LocalObjectReference: corev1.LocalObjectReference{Name: "migrations"}}}}},
		},
		Containers: []corev1.Container{{Name: "app", VolumeMounts: []corev1.VolumeMount{{Name: "kube-api-access-x1", MountPath: "/var/run/secrets/kubernetes.io/serviceaccount"}}}},
	}
	api := &changesAPI{
		cms: []corev1.ConfigMap{
			{ObjectMeta: metav1.ObjectMeta{Name: rootCAConfigMap, Namespace: "shop", CreationTimestamp: metav1.NewTime(made),
				ManagedFields: []metav1.ManagedFieldsEntry{moreWrite("kube-controller-manager", "", made, `{"f:data":{"f:ca.crt":{}}}`)}}},
			{ObjectMeta: metav1.ObjectMeta{Name: "routes", Namespace: "shop", CreationTimestamp: metav1.NewTime(made),
				ManagedFields: []metav1.ManagedFieldsEntry{moreWrite("helm", "", made, `{"f:data":{"f:routes.yaml":{}}}`)}}},
			{ObjectMeta: metav1.ObjectMeta{Name: "migrations", Namespace: "shop", CreationTimestamp: metav1.NewTime(made),
				ManagedFields: []metav1.ManagedFieldsEntry{moreWrite("helm", "", made, `{"f:data":{"f:steps":{}}}`)}}},
		},
		pods: []corev1.Pod{cfgPod("web-5d9c7f-a", "web", now.Add(-15*time.Minute), spec)},
	}
	res := cfgRead(t, api, "shop", since, until)
	if users := cfgWrite(t, res, "ConfigMap", rootCAConfigMap).UsedBy; len(users) != 0 {
		t.Fatalf("the CA bundle is used by %s, want no user", chgJSON(t, users))
	}
	if users := cfgWrite(t, res, "ConfigMap", "migrations").UsedBy; len(users) != 0 {
		t.Fatalf("a finished init container's ConfigMap is used by %s, want no user", chgJSON(t, users))
	}
	want := []ConfigUser{{Workload: "Deployment/web", Pods: 1, As: []string{"volume"}, NewData: 1}}
	if users := cfgWrite(t, res, "ConfigMap", "routes").UsedBy; !reflect.DeepEqual(users, want) {
		t.Fatalf("routes used by %s, want %s", chgJSON(t, users), chgJSON(t, want))
	}
	if w := cfgWrite(t, res, "ConfigMap", "routes"); w.What != "created" || w.By != "helm" {
		t.Fatalf("routes %s, want created by helm", chgJSON(t, w))
	}
}

// A leader election lock and a Helm release's Secret are not configuration: the view lists them as before and they are
// not in config_in_use.
func TestConfigUse_ALeaderElectionLockAndAHelmReleaseAreNoConfigWrites(t *testing.T) {
	now, since, until := chgWindow()
	old := now.Add(-48 * time.Hour)
	api := &changesAPI{
		cms: []corev1.ConfigMap{
			{ObjectMeta: metav1.ObjectMeta{Name: "operator-lock", Namespace: "shop", CreationTimestamp: metav1.NewTime(old),
				Annotations:   map[string]string{leaderElectionAnnotation: `{"holderIdentity":"operator-0"}`},
				ManagedFields: []metav1.ManagedFieldsEntry{chgWritten("operator", now.Add(-5*time.Second))}}},
			{ObjectMeta: metav1.ObjectMeta{Name: "app-config", Namespace: "shop", CreationTimestamp: metav1.NewTime(old),
				ManagedFields: []metav1.ManagedFieldsEntry{chgWritten("kubectl-edit", now.Add(-time.Hour))}}},
		},
		secrets: []corev1.Secret{{ObjectMeta: metav1.ObjectMeta{Name: "sh.helm.release.v1.shop.v3", Namespace: "shop", CreationTimestamp: metav1.NewTime(now.Add(-2 * time.Hour)),
			Labels: map[string]string{"owner": "helm", "name": "shop", "version": "3", "status": "deployed"}}}},
	}
	res := cfgRead(t, api, "shop", since, until)
	if len(res.ConfigInUse) != 1 || res.ConfigInUse[0].Name != "app-config" {
		t.Fatalf("config_in_use %s, want app-config alone", chgJSON(t, res.ConfigInUse))
	}
	if len(res.ConfigInUse[0].UsedBy) != 0 || res.ConfigInUse[0].UsedBy == nil {
		t.Fatalf("used_by %v, want an empty list: the pods were read and none uses it", res.ConfigInUse[0].UsedBy)
	}
	if len(chgOfKind(res, "ConfigMap")) != 2 || len(chgOfKind(res, "HelmRelease")) != 1 {
		t.Fatalf("changes %s, want both ConfigMaps and the release listed as before", chgJSON(t, res.Changes))
	}
}

// When the pods were not read — refused, or every namespace's without the right to list pods across the cluster — who
// uses a write is not known: used_by is null and config_users_not_read says why.
func TestConfigUse_WhoUsesAWriteIsNotKnownWhenThePodsWereNotRead(t *testing.T) {
	now, since, until := chgWindow()
	old := now.Add(-48 * time.Hour)
	fixture := func() *changesAPI {
		return &changesAPI{
			cms: []corev1.ConfigMap{{ObjectMeta: metav1.ObjectMeta{Name: "app-config", Namespace: "shop", CreationTimestamp: metav1.NewTime(old),
				ManagedFields: []metav1.ManagedFieldsEntry{chgWritten("kubectl-edit", now.Add(-time.Hour))}}}},
			pods: []corev1.Pod{cfgPod("web-5d9c7f-a", "web", now.Add(-2*time.Hour), corev1.PodSpec{
				Volumes: []corev1.Volume{cfgConfigMapVolume("config", "app-config")}, Containers: []corev1.Container{{Name: "web", VolumeMounts: []corev1.VolumeMount{{Name: "config", MountPath: "/etc/app"}}}}})},
		}
	}
	refused := fixture()
	refused.refuse = map[string]bool{"pods": true}
	everywhere := fixture()
	everywhere.reviews = true
	for name, c := range map[string]struct {
		api       *changesAPI
		namespace string
		says      string
	}{
		"refused":           {refused, "shop", "the pods could not be read"},
		"every namespace's": {everywhere, "", "the pods were not read"},
	} {
		res := cfgRead(t, c.api, c.namespace, since, until)
		w := cfgWrite(t, res, "ConfigMap", "app-config")
		if w.UsedBy != nil || !strings.Contains(chgJSON(t, w), `"used_by":null`) {
			t.Errorf("%s: used_by %v, want null", name, w.UsedBy)
		}
		if !strings.HasPrefix(res.ConfigUsersNotRead, c.says) {
			t.Errorf("%s: config_users_not_read %q, want it to start %q", name, res.ConfigUsersNotRead, c.says)
		}
	}
}

// The newest configWritesMax writes of a window have their users looked for, whatever the window holds; a workload's
// users are the configUsersMax with the most pods, the others counted; a manager's keys past configKeysMax are counted.
func TestConfigUse_ItKeepsTheNewestWritesAndCountsWhatItCuts(t *testing.T) {
	now, since, until := chgWindow()
	old := now.Add(-48 * time.Hour)
	api := &changesAPI{pageSize: 40}
	written := 4*configWritesMax + 20 // past where the kept writes are cut back, all in the window
	for i := 0; i < written; i++ {
		api.cms = append(api.cms, corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: fmt.Sprintf("cm-%03d", i), Namespace: "shop", CreationTimestamp: metav1.NewTime(old),
			ManagedFields: []metav1.ManagedFieldsEntry{chgWritten("kubectl-edit", now.Add(-time.Duration(i+1)*time.Minute))}}})
	}
	keys := `{"f:data":{`
	for i := 0; i < configKeysMax+3; i++ {
		keys += fmt.Sprintf(`"f:key-%02d":{},`, i)
	}
	api.cms[0].ManagedFields = []metav1.ManagedFieldsEntry{moreWrite("kubectl-edit", "", now.Add(-time.Minute), strings.TrimSuffix(keys, ",")+`}}`)}
	for i := 0; i < configUsersMax+2; i++ {
		for j := 0; j <= i; j++ {
			api.pods = append(api.pods, cfgPod(fmt.Sprintf("w%d-5d9c7f-%d", i, j), fmt.Sprintf("w%d", i), now.Add(-2*time.Hour), corev1.PodSpec{
				Volumes: []corev1.Volume{cfgConfigMapVolume("c", "cm-000")}, Containers: []corev1.Container{{Name: "c", VolumeMounts: []corev1.VolumeMount{{Name: "c", MountPath: "/c"}}}}}))
		}
	}
	res := cfgRead(t, api, "shop", since, until)
	if len(res.ConfigInUse) != configWritesMax || res.ConfigInUse[0].Name != "cm-000" || res.ConfigInUse[configWritesMax-1].Name != fmt.Sprintf("cm-%03d", configWritesMax-1) {
		t.Fatalf("config_in_use holds %d, first %s, want the newest %d", len(res.ConfigInUse), res.ConfigInUse[0].Name, configWritesMax)
	}
	first := res.ConfigInUse[0]
	if len(first.Keys) != configKeysMax || first.KeysMore != 3 {
		t.Fatalf("keys %v, more %d, want %d and 3 more", first.Keys, first.KeysMore, configKeysMax)
	}
	if len(first.UsedBy) != configUsersMax || first.UsedByMore != 2 || first.UsedBy[0].Workload != fmt.Sprintf("Deployment/w%d", configUsersMax+1) {
		t.Fatalf("used_by %s, more %d, want the %d with the most pods and 2 more", chgJSON(t, first.UsedBy), first.UsedByMore, configUsersMax)
	}
	if res.Summary["changes_total"] != written {
		t.Fatalf("changes_total %v, every write still counted", res.Summary["changes_total"])
	}
}

// quietless is an answer as JSON with what ai.quietChanges adds taken out: config_in_use, config_users_not_read and the
// replica_history source of the summary.
func quietless(t *testing.T, answer interface{}) string {
	t.Helper()
	var fields map[string]interface{}
	if err := json.Unmarshal([]byte(chgJSON(t, answer)), &fields); err != nil {
		t.Fatal(err)
	}
	delete(fields, "config_in_use")
	delete(fields, "config_users_not_read")
	if summary, ok := fields["summary"].(map[string]interface{}); ok {
		for _, part := range []string{"by_source", "notes", "skipped", "not_read"} {
			if m, ok := summary[part].(map[string]interface{}); ok {
				delete(m, replicaHistorySource)
				if len(m) == 0 && part != "by_source" {
					delete(summary, part)
				}
			}
		}
	}
	return chgJSON(t, fields)
}

// The users ask the API server nothing more: each read of testdata/timeline_changes_off.json asks the same lists in the
// same order with them, and answers the same apart from config_in_use and the replica counts, which have no Prometheus
// there. Without them, the answers are those testdata holds (TestTimelineChangesMore_OffTheAnswerAndTheRequestsAreAsBefore).
func TestConfigUse_ItAsksNothingMoreAndChangesNothingElse(t *testing.T) {
	for _, c := range moreOffCases {
		off := moreOffRead(t, c.api(), c.namespace)
		api := c.api()
		res, err := api.service(t).GetTimelineChangesWith(context.Background(), c.namespace, moreBack(4*time.Hour), moreNow, TimelineChangesMax, ChangesOptions{Quiet: true})
		if err != nil {
			t.Fatal(err)
		}
		var requests []string
		for _, ask := range api.paths() {
			request := ask.path
			if ask.accept == metadataListAccept {
				request += " (metadata only)"
			}
			requests = append(requests, request)
		}
		if !reflect.DeepEqual(requests, off.Requests) {
			t.Errorf("%s: requests %q, want %q", c.name, requests, off.Requests)
		}
		if got, want := quietless(t, res), quietless(t, json.RawMessage(off.Answer)); got != want {
			t.Errorf("%s: answer apart from config_in_use\n%s\nwant\n%s", c.name, got, want)
		}
		if notes, _ := res.Summary["notes"].(map[string]string); c.namespace != "" && !strings.Contains(notes[replicaHistorySource], "no Prometheus") {
			t.Errorf("%s: notes %v, want the replica counts said not read", c.name, res.Summary["notes"])
		}
		if len(res.ConfigInUse) == 0 && !strings.Contains(c.name, "refused") {
			t.Errorf("%s: no config_in_use, the fixture writes a ConfigMap and a Secret in the window", c.name)
		}
	}
}

// A window with no ConfigMap or Secret write answers what it answers without the switch, apart from the replica counts.
func TestConfigUse_AWindowWithNoWriteAnswersAsWithout(t *testing.T) {
	now, since, until := chgWindow()
	api := func() *changesAPI {
		return &changesAPI{
			cms: []corev1.ConfigMap{{ObjectMeta: metav1.ObjectMeta{Name: "app-config", Namespace: "shop", CreationTimestamp: metav1.NewTime(now.Add(-48 * time.Hour)),
				ManagedFields: []metav1.ManagedFieldsEntry{chgWritten("kubectl-edit", now.Add(-6*time.Hour))}}}},
			pods: []corev1.Pod{cfgPod("web-5d9c7f-a", "web", now.Add(-2*time.Hour), corev1.PodSpec{
				Volumes: []corev1.Volume{cfgConfigMapVolume("config", "app-config")}, Containers: []corev1.Container{{Name: "web", VolumeMounts: []corev1.VolumeMount{{Name: "config", MountPath: "/etc/app"}}}}})},
		}
	}
	off := chgRead(t, api().service(t), context.Background(), "shop", since, until)
	on := cfgRead(t, api(), "shop", since, until)
	if len(on.ConfigInUse) != 0 || quietless(t, on) != quietless(t, off) {
		t.Fatalf("with the users\n%s\nwithout\n%s", chgJSON(t, on), chgJSON(t, off))
	}
}

// The views are told apart where answers are kept and shared.
func TestConfigUse_EachSetOfOptionsIsAViewOfItsOwn(t *testing.T) {
	views := map[string]bool{}
	for _, o := range []ChangesOptions{{}, {More: true}, {Quiet: true}, {More: true, Quiet: true}} {
		views[o.View()] = true
	}
	if len(views) != 4 || !views["changes"] || !views["changes-more"] {
		t.Fatalf("views %v, want four, the first two as before", views)
	}
}
