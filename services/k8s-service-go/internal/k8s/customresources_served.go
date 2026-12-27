package k8s

import (
	"context"
	"fmt"
	"net/http"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

// requireCustomResource answers nil when a CustomResourceDefinition serves group/version/plural. The custom resource
// reads and delete ask it first: their permission is for custom resources, and every other kind has routes of its own.
// One CRD is read, by name and as the caller; when it cannot be read the kind is refused with that reason.
func (s *Service) requireCustomResource(ctx context.Context, group, version, plural string) error {
	dyn := s.dynamicCtx(ctx)
	if dyn == nil {
		return errNotLoaded
	}
	name := plural + "." + group
	crd, err := dyn.Resource(crdGVR).Get(ctx, name, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return notCustomResource(group, version, plural)
	}
	if err != nil {
		return fmt.Errorf("cannot tell whether %s is a custom resource: read its CustomResourceDefinition: %w", name, err)
	}
	// "a.b" of group "c" and "a" of group "b.c" are one CRD name
	if g, _, _ := unstructured.NestedString(crd.Object, "spec", "group"); g != group {
		return notCustomResource(group, version, plural)
	}
	if p, _, _ := unstructured.NestedString(crd.Object, "spec", "names", "plural"); p != plural {
		return notCustomResource(group, version, plural)
	}
	versions, _, _ := unstructured.NestedSlice(crd.Object, "spec", "versions")
	for _, v := range versions {
		if m, ok := v.(map[string]interface{}); ok && m["name"] == version && m["served"] == true {
			return nil
		}
	}
	return notCustomResource(group, version, plural)
}

func notCustomResource(group, version, plural string) error {
	return &apierrors.StatusError{ErrStatus: metav1.Status{
		Status: metav1.StatusFailure, Code: http.StatusNotFound, Reason: metav1.StatusReasonNotFound,
		Message: fmt.Sprintf("%s/%s %s is not a custom resource: no CustomResourceDefinition serves it", group, version, plural),
	}}
}
