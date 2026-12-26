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
	if existing != nil {
		kept, keptNotes := existing.GetLabels(), existing.GetAnnotations()
		if kept == nil {
			kept = map[string]string{}
		}
		if keptNotes == nil {
			keptNotes = map[string]string{}
		}
		delete(keptNotes, RuleKeysAnnotation)
		maps.Copy(kept, labels)
		maps.Copy(keptNotes, notes)
		labels, notes = kept, keptNotes
		spec := out.Object["spec"]
		out = existing.DeepCopy()
		out.Object["spec"] = spec
	}
	out.SetLabels(labels)
	out.SetAnnotations(notes)
	out.SetResourceVersion(in.ResourceVersion)
	return out, nil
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
