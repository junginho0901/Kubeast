package k8s

import (
	"strings"
	"testing"
)

// A workload's own word, "Failed", stands with the word of a failing Pod it owns: told by the owner, never by the name,
// and by nothing where no unfinished Pod of its own is failing.
func TestApplicationReasonPod(t *testing.T) {
	const at = `"creationTimestamp":"2026-01-01T00:00:00Z"`
	meta := func(name, owner, more string) string {
		if owner != "" {
			kind, of, _ := strings.Cut(owner, "/")
			api := "apps/v1"
			if kind == "Job" || kind == "CronJob" {
				api = "batch/v1"
			}
			owner = `,"ownerReferences":[{"apiVersion":"` + api + `","kind":"` + kind + `","name":"` + of + `","uid":"u","controller":true}]`
		}
		return `"metadata":{"namespace":"shop","name":"` + name + `",` + at + `,"labels":{"app.kubernetes.io/name":"web"}` + owner + more + `}`
	}
	object := func(name, owner, rest string) string { return `{` + meta(name, owner, "") + `,` + rest + `}` }
	waiting := func(name, owner, word, more string) string {
		return `{` + meta(name, owner, more) + `,"status":{"phase":"Pending","containerStatuses":[{"name":"c","state":{"waiting":{"reason":"` + word + `"}}}]}}`
	}
	const stuck = `"spec":{"replicas":1},"status":{"conditions":[{"type":"Progressing","status":"False","reason":"ProgressDeadlineExceeded"}]}`
	const up = `"spec":{"replicas":1},"status":{"replicas":1,"readyReplicas":1,"availableReplicas":1,"conditions":[{"type":"Available","status":"True"}]}`
	const jobFailedStatus = `"status":{"conditions":[{"type":"Failed","status":"True","lastTransitionTime":"2026-01-01T00:00:00Z"}]}`
	const running = `"status":{"phase":"Running","containerStatuses":[{"name":"c","ready":false,"state":{"running":{}}}]}`
	const evicted = `"status":{"phase":"Failed","reason":"Evicted"}`
	// checkout is a Deployment past its deadline; its Pods are of the ReplicaSet checkout-abc
	checkout := func(pods ...string) map[string][]string {
		return map[string][]string{
			"deployments": {object("checkout", "", stuck), object("checkout-worker", "", up)},
			"replicasets": {`{` + meta("checkout-abc", "Deployment/checkout", "") + `}`, `{` + meta("checkout-worker-abc", "Deployment/checkout-worker", "") + `}`},
			"pods":        pods,
		}
	}
	const own, worker = "ReplicaSet/checkout-abc", "ReplicaSet/checkout-worker-abc"
	const later = `,"creationTimestamp":"2026-01-02T00:00:00Z"`
	// two ReplicaSets of checkout, both failing: the older one's Pod and the newer one's
	two := func(older, newer string) map[string][]string {
		items := checkout(waiting(older+"-x", "ReplicaSet/"+older, "CrashLoopBackOff", ""), waiting(newer+"-x", "ReplicaSet/"+newer, "ImagePullBackOff", later))
		items["replicasets"] = []string{`{` + meta(older, "Deployment/checkout", "") + `}`, `{` + meta(newer, "Deployment/checkout", "") + `}`}
		return items
	}
	// the same two while the deadline has not passed: nothing is up and the Deployment says only that it progresses
	const progressing = `"spec":{"replicas":1},"status":{"replicas":1,"conditions":[{"type":"Progressing","status":"True","reason":"ReplicaSetUpdated"}]}`
	within := func(older, newer string) map[string][]string {
		items := two(older, newer)
		items["deployments"][0] = object("checkout", "", progressing)
		return items
	}
	for name, tc := range map[string]struct {
		items            map[string][]string
		refused          []string
		kind, want, word string
	}{
		"its own Pod":                        {items: checkout(waiting("checkout-abc-x", own, "ImagePullBackOff", "")), kind: "Deployment", word: "Failed", want: "ImagePullBackOff"},
		"the newer ReplicaSet first by name": {items: two("checkout-bbb", "checkout-aaa"), kind: "Deployment", word: "Failed", want: "ImagePullBackOff"},
		"the newer ReplicaSet last by name":  {items: two("checkout-aaa", "checkout-bbb"), kind: "Deployment", word: "Failed", want: "ImagePullBackOff"},
		"two Pods made at one time": {items: checkout(waiting("checkout-abc-a", own, "ImagePullBackOff", ""), waiting("checkout-abc-b", own, "CrashLoopBackOff", "")),
			kind: "Deployment", word: "Failed", want: "CrashLoopBackOff"},
		"within the deadline, the newer ReplicaSet first by name": {items: within("checkout-bbb", "checkout-aaa"), kind: "Deployment", word: "ImagePullBackOff"},
		"within the deadline, the newer ReplicaSet last by name":  {items: within("checkout-aaa", "checkout-bbb"), kind: "Deployment", word: "ImagePullBackOff"},
		"a running Job, the newer Pod last by name": {items: map[string][]string{
			"jobs": {object("load", "", `"status":{"active":2,"startTime":"2026-01-01T00:00:00Z"}`)},
			"pods": {waiting("load-a", "Job/load", "CrashLoopBackOff", ""), waiting("load-b", "Job/load", "ImagePullBackOff", later)},
		}, kind: "Job", word: "ImagePullBackOff"},
		"the Pod of a longer name":     {items: checkout(waiting("checkout-0-w", worker, "CrashLoopBackOff", "")), kind: "Deployment", word: "Failed"},
		"a Pod that is only not ready": {items: checkout(object("checkout-abc-x", own, running)), kind: "Deployment", word: "Failed"},
		"a Pod being removed, before the failing one": {items: checkout(waiting("checkout-abc-a", own, "ContainerCreating", `,"deletionTimestamp":"2026-01-01T00:00:00Z"`),
			waiting("checkout-abc-x", own, "ImagePullBackOff", "")), kind: "Deployment", word: "Failed", want: "ImagePullBackOff"},
		"an evicted Pod long made up for": {items: checkout(object("checkout-abc-a", own, evicted)), kind: "Deployment", word: "Failed"},
		"the Pods not read": {items: checkout(waiting("checkout-abc-x", own, "ImagePullBackOff", "")), refused: []string{"/api/v1/pods", "/api/v1/namespaces/shop/pods"},
			kind: "Deployment", word: "Failed"},
		"a StatefulSet of the same name": {items: map[string][]string{
			"deployments":  {object("web", "", stuck)},
			"statefulsets": {object("web", "", up)},
			"pods":         {waiting("web-0", "StatefulSet/web", "CrashLoopBackOff", "")},
		}, kind: "Deployment", word: "Failed"},
		"an earlier run of a CronJob": {items: map[string][]string{
			"cronjobs": {object("report", "", `"spec":{"schedule":"* * * * *"},"status":{"lastScheduleTime":"2026-01-01T00:00:00Z"}`)},
			"jobs":     {object("report-1", "CronJob/report", jobFailedStatus)},
			"pods":     {object("report-1-x", "Job/report-1", evicted)},
		}, kind: "CronJob", word: appLastRunNotSucceeded},
		"a failed Job's own Pod": {items: map[string][]string{
			"jobs": {object("load", "", jobFailedStatus)},
			"pods": {waiting("load-x", "Job/load", "ImagePullBackOff", "")},
		}, kind: "Job", word: "Failed", want: "ImagePullBackOff"},
	} {
		c := &appCluster{items: tc.items, refused: map[string]bool{}}
		for _, path := range tc.refused {
			c.refused[path] = true
		}
		out, err := appService(t, c).GetApplicationObjects(appAs("a"), "shop/web", []string{"shop"}, false)
		if err != nil {
			t.Fatal(name, err)
		}
		if r := out.Reason; r == nil || r.Kind != tc.kind || r.Status != tc.word || r.PodStatus != tc.want {
			t.Errorf("%s: %+v, want %s %s with the Pod's %q", name, r, tc.kind, tc.word, tc.want)
		}
	}
}
