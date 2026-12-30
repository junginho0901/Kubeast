package handler

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"

	authorizationv1 "k8s.io/api/authorization/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

var (
	prometheusRulesResource = schema.GroupVersionResource{Group: "monitoring.coreos.com", Version: "v1", Resource: "prometheusrules"}
	prometheusesResource    = schema.GroupVersionResource{Group: "monitoring.coreos.com", Version: "v1", Resource: "prometheuses"}
)

const (
	// a list stops at this many pages or bytes of objects, and says it was cut
	ruleObjectPage  = 50
	ruleObjectPages = 10
	ruleObjectBytes = 16 << 20
	prometheusMost  = 20
)

// the Prometheus objects are judged all together or not at all
var errMorePrometheuses = errors.New("more Prometheus objects than are read")

type alertingSettings interface {
	GetAlerting(ctx context.Context, id cluster.ID) (cluster.Alerting, error)
}

// SetAlertingSettings gives the handler where a cluster's write targets are kept (alerting.mode b).
func (h *Handler) SetAlertingSettings(s alertingSettings) { h.alertingSettings = s }

// alertingTarget is what the rule routes ask of the cluster, each as the person of ctx.
type alertingTarget interface {
	RuleObjects(ctx context.Context) (objects []unstructured.Unstructured, truncated bool, err error)
	RuleObject(ctx context.Context, namespace, name string) (*unstructured.Unstructured, error)
	Prometheuses(ctx context.Context) ([]unstructured.Unstructured, error)
	NamespaceLabels(ctx context.Context, name string) (map[string]string, error)
	// DryRun creates obj, or updates it when it names a resourceVersion, without saving.
	DryRun(ctx context.Context, obj *unstructured.Unstructured) error
	// Save is DryRun that keeps what it sends, and answers the stored object.
	Save(ctx context.Context, obj *unstructured.Unstructured) (*unstructured.Unstructured, error)
	// Delete removes obj only as it was read: same uid and resourceVersion.
	Delete(ctx context.Context, obj *unstructured.Unstructured) error
	MayWrite(ctx context.Context, namespace, name, verb string) (bool, error)
	// States is the alerting rules of the cluster's metrics store.
	States(ctx context.Context) (k8s.PromRuleList, error)
}

type serviceAlertingTarget struct{ svc *k8s.Service }

func (h *Handler) ruleTarget() alertingTarget {
	if h.alertingTarget != nil {
		return h.alertingTarget
	}
	return serviceAlertingTarget{h.svc}
}

func (t serviceAlertingTarget) RuleObjects(ctx context.Context) ([]unstructured.Unstructured, bool, error) {
	return t.objects(ctx, prometheusRulesResource)
}

func (t serviceAlertingTarget) objects(ctx context.Context, resource schema.GroupVersionResource) ([]unstructured.Unstructured, bool, error) {
	client, err := t.svc.DynamicFor(ctx)
	if err != nil {
		return nil, false, err
	}
	return ruleObjectPagesOf(func(o metav1.ListOptions) (*unstructured.UnstructuredList, error) {
		return client.Resource(resource).List(ctx, o)
	})
}

// ruleObjectPagesOf reads list a page at a time up to the caps of objects; truncated says more remain.
func ruleObjectPagesOf(list func(metav1.ListOptions) (*unstructured.UnstructuredList, error)) ([]unstructured.Unstructured, bool, error) {
	var out []unstructured.Unstructured
	opts, size := metav1.ListOptions{Limit: ruleObjectPage}, 0
	for page := 1; ; page++ {
		list, err := list(opts)
		if err != nil {
			// only a first page's 404 says the cluster has no such kind
			if page > 1 && apierrors.IsNotFound(err) {
				err = fmt.Errorf("the list ended on a later page: %v", err)
			}
			return nil, false, err
		}
		for i := range list.Items {
			raw, err := list.Items[i].MarshalJSON()
			if err != nil {
				return nil, false, err
			}
			if size += len(raw); size > ruleObjectBytes {
				return out, true, nil
			}
			out = append(out, list.Items[i])
		}
		if opts.Continue = list.GetContinue(); opts.Continue == "" {
			return out, false, nil
		}
		if page == ruleObjectPages {
			return out, true, nil
		}
	}
}

func (t serviceAlertingTarget) RuleObject(ctx context.Context, namespace, name string) (*unstructured.Unstructured, error) {
	client, err := t.svc.DynamicFor(ctx)
	if err != nil {
		return nil, err
	}
	return client.Resource(prometheusRulesResource).Namespace(namespace).Get(ctx, name, metav1.GetOptions{})
}

func (t serviceAlertingTarget) Prometheuses(ctx context.Context) ([]unstructured.Unstructured, error) {
	client, err := t.svc.DynamicFor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := client.Resource(prometheusesResource).List(ctx, metav1.ListOptions{Limit: prometheusMost})
	if err != nil {
		return nil, err
	}
	if list.GetContinue() != "" {
		return nil, errMorePrometheuses
	}
	return list.Items, nil
}

func (t serviceAlertingTarget) NamespaceLabels(ctx context.Context, name string) (map[string]string, error) {
	client, err := t.svc.DynamicFor(ctx)
	if err != nil {
		return nil, err
	}
	ns, err := client.Resource(schema.GroupVersionResource{Version: "v1", Resource: "namespaces"}).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, err
	}
	if labels := ns.GetLabels(); labels != nil {
		return labels, nil
	}
	return map[string]string{}, nil
}

func (t serviceAlertingTarget) DryRun(ctx context.Context, obj *unstructured.Unstructured) error {
	client, err := t.svc.DynamicFor(ctx)
	if err != nil {
		return err
	}
	rules := client.Resource(prometheusRulesResource).Namespace(obj.GetNamespace())
	dry := []string{metav1.DryRunAll}
	if obj.GetResourceVersion() == "" {
		_, err = rules.Create(ctx, obj, metav1.CreateOptions{DryRun: dry})
	} else {
		_, err = rules.Update(ctx, obj, metav1.UpdateOptions{DryRun: dry})
	}
	return err
}

func (t serviceAlertingTarget) Save(ctx context.Context, obj *unstructured.Unstructured) (*unstructured.Unstructured, error) {
	client, err := t.svc.DynamicFor(ctx)
	if err != nil {
		return nil, err
	}
	rules := client.Resource(prometheusRulesResource).Namespace(obj.GetNamespace())
	if obj.GetResourceVersion() == "" {
		return rules.Create(ctx, obj, metav1.CreateOptions{})
	}
	return rules.Update(ctx, obj, metav1.UpdateOptions{})
}

func (t serviceAlertingTarget) Delete(ctx context.Context, obj *unstructured.Unstructured) error {
	client, err := t.svc.DynamicFor(ctx)
	if err != nil {
		return err
	}
	uid, version := obj.GetUID(), obj.GetResourceVersion()
	return client.Resource(prometheusRulesResource).Namespace(obj.GetNamespace()).Delete(ctx, obj.GetName(),
		metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &uid, ResourceVersion: &version}})
}

func (t serviceAlertingTarget) MayWrite(ctx context.Context, namespace, name, verb string) (bool, error) {
	reviews, err := t.svc.ReviewsFor(ctx)
	if err != nil {
		return false, err
	}
	attrs := &authorizationv1.ResourceAttributes{Group: prometheusRulesResource.Group, Resource: prometheusRulesResource.Resource,
		Namespace: namespace, Verb: verb}
	if verb != "create" {
		attrs.Name = name
	}
	review, err := reviews.Create(ctx, &authorizationv1.SelfSubjectAccessReview{
		Spec: authorizationv1.SelfSubjectAccessReviewSpec{ResourceAttributes: attrs}}, metav1.CreateOptions{})
	if err != nil {
		return false, err
	}
	return review.Status.Allowed, nil
}

func (t serviceAlertingTarget) States(ctx context.Context) (k8s.PromRuleList, error) {
	return t.svc.PrometheusRules(ctx, "alert", "")
}

// requireWholeCluster refuses a grant limited to namespaces: a rule reads every namespace of its cluster.
func (h *Handler) requireWholeCluster(r *http.Request, perm string) error {
	payload, _ := auth.FromContext(r.Context())
	id, _ := cluster.FromContext(r.Context())
	if len(payload.Namespaces[string(id)]) > 0 {
		return h.denied(r, perm, errors.New("forbidden: alert rules need a grant of the whole cluster"))
	}
	return nil
}

// alertingGate asks for perm and for a grant of the whole cluster: a rule reads every namespace of it. It answers the
// cluster's id and settings, or has answered the refusal.
func (h *Handler) alertingGate(w http.ResponseWriter, r *http.Request, perm string) (cluster.ID, cluster.Alerting, bool) {
	if _, ok := auth.FromContext(r.Context()); !ok {
		response.Error(w, http.StatusUnauthorized, "unauthorized")
		return "", cluster.Alerting{}, false
	}
	if err := h.requirePermissionForCluster(r, perm); err != nil {
		h.handleError(w, err)
		return "", cluster.Alerting{}, false
	}
	id, _ := cluster.FromContext(r.Context())
	if err := h.requireWholeCluster(r, perm); err != nil {
		h.handleError(w, err)
		return "", cluster.Alerting{}, false
	}
	if h.alertingSettings == nil {
		return id, cluster.DefaultAlerting(id), true
	}
	settings, err := h.alertingSettings.GetAlerting(r.Context(), id)
	if err != nil {
		response.InternalError(w, r, err)
		return "", cluster.Alerting{}, false
	}
	return id, settings, true
}

// alertingFeature is features.alerting: the mode, and in mode b where the requested cluster's rules and receivers are
// written, with the defaults saved for it. Only that cluster is named; settings that cannot be read leave "clusters" out.
func (h *Handler) alertingFeature(ctx context.Context, mode string) map[string]any {
	out := map[string]any{"mode": mode}
	id, ok := cluster.FromContext(ctx)
	if mode != "b" || !ok || h.alertingSettings == nil {
		return out
	}
	a, err := h.alertingSettings.GetAlerting(ctx, id)
	if err != nil {
		slog.Warn("alerting settings not read for the features answer", "cluster", id, "error", err)
		return out
	}
	out["clusters"] = map[string]any{string(id): map[string]any{
		"writeTarget": a.WriteTarget, "amTarget": a.AMTarget, "prAvailable": false,
		"ruleDefaults": map[string]string{"namespace": a.RuleNamespace, "labelKey": a.RuleLabelKey, "labelValue": a.RuleLabelValue},
	}}
	return out
}
