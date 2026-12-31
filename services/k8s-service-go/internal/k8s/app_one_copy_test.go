package k8s

import (
	"slices"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

// T21: a ReplicaSet shares the owners and marks of the one before it only where they are the same.
func TestAppReplicaSetsShareWhatIsTheSame(t *testing.T) {
	r := &appRead{track: gitops.DefaultTrackingAnnotation, labelMaps: map[string]map[string]string{}}
	yes := true
	set := func(ns, deployment, app, installation string) appObject {
		m := metav1.ObjectMeta{Namespace: ns, Name: "rs"}
		if deployment != "" {
			m.OwnerReferences = []metav1.OwnerReference{{APIVersion: "apps/v1", Kind: "Deployment", Name: deployment, Controller: &yes}}
		}
		if app != "" {
			m.Annotations = map[string]string{gitops.DefaultTrackingAnnotation: app + ":apps/Deployment:x", rgInstallationAnnotation: installation}
		}
		return r.object("apps", "ReplicaSet", &m)
	}
	made := []appObject{
		set("a", "web", "shop", "one"), set("a", "web", "shop", "one"), set("a", "web", "shop", "one"),
		set("a", "web", "pay", "one"), set("a", "web", "pay", "two"), set("a", "web", "", ""),
		set("b", "web", "", ""), set("b", "", "", ""),
	}
	for i := range made {
		o := made[i]
		r.addSet(&o)
	}
	for i, got := range r.replicaSets {
		want := made[i]
		if !slices.Equal(got.owners, want.owners) || (got.marks == nil) != (want.marks == nil) ||
			got.marks != nil && *got.marks != *want.marks {
			t.Errorf("set %d: %+v %+v, want %+v %+v", i, got.owners, got.marks, want.owners, want.marks)
		}
	}
	for _, i := range []int{1, 2} {
		if &r.replicaSets[i].owners[0] != &r.replicaSets[0].owners[0] || r.replicaSets[i].marks != r.replicaSets[0].marks {
			t.Errorf("set %d holds its own copy", i)
		}
	}
}

// T22: a pod group's answer makes no line of the index, and a claim still has its pod's application.
func TestAppPodAnswersAreNotKept(t *testing.T) {
	const crash = `"status":{"phase":"Running"}`
	pod := func(name, extra string) string {
		return `{"metadata":{"namespace":"shop","name":"` + name + `"` + extra + `},` + crash + `}`
	}
	owned := func(api, kind, name string) string {
		return `,"ownerReferences":[{"apiVersion":"` + api + `","kind":"` + kind + `","name":"` + name + `","controller":true}]`
	}
	for _, helper := range []func(*testing.T, *appCluster) *Service{appService, appCachedService} {
		c := &appCluster{items: map[string][]string{
			"deployments":  {appDeploymentJSON("shop", "web")},
			"statefulsets": {appJSON("shop", "db", `,"spec":{"replicas":1},"status":{"readyReplicas":1}`)},
			"persistentvolumeclaims": {`{"metadata":{"namespace":"shop","name":"scratch"` +
				owned("v1", "Pod", "p1") + `}}`},
			"replicasets": {
				`{"metadata":{"namespace":"shop","name":"lone"}}`,
				`{"metadata":{"namespace":"shop","name":"web-abc"` + owned("apps/v1", "Deployment", "web") + `}}`,
			},
			"pods": {
				pod("p1", `,"labels":{"app.kubernetes.io/name":"crate"}`),
				pod("web-abc-1", `,"generateName":"web-abc-","labels":{"pod-template-hash":"abc"}`+owned("apps/v1", "ReplicaSet", "web-abc")),
				pod("p3", owned("apps/v1", "ReplicaSet", "lone")),
				pod("p4", owned("batch/v1", "Job", "gone")),
				pod("p5", ""),
			},
		}}
		s := helper(t, c)
		lines := 0
		appAnswerMade = func(held ...any) { lines = len(held[1].(*appIndex).lines) }
		out := appRows(t, s, "shop")
		appAnswerMade = nil
		// the Deployment, the StatefulSet, the claim, two ReplicaSets, the Job that is not there, the claim's pod
		if lines != 7 {
			t.Errorf("%d lines", lines)
		}
		claims := map[string]int{}
		for _, row := range out.Applications {
			claims[row.Key] = row.PVCs
		}
		if claims["shop/crate"] != 1 {
			t.Errorf("claims %v", claims)
		}
	}
}

// T23: a pod under a ReplicaSet says for itself only where that ReplicaSet was read and has no owner.
func TestAppPodUnderAReplicaSet(t *testing.T) {
	const failing = `{"metadata":{"namespace":"shop","name":"p","labels":{"app.kubernetes.io/name":"web"},` +
		`"ownerReferences":[{"apiVersion":"apps/v1","kind":"ReplicaSet","name":"rs","controller":true}]},` +
		`"status":{"phase":"Running","containerStatuses":[{"name":"c","state":{"waiting":{"reason":"CrashLoopBackOff"}}}]}}`
	const bare = `{"metadata":{"namespace":"shop","name":"rs"}}`
	const owned = `{"metadata":{"namespace":"shop","name":"rs","ownerReferences":[{"apiVersion":"apps/v1","kind":"Deployment","name":"web-shop","controller":true}]}}`
	for name, tc := range map[string]struct {
		sets    []string
		refused bool
		want    string
	}{
		"a set without an owner": {[]string{bare}, false, "error"},
		"no such set":            {nil, false, "healthy"},
		"sets refused":           {[]string{bare}, true, "unknown"},
		"a set of a Deployment":  {[]string{owned}, false, "healthy"},
	} {
		for _, helper := range []func(*testing.T, *appCluster) *Service{appService, appCachedService} {
			c := &appCluster{items: map[string][]string{
				"deployments": {appDeploymentJSON("shop", "web-shop")}, "replicasets": tc.sets, "pods": {failing},
			}}
			if tc.refused {
				c.refused = map[string]bool{"/apis/apps/v1/namespaces/shop/replicasets": true, "/apis/apps/v1/replicasets": true}
			}
			got := map[string]string{}
			for _, row := range appRows(t, helper(t, c), "shop").Applications {
				got[row.Key] = row.Status
			}
			if got["shop/web"] != tc.want {
				t.Errorf("%s: %v", name, got)
			}
		}
	}
}
