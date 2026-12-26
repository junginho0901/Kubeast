package k8s

// The check a rule's save and preview make of its store and its expression: one instant query as the person saving, by
// the same store choice and the same reading of the answer as the engine's.

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/prometheus/prometheus/promql/parser"
	authorizationv1 "k8s.io/api/authorization/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/promscope"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// ErrRuleEngineAccess: the cluster answered that the engine's group may not read the store a rule names.
var ErrRuleEngineAccess = errors.New("the alert engine may not read this cluster's metrics store: give the group kubeast:alert-engine get on its services/proxy")

// WarnEngineAccessUnchecked: the person saving could not ask whether the engine may read the store.
const WarnEngineAccessUnchecked = "engine_access_unchecked"

const (
	// warnNoMatch is followed by a selector of the expression that matches nothing now.
	warnNoMatch = "no_match:"
	// warnNoSeries: the expression gave nothing, and whether its metrics are there could not be asked.
	warnNoSeries = "no_series"
	// labelSelector names, on an answer of absent(), the selector it is of.
	labelSelector = "kubeast_selector"
	// absentLimit is what the second question of a check may take of the check's time.
	absentLimit = 3 * time.Second
)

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
	series, err := s.ruleAnswer(ctx, b, src, expr, engineReadLimit)
	if err != nil {
		return out, err
	}
	out.Series = len(series)
	if len(series) == 0 {
		out.Warnings = s.unmatched(ctx, b, src, expr)
	}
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

// ruleAnswer is what the store gives for expr now, as the engine would read it.
func (s *Service) ruleAnswer(ctx context.Context, b *clientBundle, src *promSource, expr string, limit time.Duration) ([]PrometheusInstantSeries, error) {
	query, err := src.scoped(ctx, expr)
	if err != nil {
		return nil, err
	}
	path := "/api/v1/query?query=" + url.QueryEscape(query) + "&time=" + strconv.FormatInt(time.Now().Unix(), 10) + enginePartialParams
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	body, err := s.engineRead(withPromKind(ctx, src), b, src, path)
	if err != nil {
		return nil, err
	}
	defer body.Close()
	series, _, err := readRuleAnswer(body, EngineQueryMaxSeries)
	return series, err
}

// unmatched warns of the selectors of expr that match nothing now, for an expression that gave nothing: a condition that
// is not met does that, and so does a metric name that does not exist. It asks the store once.
func (s *Service) unmatched(ctx context.Context, b *clientBundle, src *promSource, expr string) []string {
	query, selectors := absentQuery(expr)
	if query == "" {
		return nil
	}
	gone, err := s.ruleAnswer(ctx, b, src, query, absentLimit)
	if err != nil {
		return []string{warnNoSeries}
	}
	var out []string
	for i, selector := range selectors {
		if slices.ContainsFunc(gone, func(one PrometheusInstantSeries) bool { return one.Metric[labelSelector] == strconv.Itoa(i) }) {
			out = append(out, warnNoMatch+selector)
		}
	}
	return out
}

// absentQuery gives one series for each selector of expr that matches nothing, labelled with its place in selectors.
func absentQuery(expr string) (query string, selectors []string) {
	parsed, err := promscope.Parser.ParseExpr(expr)
	if err != nil {
		return "", nil
	}
	var asked []string
	parser.Inspect(parsed, func(node parser.Node, path []parser.Node) error {
		absent := "absent"
		switch node.(type) {
		case *parser.MatrixSelector:
			absent = "absent_over_time"
		case *parser.VectorSelector:
			if len(path) > 0 {
				if _, ranged := path[len(path)-1].(*parser.MatrixSelector); ranged {
					return nil
				}
			}
		default:
			return nil
		}
		if text := node.String(); !slices.Contains(selectors, text) {
			asked = append(asked, fmt.Sprintf(`label_replace(%s(%s), %q, "%d", "", "")`, absent, text, labelSelector, len(selectors)))
			selectors = append(selectors, text)
		}
		return nil
	})
	return strings.Join(asked, " or "), selectors
}
