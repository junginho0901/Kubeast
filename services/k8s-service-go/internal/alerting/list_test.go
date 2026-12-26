package alerting

import (
	"fmt"
	"testing"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

func object(name string, labels, notes map[string]string, alerts ...string) unstructured.Unstructured {
	rules := []any{}
	// a recording rule, which the list skips; in an object of Kubeast's own it would keep it from being edited
	if labels[ManagedByLabel] != ManagedByKubeast {
		rules = append(rules, map[string]any{"record": "r", "expr": "up"})
	}
	for _, a := range alerts {
		rules = append(rules, map[string]any{"alert": a, "expr": "up==0", "for": "600s"})
	}
	o := unstructured.Unstructured{Object: map[string]any{"spec": map[string]any{"groups": []any{map[string]any{"name": name, "rules": rules}}}}}
	o.SetNamespace("monitoring")
	o.SetName(name)
	o.SetLabels(labels)
	o.SetAnnotations(notes)
	return o
}

func TestList(t *testing.T) {
	mine := map[string]string{ManagedByLabel: ManagedByKubeast}
	track := gitops.Config{Enabled: true, TrackingAnnotation: gitops.DefaultTrackingAnnotation}
	tracked := map[string]string{gitops.DefaultTrackingAnnotation: "app:monitoring.coreos.com/PrometheusRule:monitoring/b", ClusterAnnotation: "c1"}
	objects := []unstructured.Unstructured{
		object("c", map[string]string{ManagedByLabel: "Helm"}, nil, "Chart"),
		object("b", mine, tracked, "Tracked"),
		object("a", mine, nil, "Mine"),
	}
	states := []k8s.PromRule{{Group: "a", Name: "Mine", Type: "alerting", Query: "up == 0", State: "firing", Health: "ok"},
		{Group: "other", Name: "Hidden", Type: "alerting", Query: "secret_metric > 1"}}

	rows, cut := List(objects, states, true, false, track, cluster.WriteTargetDirect, "c1")
	if cut || len(rows) != 3 {
		t.Fatalf("rows %+v", rows)
	}
	if r := rows[0]; r.Source != SourceKubeast || !r.Editable || r.Loaded != "yes" || r.State != "firing" || r.For != "10m" {
		t.Errorf("mine: %+v", r)
	}
	if r := rows[1]; r.Source != SourceGitops || r.Managed != ManagedByKubeast || r.Editable || r.Loaded != "no" {
		t.Errorf("tracked, direct: %+v", r)
	}
	if r := rows[2]; r.Source != SourceChart || r.Editable {
		t.Errorf("chart: %+v", r)
	}
	rows, _ = List(objects, states, true, true, track, cluster.WriteTargetPR, "c1")
	if !rows[1].Editable || rows[1].Loaded != "unknown" {
		t.Errorf("tracked, pr, shared store: %+v", rows[1])
	}
	rows, _ = List(objects, nil, false, false, track, cluster.WriteTargetExport, "c1")
	for _, r := range rows {
		if r.Editable || r.Loaded != "unknown" {
			t.Errorf("export: %+v", r)
		}
	}
	if !AlertNames(objects, "monitoring", "z")["Mine"] || AlertNames(objects, "monitoring", "a")["Mine"] {
		t.Error("AlertNames counts the object itself or misses another")
	}
	many := []any{}
	for i := 0; i <= MaxListedRules; i++ {
		many = append(many, map[string]any{"alert": fmt.Sprintf("A%d", i), "expr": "up"})
	}
	big := unstructured.Unstructured{Object: map[string]any{"spec": map[string]any{"groups": []any{map[string]any{"rules": many}}}}}
	if !AlertNames([]unstructured.Unstructured{big}, "", "x")[fmt.Sprintf("A%d", MaxListedRules)] {
		t.Error("a name past the list's limit was not seen")
	}
}

func TestDefaultsAndWatched(t *testing.T) {
	prom := unstructured.Unstructured{Object: map[string]any{"spec": map[string]any{
		"ruleSelector": map[string]any{"matchLabels": map[string]any{"release": "kps"}}}}}
	prom.SetNamespace("monitoring")
	proms := []unstructured.Unstructured{prom}
	if d := DefaultsOf(proms, cluster.DefaultAlerting("c")); !d.Detected || d.Namespace != "monitoring" || d.LabelKey != "release" || d.LabelValue != "kps" {
		t.Errorf("defaults %+v", d)
	}
	if d := DefaultsOf(nil, cluster.Alerting{RuleNamespace: "n", RuleLabelKey: "k", RuleLabelValue: "v"}); !d.Detected || d.Namespace != "n" {
		t.Errorf("saved settings %+v", d)
	}
	labels := map[string]string{"release": "kps"}
	if s, w := Watched(proms, "monitoring", labels, map[string]string{}); !s || !w {
		t.Errorf("own namespace: %v %v", s, w)
	}
	if s, w := Watched(proms, "shop", labels, map[string]string{}); !s || w {
		t.Errorf("another namespace with no namespace selector: %v %v", s, w)
	}
	if s, _ := Watched(proms, "monitoring", map[string]string{}, nil); s {
		t.Error("an object without the label is selected")
	}
}
