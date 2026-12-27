package handler

// The PrometheusRule objects of the request's cluster (alerting.mode b), under /api/v1/alerting/. The engine's rules of
// mode c are alerting_rules.go. Every read of the cluster is the person's own, and an answer holds no words of a refusal
// the cluster wrote unless the person could list the rule objects of the whole cluster.

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/util/validation"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alerting"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

const (
	alertingBodyMost = 64 << 10
	alertingTimeout  = 20 * time.Second
)

// The places of the requests that read clusters at once in one process, at most half of them one cluster's, so a slow
// cluster leaves the others some. One list holds up to 16 MiB of rule objects before they are decoded, 64 MiB of text
// for the four; the store's rules answer of a list takes its turn in the console's read room (routes.RegisterAlertingCR).
const (
	alertingPlaces        = 4
	alertingClusterPlaces = alertingPlaces / 2
)

var alertingSlots struct {
	sync.Mutex
	all int
	of  map[cluster.ID]int
}

func alertingSlot(w http.ResponseWriter, id cluster.ID) (release func(), ok bool) {
	alertingSlots.Lock()
	defer alertingSlots.Unlock()
	if alertingSlots.all >= alertingPlaces || alertingSlots.of[id] >= alertingClusterPlaces {
		w.Header().Set("Retry-After", retryAfterBusy)
		response.Error(w, http.StatusTooManyRequests, "too many rule reads at once; try again")
		return nil, false
	}
	if alertingSlots.of == nil {
		alertingSlots.of = map[cluster.ID]int{}
	}
	alertingSlots.all++
	alertingSlots.of[id]++
	return func() {
		alertingSlots.Lock()
		defer alertingSlots.Unlock()
		alertingSlots.all--
		alertingSlots.of[id]--
	}, true
}

type ruleWarning struct {
	Code   string `json:"code"`
	Detail string `json:"detail,omitempty"`
}

// ListClusterAlertRules handles GET /api/v1/alerting/rules.
func (h *Handler) ListClusterAlertRules(w http.ResponseWriter, r *http.Request) {
	id, settings, ok := h.alertingGate(w, r, permAlertEngineRead)
	if !ok {
		return
	}
	release, ok := alertingSlot(w, id)
	if !ok {
		return
	}
	defer release()
	ctx, cancel := context.WithTimeout(r.Context(), alertingTimeout)
	defer cancel()
	target := h.ruleTarget()

	warnings := []string{}
	objects, truncated, err := target.RuleObjects(ctx)
	switch {
	case apierrors.IsNotFound(err):
		warnings = append(warnings, "no_prometheusrule_crd")
	case apierrors.IsForbidden(err):
		response.Error(w, http.StatusForbidden, "forbidden: you may not list PrometheusRules in this cluster")
		return
	case err != nil:
		response.Error(w, http.StatusBadGateway, "the cluster did not answer the PrometheusRule list")
		return
	}
	states, err := target.States(ctx)
	switch {
	case err != nil:
		states.Read = false
		warnings = append(warnings, "state_unknown")
	case !states.Read:
		warnings = append(warnings, "no_metrics_store")
	}
	rows, cut := alerting.List(objects, states.Rules, states.Read, states.Shared, h.cfg.Gitops, settings.WriteTarget, string(id))
	proms, err := target.Prometheuses(ctx)
	if err != nil {
		proms = nil
	}
	defaults := alerting.DefaultsOf(proms, settings)
	if !defaults.Detected {
		warnings = append(warnings, "selector_unknown")
	}
	response.JSON(w, http.StatusOK, map[string]any{"writeTarget": settings.WriteTarget, "defaults": defaults,
		"rules": rows, "shared": states.Shared, "truncated": truncated || cut, "warnings": warnings})
}

// GetClusterAlertRule handles GET /api/v1/alerting/rules/{namespace}/{name}: one object as the input that would write it
// again, for the window that edits it.
func (h *Handler) GetClusterAlertRule(w http.ResponseWriter, r *http.Request) {
	id, settings, ok := h.alertingGate(w, r, permAlertEngineRead)
	if !ok {
		return
	}
	namespace, name := chi.URLParam(r, "namespace"), chi.URLParam(r, "name")
	if len(validation.IsDNS1123Label(namespace)) > 0 || len(validation.IsDNS1123Subdomain(name)) > 0 {
		response.Error(w, http.StatusBadRequest, "not a namespace and an object name")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), alertingTimeout)
	defer cancel()
	obj, err := h.ruleTarget().RuleObject(ctx, namespace, name)
	switch {
	case apierrors.IsNotFound(err):
		response.Error(w, http.StatusNotFound, "no such PrometheusRule")
		return
	case apierrors.IsForbidden(err):
		response.Error(w, http.StatusForbidden, "forbidden: you may not read this PrometheusRule")
		return
	case err != nil:
		response.Error(w, http.StatusBadGateway, "the cluster did not answer the PrometheusRule")
		return
	}
	origin, tracked := alerting.Origin(obj, h.cfg.Gitops)
	editable, _ := alerting.Editable(obj, tracked, settings.WriteTarget, string(id))
	input, unsupported := alerting.Read(obj, h.cfg.Gitops.InstanceLabel)
	response.JSON(w, http.StatusOK, map[string]any{"input": input, "origin": origin, "editable": editable, "unsupported": unsupported})
}

// ruleInput reads and checks the body of a rule, and renders it; it has answered when ok is false. A write hands refused,
// which takes the names of the fields that were refused, and the namespace and name of its path, which the body repeats.
func (h *Handler) ruleInput(w http.ResponseWriter, r *http.Request, id cluster.ID, refused func(fields ...string), path ...string) (alerting.Input, []byte, bool) {
	var req alerting.Input
	if err := jsonbody.Decode(http.MaxBytesReader(w, r.Body, alertingBodyMost), &req); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			response.Error(w, http.StatusRequestEntityTooLarge, "request body too large")
		} else {
			response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
		}
		if refused != nil {
			refused("body")
		}
		return req, nil, false
	}
	in, problems := alerting.Normalize(req, h.cfg.Gitops.InstanceLabel)
	if len(path) == 2 {
		for i, got := range []string{in.Namespace, in.Name} {
			if got != path[i] {
				field := []string{"namespace", "name"}[i]
				problems = append(problems, alerting.Problem{Field: field, Code: "path_mismatch", Detail: "not the one of the address"})
			}
		}
	}
	if len(problems) > 0 {
		if refused != nil {
			var fields []string
			for _, p := range problems {
				fields = append(fields, p.Field)
			}
			refused(fields...)
		}
		response.JSON(w, http.StatusBadRequest, map[string]any{"ok": false, "problems": problems,
			"detail": problems[0].Field + ": " + problems[0].Detail})
		return in, nil, false
	}
	raw, err := alerting.Render(in, string(id))
	if err != nil {
		response.InternalError(w, r, err)
		return in, nil, false
	}
	return in, raw, true
}

// ExportClusterAlertRule handles POST /api/v1/alerting/rules/export: the YAML, whatever the write target; nothing of the
// cluster is read or written.
func (h *Handler) ExportClusterAlertRule(w http.ResponseWriter, r *http.Request) {
	id, _, ok := h.alertingGate(w, r, permAlertRuleWrite)
	if !ok {
		return
	}
	_, raw, ok := h.ruleInput(w, r, id, nil)
	if !ok {
		return
	}
	w.Header().Set("Content-Type", "application/yaml; charset=utf-8")
	_, _ = w.Write(raw)
}

// CheckClusterAlertRule handles POST /api/v1/alerting/rules/check: the YAML and what would keep it from working. With
// the direct target the cluster is asked with a dry run; otherwise whether the person may write the object.
func (h *Handler) CheckClusterAlertRule(w http.ResponseWriter, r *http.Request) {
	id, settings, ok := h.alertingGate(w, r, permAlertRuleWrite)
	if !ok {
		return
	}
	in, raw, ok := h.ruleInput(w, r, id, nil)
	if !ok {
		return
	}
	release, ok := alertingSlot(w, id)
	if !ok {
		return
	}
	defer release()
	ctx, cancel := context.WithTimeout(r.Context(), alertingTimeout)
	defer cancel()
	target := h.ruleTarget()

	warnings := []ruleWarning{}
	warn := func(code, detail string) { warnings = append(warnings, ruleWarning{code, detail}) }

	objects, truncated, err := target.RuleObjects(ctx)
	listed, noCRD := err == nil, apierrors.IsNotFound(err)
	switch {
	case noCRD:
		warn("no_prometheusrule_crd", "")
	case err != nil:
		warn("duplicates_unchecked", "")
	default:
		taken := alerting.AlertNames(objects, in.Namespace, in.Name)
		for _, rule := range in.Rules {
			if taken[rule.Alert] {
				warn("duplicate_alertname", rule.Alert)
			}
		}
		if truncated {
			warn("duplicates_unchecked", "")
		}
	}

	verb := "create"
	existing, err := target.RuleObject(ctx, in.Namespace, in.Name)
	switch {
	case err == nil:
		verb = "update"
		if _, tracked := alerting.Origin(existing, h.cfg.Gitops); tracked {
			warn("tracked_by_gitops", "")
		}
		if existing.GetLabels()[alerting.ManagedByLabel] != alerting.ManagedByKubeast {
			warn("not_managed", "")
		} else if _, unsupported := alerting.Read(existing, ""); unsupported != "" {
			warn("unsupported_fields", unsupported)
		}
	case !apierrors.IsNotFound(err):
		warn("object_unchecked", "")
	}

	object, err := alerting.Object(in, string(id))
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	obj := &unstructured.Unstructured{Object: object}
	if proms, err := target.Prometheuses(ctx); err != nil {
		warn("selector_unknown", "")
	} else if len(proms) > 0 {
		namespaceLabels, lerr := target.NamespaceLabels(ctx, in.Namespace)
		if lerr != nil { // the one label every Namespace has
			namespaceLabels = map[string]string{"kubernetes.io/metadata.name": in.Namespace}
		}
		switch selected, watched := alerting.Watched(proms, in.Namespace, obj.GetLabels(), namespaceLabels); {
		case !selected:
			warn("selector_mismatch", "")
		case !watched && lerr != nil: // whether its namespace is watched depends on the labels that were not read
			warn("selector_unknown", "")
		case !watched:
			warn("namespace_not_watched", "")
		}
	}

	switch {
	case noCRD:
		// there is nothing to ask a dry run of
	case settings.WriteTarget == cluster.WriteTargetDirect:
		obj.SetResourceVersion(in.ResourceVersion)
		if err := target.DryRun(ctx, obj); err != nil {
			status, detail := clusterRefusal(err, listed, "dry run")
			response.Error(w, status, detail)
			return
		}
	default:
		switch allowed, err := target.MayWrite(ctx, in.Namespace, in.Name, verb); {
		case err != nil:
			warn("rbac_unknown", "")
		case !allowed:
			warn("rbac_denied", verb)
		}
	}
	response.JSON(w, http.StatusOK, map[string]any{"ok": true, "yaml": string(raw), "problems": []alerting.Problem{}, "warnings": warnings})
}

// clusterRefusal answers what the cluster refused. Its own words may name other objects, so they are passed on only to
// someone who listed the rule objects of the whole cluster.
func clusterRefusal(err error, listed bool, what string) (int, string) {
	status, detail := http.StatusBadGateway, "the cluster did not take the "+what
	switch {
	case apierrors.IsForbidden(err):
		status, detail = http.StatusForbidden, "forbidden: the cluster refuses this write"
	case apierrors.IsAlreadyExists(err):
		status, detail = http.StatusConflict, "an object of this name is already there"
	case apierrors.IsConflict(err):
		status, detail = http.StatusConflict, "the object was changed by someone else; read it again"
	case apierrors.IsInvalid(err), apierrors.IsBadRequest(err):
		status, detail = http.StatusBadRequest, "the cluster refuses the object"
	case apierrors.IsNotFound(err):
		status, detail = http.StatusBadRequest, "the namespace or the object is not there"
	}
	var api apierrors.APIStatus
	if listed && errors.As(err, &api) {
		words := api.Status().Message
		if response.ForeignBody(err) {
			words = response.Answer(words)
		}
		if words != "" {
			if len(words) > 500 {
				words = strings.ToValidUTF8(words[:500], "")
			}
			detail += ": " + words
		}
	}
	return status, detail
}
