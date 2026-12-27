package alerting

import (
	"maps"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// EditorAnnotation is the user id of who last saved the object with the direct target.
const EditorAnnotation = "kubeast.io/last-editor"

// Flux says obj carries the labels of a Flux controller that applied it: what is written here may be put back.
func Flux(obj *unstructured.Unstructured) bool {
	labels := obj.GetLabels()
	return labels["kustomize.toolkit.fluxcd.io/name"] != "" || labels["helm.toolkit.fluxcd.io/name"] != ""
}

// Saved is what a write sends: the object of a normalized input, over the existing one when there is one. The spec is the
// input's whole; labels, annotations and owners others put on the existing object stay.
func Saved(in Input, clusterID, userID string, existing *unstructured.Unstructured) (*unstructured.Unstructured, error) {
	fresh, err := Object(in, clusterID)
	if err != nil {
		return nil, err
	}
	out := &unstructured.Unstructured{Object: fresh}
	labels, notes := out.GetLabels(), out.GetAnnotations()
	notes[EditorAnnotation] = userID
	out.SetLabels(labels)
	out.SetAnnotations(notes)
	if existing != nil {
		out = over(out, existing)
	}
	out.SetResourceVersion(in.ResourceVersion)
	return out, nil
}

// over is fresh over existing: the spec is fresh's whole; labels, annotations and owners others put on the existing
// object stay.
func over(fresh, existing *unstructured.Unstructured) *unstructured.Unstructured {
	labels, notes := existing.GetLabels(), existing.GetAnnotations()
	if labels == nil {
		labels = map[string]string{}
	}
	if notes == nil {
		notes = map[string]string{}
	}
	delete(notes, RuleKeysAnnotation)
	maps.Copy(labels, fresh.GetLabels())
	maps.Copy(notes, fresh.GetAnnotations())
	out := existing.DeepCopy()
	out.Object["spec"] = fresh.Object["spec"]
	out.SetLabels(labels)
	out.SetAnnotations(notes)
	return out
}

// Loaded says whether the store's rules hold every rule of the input: "yes", or "pending".
func Loaded(in Input, states []k8s.PromRule) string {
	have := map[ruleRef]bool{}
	for _, s := range states {
		if s.Type == "alerting" {
			have[ruleRef{s.Group, s.Name, sameExpr(s.Query)}] = true
		}
	}
	for _, r := range in.Rules {
		if !have[ruleRef{in.Name, r.Alert, sameExpr(r.Expr)}] {
			return "pending"
		}
	}
	return "yes"
}
