package handler

// PUT and DELETE of the rule objects, with the direct target. The write is the person's own. Every refusal and failure
// past the permission leaves a row (a 500 before the write leaves none), which holds no value that was refused. An object Argo CD manages is GitopsGuard's to
// refuse, as for every other write; one Flux applies is refused here.

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/util/validation"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alerting"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

const (
	auditRuleApply  = "alert.rule.apply"
	auditRuleDelete = "alert.rule.delete"
)

// duplicateListTimeout is the part of a save's time the other objects' names may take.
var duplicateListTimeout = 8 * time.Second

// ruleWrite is one PUT or DELETE: what its audit row says, and how it is refused.
type ruleWrite struct {
	h               *Handler
	w               http.ResponseWriter
	r               *http.Request
	action          string
	kind            string   // the row's target type
	secrets         []string // values that no answer may hold
	tail            string   // added to a refusal: what the write may have left behind
	namespace, name string   // empty when the path's is not a name: a refused value goes in no row
	after           map[string]any
}

func (h *Handler) newRuleWrite(w http.ResponseWriter, r *http.Request, action string) *ruleWrite {
	return &ruleWrite{h: h, w: w, r: r, action: action, kind: "prometheusrule", namespace: chi.URLParam(r, "namespace"), name: chi.URLParam(r, "name"),
		after: map[string]any{}}
}

func (s *ruleWrite) row(err error) {
	id := ""
	if len(validation.IsDNS1123Label(s.namespace)) == 0 && len(validation.IsDNS1123Subdomain(s.name)) == 0 {
		id = s.namespace + "/" + s.name
	}
	namespace := s.namespace
	if id == "" {
		namespace = ""
	}
	_ = s.h.recordAuditAfterClose(s.r, s.action, s.kind, id, namespace, err, nil, audit.MustJSON(s.after))
}

// refuse answers detail with the reason's code, and records the code.
func (s *ruleWrite) refuse(status int, reason, detail string) {
	s.row(errors.New(reason))
	for _, value := range s.secrets {
		detail = strings.ReplaceAll(detail, value, "***")
	}
	detail += s.tail
	response.JSON(s.w, status, map[string]string{"detail": detail, "reason": reason})
}

// unanswered says err leaves it unknown whether the write was stored: no answer, or a server's error (5xx), which a
// write that was stored can end in too.
func unanswered(err error) bool {
	var api apierrors.APIStatus
	return !errors.As(err, &api) || api.Status().Code >= http.StatusInternalServerError
}

// sent answers what became of a write that failed. One the API server did not answer may have been stored.
func (s *ruleWrite) sent(err error, listed bool) {
	if unanswered(err) {
		s.refuse(http.StatusGatewayTimeout, "unanswered",
			"the cluster did not answer in time; the write may have been made: read the list again")
		return
	}
	s.cluster(err, listed)
}

// cluster answers what the cluster refused; the row holds the code alone.
func (s *ruleWrite) cluster(err error, listed bool) {
	status, detail := clusterRefusal(err, listed, "write")
	reason := "cluster_error"
	switch {
	case apierrors.IsForbidden(err):
		reason = "forbidden"
	case apierrors.IsAlreadyExists(err):
		reason = "exists"
	case apierrors.IsConflict(err):
		reason = "conflict"
	case apierrors.IsNotFound(err):
		reason = "not_found"
		if s.action == auditRuleDelete {
			status = http.StatusNotFound
		}
	case apierrors.IsInvalid(err), apierrors.IsBadRequest(err):
		reason = "invalid"
	}
	s.refuse(status, reason, detail)
}

// open asks what both writes ask first: the permission on the whole cluster, and the direct target.
func (s *ruleWrite) open() (cluster.ID, bool) {
	id, settings, ok := s.h.alertingGate(s.w, s.r, permAlertRuleWrite)
	if !ok {
		return "", false
	}
	if settings.WriteTarget != cluster.WriteTargetDirect {
		s.refuse(http.StatusConflict, "write_target", "this cluster's alert rules are not written directly (write target "+settings.WriteTarget+")")
		return "", false
	}
	return id, true
}

// editable is the object a write may change: Kubeast's own, not applied by Flux, holding only what an input holds, and
// as the caller read it.
func (s *ruleWrite) editable(existing *unstructured.Unstructured, resourceVersion string) bool {
	_, unsupported := alerting.Read(existing, "")
	switch {
	case existing.GetLabels()[alerting.ManagedByLabel] != alerting.ManagedByKubeast:
		s.refuse(http.StatusConflict, "not_managed", "this object was not made by Kubeast; change it where it came from")
	case alerting.Flux(existing):
		s.refuse(http.StatusConflict, "gitops_managed", "managed by Flux; change it in Git")
	case unsupported != "":
		s.refuse(http.StatusConflict, "unsupported_fields", "this object holds "+unsupported+", which is not edited here; change it where it was written")
	case existing.GetResourceVersion() != resourceVersion:
		s.refuse(http.StatusConflict, "conflict", "the object was changed by someone else; read it again")
	default:
		return true
	}
	return false
}

// PutClusterAlertRule handles PUT /api/v1/alerting/rules/{namespace}/{name}: an empty resourceVersion creates the
// object, any other updates it.
func (h *Handler) PutClusterAlertRule(w http.ResponseWriter, r *http.Request) {
	s := h.newRuleWrite(w, r, auditRuleApply)
	id, ok := s.open()
	if !ok {
		return
	}
	in, _, ok := h.ruleInput(w, r, id, func(fields ...string) {
		for _, f := range fields {
			s.after[f] = "refused"
		}
		s.row(errors.New("invalid"))
	}, s.namespace, s.name)
	if !ok {
		return
	}
	op := "create"
	if in.ResourceVersion != "" {
		op = "update"
	}
	alerts := []string{}
	for _, rule := range in.Rules {
		alerts = append(alerts, rule.Alert)
	}
	s.after = map[string]any{"alerts": alerts, "rules": len(in.Rules), "source": in.Source, "rule_keys": in.RuleKeys, "target": "cr", "op": op}

	release, ok := alertingSlot(w, id)
	if !ok {
		s.row(errors.New("busy"))
		return
	}
	defer release()
	// a browser that leaves does not cut the write, so the row says what became of it
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), alertingTimeout)
	defer cancel()
	target := h.ruleTarget()

	var existing *unstructured.Unstructured
	if op == "update" {
		got, err := target.RuleObject(ctx, in.Namespace, in.Name)
		switch {
		case apierrors.IsNotFound(err):
			s.refuse(http.StatusConflict, "conflict", "the object is not there anymore; read the list again")
			return
		case err != nil:
			s.cluster(err, false)
			return
		}
		if !s.editable(got, in.ResourceVersion) {
			return
		}
		existing = got
	}

	// the list has its own time, so a slow one leaves the save its own
	listCtx, listDone := context.WithTimeout(ctx, duplicateListTimeout)
	objects, truncated, err := target.RuleObjects(listCtx)
	listDone()
	warnings, listed := []string{}, err == nil
	if apierrors.IsNotFound(err) {
		s.refuse(http.StatusBadRequest, "no_prometheusrule_crd", "this cluster has no PrometheusRule kind")
		return
	}
	if !in.ConfirmDuplicate {
		if listed {
			taken := alerting.AlertNames(objects, in.Namespace, in.Name)
			for _, rule := range in.Rules {
				if taken[rule.Alert] {
					s.refuse(http.StatusConflict, "duplicate_alertname", "another rule is already named "+rule.Alert)
					return
				}
			}
		}
		if !listed || truncated {
			warnings = append(warnings, "duplicates_unchecked")
		}
	}

	payload, _ := auth.FromContext(r.Context())
	obj, err := alerting.Saved(in, string(id), payload.UserID, existing)
	if err != nil {
		s.row(errors.New("render"))
		response.InternalError(w, r, err)
		return
	}
	saved, err := target.Save(ctx, obj)
	if err != nil {
		s.sent(err, listed)
		return
	}
	s.row(nil)

	loaded := "pending"
	if states, err := target.States(ctx); err == nil && states.Read {
		loaded = alerting.Loaded(in, states.Rules)
	}
	status := http.StatusOK
	if op == "create" {
		status = http.StatusCreated
	}
	response.JSON(w, status, map[string]any{"namespace": in.Namespace, "name": in.Name,
		"resourceVersion": saved.GetResourceVersion(), "loaded": loaded, "warnings": warnings})
}

// DeleteClusterAlertRule handles DELETE /api/v1/alerting/rules/{namespace}/{name}?resourceVersion=.
func (h *Handler) DeleteClusterAlertRule(w http.ResponseWriter, r *http.Request) {
	s := h.newRuleWrite(w, r, auditRuleDelete)
	id, ok := s.open()
	if !ok {
		return
	}
	version := r.URL.Query().Get("resourceVersion")
	for field, bad := range map[string]bool{
		"namespace":       len(validation.IsDNS1123Label(s.namespace)) > 0,
		"name":            len(validation.IsDNS1123Subdomain(s.name)) > 0,
		"resourceVersion": version == "",
	} {
		if bad {
			s.after[field] = "refused"
		}
	}
	if len(s.after) > 0 {
		s.refuse(http.StatusBadRequest, "invalid", "a namespace, an object name and its resourceVersion are needed")
		return
	}
	s.after = map[string]any{"target": "cr"}

	release, ok := alertingSlot(w, id)
	if !ok {
		s.row(errors.New("busy"))
		return
	}
	defer release()
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), alertingTimeout)
	defer cancel()
	target := h.ruleTarget()

	existing, err := target.RuleObject(ctx, s.namespace, s.name)
	switch {
	case apierrors.IsNotFound(err):
		s.refuse(http.StatusNotFound, "not_found", "no such PrometheusRule")
		return
	case err != nil:
		s.cluster(err, false)
		return
	}
	if !s.editable(existing, version) {
		return
	}
	was, _ := alerting.Read(existing, "")
	names := []string{}
	for _, rule := range was.Rules {
		names = append(names, rule.Alert)
	}
	s.after["alerts"], s.after["rules"] = names, len(names)
	if err := target.Delete(ctx, existing); err != nil {
		s.sent(err, false)
		return
	}
	s.row(nil)
	response.JSON(w, http.StatusOK, map[string]string{"namespace": s.namespace, "name": s.name})
}
