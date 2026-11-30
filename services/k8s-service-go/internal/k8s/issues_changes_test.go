package k8s

import (
	"context"
	"reflect"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
)

func nearLines(near []NearChange) []string {
	var out []string
	for _, c := range near {
		out = append(out, c.Kind+"/"+c.Name+" "+c.What+" "+c.Relation+" "+c.FromStart+" "+strings.Join(c.Fields, ","))
	}
	return out
}

// A row gets the changes of what it is related to around its start, at most three, the newest before it first; a row
// related to nothing that changed gets none, and with every source read nothing more is said.
func TestNearChanges_TheChangesOfWhatARowIsRelatedToAroundItsStart(t *testing.T) {
	s := moreFixture().service(t)
	rel := newNearRelations(nil, nil)
	rel.byPod["Pod/shop/web-2-x"] = podRel{"Deployment/web": RelationWorkload, "ConfigMap/settings": RelationConfig, "Secret/db-login": RelationConfig,
		"Service/web": RelationSelectsIt, "NetworkPolicy/deny-all": RelationPolicy}
	issues := []Issue{
		{ID: "Pod/shop/web-2-x", Kind: "Pod", Namespace: "shop", Name: "web-2-x", Severity: severityCritical, Timing: &IssueTiming{First: moreBack(20 * time.Minute).Format(time.RFC3339)}},
		{ID: "Pod/shop/lone", Kind: "Pod", Namespace: "shop", Name: "lone", Severity: severityWarning},
		{ID: "Pod/shop/quiet", Kind: "Pod", Namespace: "shop", Name: "quiet", Severity: severityInfo},
	}
	extra := s.attachNearChanges(context.Background(), issues, rel, "shop", moreNow, "")
	want := []string{
		"NetworkPolicy/deny-all created policy 5m0s before ",
		"ConfigMap/settings written config 10m0s before ",
		"Service/web written selects_it 15m0s before selector",
	}
	if got := nearLines(issues[0].ChangedNear); !reflect.DeepEqual(got, want) {
		t.Fatalf("changed_near\n%q\nwant\n%q", got, want)
	}
	if issues[1].ChangedNear != nil || issues[2].ChangedNear != nil || len(extra) != 0 {
		t.Fatalf("lone %v, quiet %v, extra %v", issues[1].ChangedNear, issues[2].ChangedNear, extra)
	}
	if note := issues[0].ChangedNear[2].Note; note != changedNotKept {
		t.Fatalf("note %q", note)
	}
}

// A change within the 30 s slack after the start counts with those before it, the newest first; changes after that come
// after them, the earliest first; with no start known the newest are kept.
func TestNearChanges_AfterTheStartAndNoStart(t *testing.T) {
	at := func(d time.Duration) TimelineChange {
		return TimelineChange{Kind: "ConfigMap", Name: "c", What: "written", at: moreNow.Add(d), When: moreNow.Add(d).Format(time.RFC3339)}
	}
	changes := []TimelineChange{at(10 * time.Minute), at(5 * time.Minute), at(20 * time.Second), at(-time.Minute)}
	rel := podRel{"ConfigMap/c": RelationConfig}
	got := nearChangesOf(changes, rel, moreNow)
	if len(got) != 3 || got[0].FromStart != "20s after" || got[1].FromStart != "1m0s before" || got[2].FromStart != "5m0s after" {
		t.Fatalf("around the start %+v", got)
	}
	if none := nearChangesOf(changes, rel, time.Time{}); len(none) != 3 || none[0].FromStart != "start not known" || none[0].When != changes[0].When {
		t.Fatalf("no start %+v", none)
	}
	restart := TimelineChange{Kind: "Pod", Name: "p", What: "container restarted", at: moreNow}
	if got := nearChangesOf([]TimelineChange{restart}, podRel{"Pod/p": RelationItself}, moreNow); got != nil {
		t.Fatalf("a restart is no spec change: %+v", got)
	}
}

// A source the view could not read is said, so a row without changed_near is not taken for one whose objects did not
// change; a namespace not named is said too.
func TestNearChanges_WhatCouldNotBeReadIsSaid(t *testing.T) {
	api := moreFixture()
	api.refuse = map[string]bool{"secrets": true}
	s := api.service(t)
	extra := s.attachNearChanges(context.Background(), []Issue{{ID: "Pod/shop/a", Kind: "Pod", Name: "a", Severity: severityWarning}}, newNearRelations(nil, nil), "shop", moreNow, "the NetworkPolicies could not be listed: no")
	if len(extra) != 1 || extra[0].ID != "Collector/changes_near" || !strings.Contains(extra[0].Message, "secrets:") || !strings.Contains(extra[0].Message, "NetworkPolicies") {
		t.Fatalf("extra %+v", extra)
	}
	pods, services := wiringFixture()
	ws, _ := wiringAPI(t, pods, services, false)
	issues, err := ws.CollectIssues(context.Background(), IssuesOptions{Now: time.Now(), Window: time.Hour, NearChanges: true})
	if err != nil {
		t.Fatal(err)
	}
	row := findIssue(t, issues, "Collector/changes_near")
	if !strings.Contains(row.Message, "named namespace only") {
		t.Fatalf("row %+v", row)
	}
}

// A pod is related to its workload, the ConfigMaps and Secrets it names, and the Services and NetworkPolicies that select
// it; its workload to all of those but itself.
func TestNearRelations_WhatAPodIsRelatedTo(t *testing.T) {
	p := wiringPod("web-1", "web", "shop/web:1", "/web", map[string]string{"app": "web"})
	optional := true
	p.Spec.Volumes = []corev1.Volume{
		{Name: "a", VolumeSource: corev1.VolumeSource{ConfigMap: &corev1.ConfigMapVolumeSource{LocalObjectReference: corev1.LocalObjectReference{Name: "settings"}}}},
		{Name: "b", VolumeSource: corev1.VolumeSource{Projected: &corev1.ProjectedVolumeSource{Sources: []corev1.VolumeProjection{{Secret: &corev1.SecretProjection{LocalObjectReference: corev1.LocalObjectReference{Name: "tls"}}}}}}},
	}
	p.Spec.Containers[0].EnvFrom = []corev1.EnvFromSource{{SecretRef: &corev1.SecretEnvSource{LocalObjectReference: corev1.LocalObjectReference{Name: "login"}}}}
	p.Spec.Containers[0].Env = []corev1.EnvVar{{Name: "X", ValueFrom: &corev1.EnvVarSource{ConfigMapKeyRef: &corev1.ConfigMapKeySelector{LocalObjectReference: corev1.LocalObjectReference{Name: "flags"}, Key: "x", Optional: &optional}}}}
	selector, _ := metav1.LabelSelectorAsSelector(&metav1.LabelSelector{MatchLabels: map[string]string{"app": "web"}})
	n := newNearRelations([]*wiredService{{namespace: "shop", name: "web", selector: map[string]string{"app": "web"}}, {namespace: "shop", name: "db", selector: map[string]string{"app": "db"}}},
		[]namedSelector{{name: "web-in", selector: selector}, {name: "none", selector: labels.Nothing()}})
	n.pod(&p)
	want := podRel{"Deployment/web": RelationWorkload, "ConfigMap/settings": RelationConfig, "Secret/tls": RelationConfig, "Secret/login": RelationConfig,
		"ConfigMap/flags": RelationConfig, "Service/web": RelationSelectsIt, "NetworkPolicy/web-in": RelationPolicy}
	if got := n.byPod["Pod/shop/web-1"]; !reflect.DeepEqual(got, want) {
		t.Fatalf("pod %v", got)
	}
	workload := n.related(Issue{ID: "Deployment/shop/web", Kind: "Deployment", Name: "web"})
	if workload["Deployment/web"] != RelationItself || workload["Secret/login"] != RelationConfig || len(workload) != len(want) {
		t.Fatalf("workload %v", workload)
	}
}
