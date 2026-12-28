package k8s

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes/scheme"
)

// CustomResourceKind is the Kind the custom resource API serves at group/version/plural, from the cluster's discovery as
// Kubeast keeps it: a resource of a group that is not one of Kubernetes' own. Every other kind has routes of its own.
// When discovery cannot be read, or the group does not answer, the error says that instead of that there is none.
func (s *Service) CustomResourceKind(ctx context.Context, group, version, plural string) (string, error) {
	if ownAPIGroup(group) {
		return "", customResourceError(http.StatusNotFound, metav1.StatusReasonNotFound,
			fmt.Sprintf("%s/%s %s is not a custom resource", group, version, plural))
	}
	d, err := s.discover(ctx)
	if err != nil {
		return "", unreadCustomResources(err)
	}
	kind, ok := servedKind(d.lists, group, version, plural)
	if !ok && s.newerAPIResources(ctx, d.read) {
		if d, err = s.discover(ctx); err != nil {
			return "", unreadCustomResources(err)
		}
		kind, ok = servedKind(d.lists, group, version, plural)
	}
	switch {
	case ok:
		return kind, nil
	case slices.Contains(d.failed, group):
		return "", customResourceError(http.StatusServiceUnavailable, metav1.StatusReasonServiceUnavailable,
			fmt.Sprintf("cannot tell what %s/%s serves: the API group did not answer", group, version))
	}
	return "", customResourceError(http.StatusNotFound, metav1.StatusReasonNotFound,
		fmt.Sprintf("%s/%s %s is not listed among the resources this cluster serves (one created just now takes a moment)", group, version, plural))
}

// ownAPIGroup says a group is one of Kubernetes' own: no dot in it, or compiled into the API server.
func ownAPIGroup(group string) bool {
	return !strings.Contains(group, ".") || scheme.Scheme.IsGroupRegistered(group) ||
		group == "apiextensions.k8s.io" || group == "apiregistration.k8s.io"
}

func servedKind(lists []metav1.APIResourceList, group, version, plural string) (string, bool) {
	gv := schema.GroupVersion{Group: group, Version: version}.String()
	for _, l := range lists {
		if l.GroupVersion != gv {
			continue
		}
		for _, r := range l.APIResources {
			if r.Name == plural && !strings.Contains(plural, "/") {
				return r.Kind, true
			}
		}
	}
	return "", false
}

// IsPolicyReportResource says group and plural are the ones the Policy Reports screen reads.
func IsPolicyReportResource(group, plural string) bool {
	for _, gvr := range []schema.GroupVersionResource{policyReportGVR, clusterPolicyReportGVR} {
		if gvr.Group == group && gvr.Resource == plural {
			return true
		}
	}
	return false
}

func unreadCustomResources(err error) error {
	// refused credentials answer as every other read of the cluster does
	if errors.Is(err, errNotLoaded) || apierrors.IsUnauthorized(err) {
		return err
	}
	return fmt.Errorf("%w: %w", customResourceError(http.StatusServiceUnavailable, metav1.StatusReasonServiceUnavailable,
		"cannot tell which resources this cluster serves"), err)
}

func customResourceError(code int32, reason metav1.StatusReason, message string) error {
	return &apierrors.StatusError{ErrStatus: metav1.Status{Status: metav1.StatusFailure, Code: code, Reason: reason, Message: message}}
}
