package handler

import (
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// Only a first page's 404 says a cluster has no such kind.
func TestRuleObjectsA404OnALaterPageIsNotAMissingKind(t *testing.T) {
	_, _, err := ruleObjectPagesOf(func(o metav1.ListOptions) (*unstructured.UnstructuredList, error) {
		if o.Continue != "" {
			return nil, apierrors.NewNotFound(schema.GroupResource{Resource: "prometheusrules"}, "")
		}
		l := &unstructured.UnstructuredList{}
		l.SetContinue("2")
		return l, nil
	})
	if err == nil || apierrors.IsNotFound(err) {
		t.Fatalf("read as no such kind: %v", err)
	}
}
