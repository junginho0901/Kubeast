package alerting

import (
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/runtime"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// Defaults is where a new rule object goes unless the person says otherwise.
type Defaults struct {
	Namespace  string `json:"namespace"`
	LabelKey   string `json:"labelKey"`
	LabelValue string `json:"labelValue"`
	Detected   bool   `json:"detected"`
}

// DefaultsOf reads the cluster's Prometheus objects; the cluster's saved settings come first. Detected is false where
// the objects do not give one answer.
func DefaultsOf(proms []unstructured.Unstructured, settings cluster.Alerting) Defaults {
	var d Defaults
	if len(proms) == 1 {
		d.Namespace = proms[0].GetNamespace()
		if sel, ok := selector(&proms[0], "ruleSelector"); ok && sel != nil && len(sel.MatchExpressions) == 0 && len(sel.MatchLabels) <= 1 {
			d.Detected = true
			for k, v := range sel.MatchLabels {
				d.LabelKey, d.LabelValue = k, v
			}
		}
	}
	if settings.RuleNamespace != "" {
		d.Namespace = settings.RuleNamespace
	}
	if settings.RuleLabelKey != "" {
		d.LabelKey, d.LabelValue, d.Detected = settings.RuleLabelKey, settings.RuleLabelValue, true
	}
	return d
}

// selector is spec.<field> of a Prometheus object: nil when unset; ok is false when it cannot be read.
func selector(prom *unstructured.Unstructured, field string) (*metav1.LabelSelector, bool) {
	m, found, err := unstructured.NestedMap(prom.Object, "spec", field)
	if err != nil {
		return nil, false
	}
	if !found {
		return nil, true
	}
	var out metav1.LabelSelector
	if err := runtime.DefaultUnstructuredConverter.FromUnstructured(m, &out); err != nil {
		return nil, false
	}
	return &out, true
}

func matches(sel *metav1.LabelSelector, set map[string]string) bool {
	s, err := metav1.LabelSelectorAsSelector(sel) // nil selects nothing, {} everything
	return err == nil && s.Matches(labels.Set(set))
}

// Watched reports, over all the Prometheus objects, whether one selects an object with these labels and whether one of
// those also selects its namespace (an unset ruleNamespaceSelector: the Prometheus's own namespace only). namespaceLabels
// is nil when the namespace could not be read, and then the namespace is not judged.
func Watched(proms []unstructured.Unstructured, namespace string, objectLabels, namespaceLabels map[string]string) (selected, namespaceWatched bool) {
	return watched(proms, "ruleSelector", "ruleNamespaceSelector", namespace, objectLabels, namespaceLabels)
}

// ReceiverWatched is Watched of the Alertmanager objects and an AlertmanagerConfig.
func ReceiverWatched(alertmanagers []unstructured.Unstructured, namespace string, objectLabels, namespaceLabels map[string]string) (selected, namespaceWatched bool) {
	return watched(alertmanagers, "alertmanagerConfigSelector", "alertmanagerConfigNamespaceSelector", namespace, objectLabels, namespaceLabels)
}

func watched(proms []unstructured.Unstructured, objectField, namespaceField, namespace string, objectLabels, namespaceLabels map[string]string) (selected, namespaceWatched bool) {
	for i := range proms {
		sel, ok := selector(&proms[i], objectField)
		if !ok || !matches(sel, objectLabels) {
			continue
		}
		selected = true
		ns, ok := selector(&proms[i], namespaceField)
		switch {
		case !ok:
		case ns == nil:
			namespaceWatched = namespaceWatched || proms[i].GetNamespace() == namespace
		case namespaceLabels == nil:
			namespaceWatched = true
		default:
			namespaceWatched = namespaceWatched || matches(ns, namespaceLabels)
		}
	}
	return selected, namespaceWatched
}
