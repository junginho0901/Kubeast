package k8s

import (
	"context"
	"encoding/json"
	"os"
	"slices"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	k8sruntime "k8s.io/apimachinery/pkg/runtime"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

// appSameAnswersFile holds what the screens answered before the bundles were made smaller. It is written, never edited:
//
//	UPDATE_APP_ANSWERS=1 go test ./internal/k8s -run TestApplicationsAnswerAsBefore
const appSameAnswersFile = "testdata/app_same_answers.json"

// appSameItems are objects of each way an application is named, next to one another in their lists, so that a mark
// left from one object shows on the next.
func appSameItems(namespaces ...string) map[string][]string {
	const at = `"creationTimestamp":"2026-01-01T00:00:00Z"`
	const up = `"spec":{"replicas":1},"status":{"availableReplicas":1,"conditions":[{"type":"Available","status":"True"}]}`
	items := map[string][]string{}
	for _, ns := range namespaces {
		add := func(resource, name, meta, rest string) {
			if rest != "" {
				rest = "," + rest
			}
			items[resource] = append(items[resource], `{"metadata":{"namespace":"`+ns+`","name":"`+name+`",`+at+meta+`}`+rest+`}`)
		}
		tracked := func(app, kind, name, more string) string {
			return `,"annotations":{"argocd.argoproj.io/tracking-id":"` + app + `:apps/` + kind + `:` + ns + `/` + name + `"` + more + `}`
		}
		owned := func(kind, name string) string {
			return `,"ownerReferences":[{"apiVersion":"apps/v1","kind":"` + kind + `","name":"` + name + `","uid":"u-` + name + `","controller":true}]`
		}
		helm := `,"labels":{"app.kubernetes.io/managed-by":"Helm"},"annotations":{"meta.helm.sh/release-name":"rel","meta.helm.sh/release-namespace":"` + ns + `"}`
		add("deployments", "a-argo", tracked("argo-app", "Deployment", "a-argo", `,"argocd.argoproj.io/installation-id":"inst-1"`), up)
		add("deployments", "b-helm", helm, up)
		add("deployments", "c-instance", `,"labels":{"app.kubernetes.io/instance":"inst-app"}`, up)
		add("deployments", "d-template", "", `"spec":{"replicas":1,"template":{"metadata":{"labels":{"app.kubernetes.io/name":"tmpl"}}}},"status":{"availableReplicas":0}`)
		add("deployments", "e-plain", "", up)
		add("deployments", "f-argo", tracked("other-app", "Deployment", "f-argo", ""), up)
		// the tracking id of its owner, copied: not its own
		add("replicasets", "f-argo-abc", tracked("other-app", "Deployment", "f-argo", "")+owned("Deployment", "f-argo"), "")
		add("replicasets", "a-argo-abc", owned("Deployment", "a-argo"), "")
		add("replicasets", "legacy-abc", owned("Deployment", "b-helm"), "")
		// owners that are gone
		add("replicasets", "gone-abc", owned("Deployment", "gone"), "")
		add("jobs", "g-orphan", `,"ownerReferences":[{"apiVersion":"batch/v1","kind":"CronJob","name":"gone-cron","uid":"u-gone","controller":true}]`,
			`"status":{"conditions":[{"type":"Complete","status":"True"}]}`)
		add("jobs", "h-helm", helm, `"status":{"conditions":[{"type":"Failed","status":"True","lastTransitionTime":"2026-01-01T00:00:00Z"}]}`)
		add("jobs", "i-plain", "", `"status":{"conditions":[{"type":"Complete","status":"True"}]}`)
		add("statefulsets", "db", tracked("argo-app", "StatefulSet", "db", ""),
			`"spec":{"replicas":1,"volumeClaimTemplates":[{"metadata":{"name":"data"}}]},"status":{"readyReplicas":1,"availableReplicas":1}`)
		add("persistentvolumeclaims", "data-db-0", "", "")
		add("persistentvolumeclaims", "labelled", `,"labels":{"app.kubernetes.io/name":"tmpl"}`, "")
		add("persistentvolumeclaims", "of-a-pod", `,"ownerReferences":[{"apiVersion":"v1","kind":"Pod","name":"e-plain-abc-1","uid":"u-p","controller":true}]`, "")
		add("services", "a-argo", tracked("argo-app", "Service", "a-argo", ""), `"spec":{"selector":{"app":"a-argo"}}`)
		add("services", "b-helm", helm, `"spec":{"selector":{"app":"b-helm"}}`)
		add("services", "z-plain", "", `"spec":{}`)
		add("configmaps", "rel-values", helm, "")
		add("configmaps", "plain", "", "")
	}
	return items
}

// appSamePods are a running pod of each Deployment, one whose ReplicaSet no name explains, one whose owner is gone and
// the StatefulSet's.
func appSamePods(namespaces ...string) (out []k8sruntime.Object) {
	for _, ns := range namespaces {
		for _, d := range []string{"a-argo", "b-helm", "c-instance", "d-template", "e-plain", "f-argo"} {
			out = append(out, appRunningPod(ns, d))
		}
		lone := appRunningPod(ns, "legacy")
		lone.Name, lone.GenerateName, lone.Labels = "lone-"+ns, "", nil
		gone := appRunningPod(ns, "gone")
		db := appRunningPod(ns, "db")
		yes := true
		db.Name, db.GenerateName, db.Labels = "db-0", "db-", nil
		db.OwnerReferences = []metav1.OwnerReference{{APIVersion: "apps/v1", Kind: "StatefulSet", Name: "db", Controller: &yes}}
		db.Spec.Volumes = []corev1.Volume{{Name: "data", VolumeSource: corev1.VolumeSource{
			PersistentVolumeClaim: &corev1.PersistentVolumeClaimVolumeSource{ClaimName: "data-db-0"}}}}
		out = append(out, lone, gone, db)
	}
	return out
}

// appSameText is v without the fields that move between two runs.
func appSameText(t *testing.T, v any, err error) string {
	t.Helper()
	if err != nil {
		return "error: " + err.Error()
	}
	raw, ok := v.([]byte)
	if !ok {
		if raw, err = json.Marshal(v); err != nil {
			t.Fatal(err)
		}
	}
	var doc any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	var drop func(any)
	drop = func(v any) {
		switch v := v.(type) {
		case map[string]any:
			delete(v, "read_at")
			delete(v, "revision")
			for _, in := range v {
				drop(in)
			}
		case []any:
			for _, in := range v {
				drop(in)
			}
		}
	}
	drop(doc)
	appSameOrder(doc)
	if raw, err = json.Marshal(doc); err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

// appSameOrder puts the applications of a filter's answer in the order of their keys, which the server does not keep,
// and the rows' places with them.
func appSameOrder(doc any) {
	top, _ := doc.(map[string]any)
	apps, ok := top["apps"].([]any)
	if !ok {
		return
	}
	key := func(a any) string { k, _ := a.(map[string]any)["key"].(string); return k }
	sorted := slices.SortedFunc(slices.Values(apps), func(a, b any) int { return strings.Compare(key(a), key(b)) })
	rows, _ := top["rows"].(map[string]any)
	for _, in := range rows {
		for _, row := range in.(map[string]any) {
			row := row.([]any)
			if i := int(row[0].(float64)); i >= 0 {
				row[0] = slices.IndexFunc(sorted, func(a any) bool { return key(a) == key(apps[i]) })
			}
		}
	}
	top["apps"] = sorted
}

// appSameAsked is what a screen says once the owners it asked for in the background are read.
func appSameAsked[T any](t *testing.T, ask func() (T, error)) (T, error) {
	t.Helper()
	ask()
	appReadsEnd(t)
	return ask()
}

// appSameAnswers is what each screen says to the person of ctx.
func appSameAnswers(t *testing.T, s *Service, ctx context.Context, chosen []string) []string {
	t.Helper()
	list, err := appSameAsked(t, func() (*ApplicationList, error) { return s.GetApplications(ctx, chosen, false) })
	out := []string{"list " + appSameText(t, list, err)}
	var keys []string
	if err == nil {
		for _, row := range list.Applications {
			keys = append(keys, row.Key)
		}
	}
	for _, key := range keys {
		screen, err := appSameAsked(t, func() (*ApplicationObjects, error) { return s.GetApplicationObjects(ctx, key, chosen, false) })
		out = append(out, "screen of "+key+" "+appSameText(t, screen, err))
	}
	for _, app := range slices.Concat(keys, []string{appKeyNone, appKeyNotRead}) {
		page, err := appSameAsked(t, func() ([]byte, error) {
			return s.GetPodPageJSON(ctx, PodPageQuery{Limit: 100, App: app, Namespaces: chosen})
		})
		out = append(out, "pods of "+app+" "+appSameText(t, page, err))
	}
	for _, resource := range []string{"pods", "deployments", "statefulsets", "replicasets", "jobs", "persistentvolumeclaims", "services", "configmaps"} {
		members, err := appSameAsked(t, func() (*AppMembers, error) {
			return s.GetAppMembers(ctx, AppMembersQuery{Resource: resource, Namespaces: chosen})
		})
		out = append(out, "filter of "+resource+" "+appSameText(t, members, err))
	}
	graph, err := s.GetResourceGraph(ctx, []string{"pay", "shop"}, ResourceGraphOptions{GroupBy: "app"})
	out = append(out, "graph "+appSameText(t, graph, err))
	return out
}

// T17: the answers are those of the code before the bundles were made smaller, byte for byte.
func TestApplicationsAnswerAsBefore(t *testing.T) {
	only := func(deny ...string) func(string, string, string) bool {
		return func(_, resource, ns string) bool {
			return !slices.Contains(deny, resource+"/"+ns) && !slices.Contains(deny, resource)
		}
	}
	limitedTo := func(allowed ...string) func(string, string, string) bool {
		return func(_, _, ns string) bool { return slices.Contains(allowed, ns) }
	}
	got := map[string][]string{}
	for name, tc := range map[string]struct {
		may    func(string, string, string) bool
		ctx    context.Context
		chosen []string
	}{
		"everything":         {nil, wideCaller("a@x"), nil},
		"a grant":            {limitedTo("shop"), grantCaller("b@x", "shop"), nil},
		"one namespace job":  {func(_, resource, ns string) bool { return resource != "jobs" || ns == "shop" }, wideCaller("c@x"), []string{"pay", "shop"}},
		"nothing cluster":    {limitedTo("shop"), wideCaller("d@x"), nil},
		"chosen of nothing":  {limitedTo("shop"), wideCaller("e@x"), []string{"pay", "shop"}},
		"replicasets":        {only("replicasets"), wideCaller("f@x"), nil},
		"statefulsets":       {only("statefulsets"), wideCaller("g@x"), nil},
		"pods in one":        {func(_, resource, ns string) bool { return resource != "pods" || ns == "shop" }, wideCaller("h@x"), nil},
		"deployments":        {only("deployments"), wideCaller("i@x"), nil},
		"replicasets in one": {func(_, resource, ns string) bool { return resource != "replicasets" || ns == "shop" }, wideCaller("j@x"), nil},
	} {
		a := &appShare{may: tc.may, c: appCluster{items: appSameItems("shop", "pay")}}
		s, _ := a.service(t, appSamePods("shop", "pay")...)
		s.gitops = gitops.Config{TrackingAnnotation: gitops.DefaultTrackingAnnotation, InstanceLabel: "app.kubernetes.io/instance"}
		got[name] = appSameAnswers(t, s, tc.ctx, tc.chosen)
	}
	raw, err := json.MarshalIndent(got, "", " ")
	if err != nil {
		t.Fatal(err)
	}
	if os.Getenv("UPDATE_APP_ANSWERS") == "1" {
		if err := os.WriteFile(appSameAnswersFile, append(raw, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	kept, err := os.ReadFile(appSameAnswersFile)
	if err != nil {
		t.Fatal(err)
	}
	var want map[string][]string
	if err := json.Unmarshal(kept, &want); err != nil {
		t.Fatal(err)
	}
	for name := range want {
		for i := range max(len(want[name]), len(got[name])) {
			var w, g string
			if i < len(want[name]) {
				w = want[name][i]
			}
			if i < len(got[name]) {
				g = got[name][i]
			}
			if w != g {
				t.Errorf("%s:\n%s\nbefore:\n%s", name, g, w)
				break
			}
		}
	}
	if len(want) != len(got) || !strings.Contains(string(kept), "argo-app") {
		t.Errorf("%d people kept, %d asked", len(want), len(got))
	}
}
