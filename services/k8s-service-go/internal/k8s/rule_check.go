package k8s

// The check a rule's save and preview make of its store and its expression: one instant query as the person saving, by
// the same store choice and the same reading of the answer as the engine's.

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"time"

	authorizationv1 "k8s.io/api/authorization/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// ErrRuleEngineAccess: the cluster answered that the engine's group may not read the store a rule names.
var ErrRuleEngineAccess = errors.New("the alert engine may not read this cluster's metrics store: give the group kubeast:alert-engine get on its services/proxy")

// WarnEngineAccessUnchecked: the person saving could not ask whether the engine may read the store.
const WarnEngineAccessUnchecked = "engine_access_unchecked"

// RuleCheck is what the check of a rule found.
type RuleCheck struct {
	// StoreName is the store the rule is saved with: the default one by its name, "" on a cluster with one store
	StoreName string
	Series    int
	Warnings  []string
}

// ruleStoreName is the name a rule that names store is saved with, so a later change of the default does not move it.
func (b *clientBundle) ruleStoreName(store string) (string, error) {
	if b.storesUnlisted {
		return "", ErrStoresUnreadable
	}
	if store != "" && store != cluster.InstallStoreName {
		return store, nil
	}
	for _, s := range b.promStores {
		if s.Default {
			return s.Name, nil
		}
	}
	return "", nil
}

// CheckRule runs expr once against ctx's cluster as the caller of ctx.
func (s *Service) CheckRule(ctx context.Context, store, expr string) (RuleCheck, error) {
	var out RuleCheck
	b, err := s.ForCtx(ctx)
	if err != nil {
		return out, err
	}
	out.StoreName, err = b.ruleStoreName(store)
	if err != nil {
		return out, err
	}
	ctx, b, src, err := s.ruleSource(ctx, b, out.StoreName)
	if err != nil {
		return out, err
	}
	if src.ext != nil && src.ext.labelValue != "" {
		if err := alertrules.CheckOtherCluster(expr, alertrules.ClusterScope{Label: src.ext.clusterLabelName(), Value: src.ext.labelValue}); err != nil {
			return out, fmt.Errorf("%w: %v", ErrEngineOtherCluster, err)
		}
	}
	if err := promExternalRead(ctx, src); err != nil {
		return out, err
	}
	query, err := src.scoped(ctx, expr)
	if err != nil {
		return out, err
	}
	path := "/api/v1/query?query=" + url.QueryEscape(query) + "&time=" + strconv.FormatInt(time.Now().Unix(), 10) + enginePartialParams
	readCtx, cancel := context.WithTimeout(ctx, engineReadLimit)
	defer cancel()
	body, err := s.engineRead(withPromKind(readCtx, src), b, src, path)
	if err != nil {
		return out, err
	}
	defer body.Close()
	series, _, err := readRuleAnswer(body, EngineQueryMaxSeries)
	if err != nil {
		return out, err
	}
	out.Series = len(series)
	// an external store is read with Kubeast's credentials, so there is no access of the engine to ask about
	if src.proxy == nil {
		return out, nil
	}
	review, err := b.clientset.AuthorizationV1().SubjectAccessReviews().Create(ctx, &authorizationv1.SubjectAccessReview{
		Spec: authorizationv1.SubjectAccessReviewSpec{
			User:   auth.UserAlertEngine,
			Groups: []string{auth.GroupAlertEngine},
			ResourceAttributes: &authorizationv1.ResourceAttributes{
				Namespace:   src.proxy.Namespace,
				Verb:        "get",
				Resource:    "services",
				Subresource: "proxy",
				Name:        fmt.Sprintf("%s:%d", src.proxy.Name, src.proxy.Port),
			},
		},
	}, metav1.CreateOptions{})
	switch {
	case err != nil:
		out.Warnings = append(out.Warnings, WarnEngineAccessUnchecked)
	case !review.Status.Allowed:
		return out, ErrRuleEngineAccess
	}
	return out, nil
}
