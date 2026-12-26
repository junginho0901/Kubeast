package handler

// The AlertmanagerConfig objects of the request's cluster (alerting.mode b), under /api/v1/alerting/receivers. Every call
// of the cluster is the person's own. A receiver's value goes into the Secret kubeast-am-<object> and nowhere else: no
// answer, audit row or log holds it, and of a Secret that is already there the metadata alone is read.

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"slices"
	"time"

	"github.com/go-chi/chi/v5"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/metadata"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alerting"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

const auditReceiverApply = "alert.receiver.apply"

var (
	alertmanagerConfigsResource = schema.GroupVersionResource{Group: "monitoring.coreos.com", Version: "v1alpha1", Resource: "alertmanagerconfigs"}
	alertmanagersResource       = schema.GroupVersionResource{Group: "monitoring.coreos.com", Version: "v1", Resource: "alertmanagers"}
	secretsResource             = schema.GroupVersionResource{Version: "v1", Resource: "secrets"}
)

// receiverTarget is what the receiver routes ask of the cluster, each as the person of ctx.
type receiverTarget interface {
	ReceiverObjects(ctx context.Context) (objects []unstructured.Unstructured, truncated bool, err error)
	ReceiverObject(ctx context.Context, namespace, name string) (*unstructured.Unstructured, error)
	Alertmanagers(ctx context.Context) ([]unstructured.Unstructured, error)
	DryRunReceiver(ctx context.Context, obj *unstructured.Unstructured) error
	SaveReceiver(ctx context.Context, obj *unstructured.Unstructured) (*unstructured.Unstructured, error)
	DeleteReceiver(ctx context.Context, obj *unstructured.Unstructured) error
	// SecretMeta reads no value of the Secret.
	SecretMeta(ctx context.Context, namespace, name string) (*metav1.ObjectMeta, error)
	CreateSecret(ctx context.Context, namespace, name string, values map[string]string) (*metav1.ObjectMeta, error)
	// PatchSecret sets and drops keys of the Secret as it was read, reading none. Without a resourceVersion the uid alone
	// is the condition.
	PatchSecret(ctx context.Context, read *metav1.ObjectMeta, set map[string]string, drop []string) (*metav1.ObjectMeta, error)
	DeleteSecret(ctx context.Context, read *metav1.ObjectMeta) error
	NamespaceLabels(ctx context.Context, name string) (map[string]string, error)
	// MayList says the person may list the objects of the whole cluster.
	MayList(ctx context.Context) bool
}

func (h *Handler) receivers() receiverTarget {
	if h.receiverTarget != nil {
		return h.receiverTarget
	}
	return serviceAlertingTarget{h.svc}
}

func (t serviceAlertingTarget) ReceiverObjects(ctx context.Context) ([]unstructured.Unstructured, bool, error) {
	return t.objects(ctx, alertmanagerConfigsResource)
}

func (t serviceAlertingTarget) ReceiverObject(ctx context.Context, namespace, name string) (*unstructured.Unstructured, error) {
	client, err := t.svc.DynamicFor(ctx)
	if err != nil {
		return nil, err
	}
	return client.Resource(alertmanagerConfigsResource).Namespace(namespace).Get(ctx, name, metav1.GetOptions{})
}

func (t serviceAlertingTarget) Alertmanagers(ctx context.Context) ([]unstructured.Unstructured, error) {
	client, err := t.svc.DynamicFor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := client.Resource(alertmanagersResource).List(ctx, metav1.ListOptions{Limit: prometheusMost})
	if err != nil {
		return nil, err
	}
	if list.GetContinue() != "" {
		return nil, errors.New("more Alertmanager objects than are read")
	}
	return list.Items, nil
}

func (t serviceAlertingTarget) writeReceiver(ctx context.Context, obj *unstructured.Unstructured, dry []string) (*unstructured.Unstructured, error) {
	client, err := t.svc.DynamicFor(ctx)
	if err != nil {
		return nil, err
	}
	objects := client.Resource(alertmanagerConfigsResource).Namespace(obj.GetNamespace())
	// Strict: a field the installed CRD does not know refuses the write instead of being dropped
	if obj.GetResourceVersion() == "" {
		return objects.Create(ctx, obj, metav1.CreateOptions{DryRun: dry, FieldValidation: metav1.FieldValidationStrict})
	}
	return objects.Update(ctx, obj, metav1.UpdateOptions{DryRun: dry, FieldValidation: metav1.FieldValidationStrict})
}

func (t serviceAlertingTarget) DryRunReceiver(ctx context.Context, obj *unstructured.Unstructured) error {
	_, err := t.writeReceiver(ctx, obj, []string{metav1.DryRunAll})
	return err
}

func (t serviceAlertingTarget) SaveReceiver(ctx context.Context, obj *unstructured.Unstructured) (*unstructured.Unstructured, error) {
	return t.writeReceiver(ctx, obj, nil)
}

func (t serviceAlertingTarget) DeleteReceiver(ctx context.Context, obj *unstructured.Unstructured) error {
	client, err := t.svc.DynamicFor(ctx)
	if err != nil {
		return err
	}
	uid, version := obj.GetUID(), obj.GetResourceVersion()
	return client.Resource(alertmanagerConfigsResource).Namespace(obj.GetNamespace()).Delete(ctx, obj.GetName(),
		metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &uid, ResourceVersion: &version}})
}

func (t serviceAlertingTarget) MayList(ctx context.Context) bool {
	client, err := t.svc.DynamicFor(ctx)
	if err != nil {
		return false
	}
	_, err = client.Resource(alertmanagerConfigsResource).List(ctx, metav1.ListOptions{Limit: 1})
	return err == nil
}

// secretMetadata is the Secrets of namespace as the server answers their metadata alone.
func (t serviceAlertingTarget) secretMetadata(ctx context.Context, namespace string) (metadata.ResourceInterface, error) {
	cfg, err := t.svc.RESTConfigFor(ctx)
	if err != nil {
		return nil, err
	}
	client, err := metadata.NewForConfig(cfg)
	if err != nil {
		return nil, err
	}
	return client.Resource(secretsResource).Namespace(namespace), nil
}

func (t serviceAlertingTarget) SecretMeta(ctx context.Context, namespace, name string) (*metav1.ObjectMeta, error) {
	secrets, err := t.secretMetadata(ctx, namespace)
	if err != nil {
		return nil, err
	}
	got, err := secrets.Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, err
	}
	return &got.ObjectMeta, nil
}

func encoded(values map[string]string) map[string]any {
	out := map[string]any{}
	for key, value := range values {
		out[key] = base64.StdEncoding.EncodeToString([]byte(value))
	}
	return out
}

func (t serviceAlertingTarget) CreateSecret(ctx context.Context, namespace, name string, values map[string]string) (*metav1.ObjectMeta, error) {
	client, err := t.svc.DynamicFor(ctx)
	if err != nil {
		return nil, err
	}
	made, err := client.Resource(secretsResource).Namespace(namespace).Create(ctx, &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "v1", "kind": "Secret", "type": string(corev1.SecretTypeOpaque), "data": encoded(values),
		"metadata": map[string]any{"name": name, "namespace": namespace, "labels": map[string]any{alerting.ManagedByLabel: alerting.ManagedByKubeast}},
	}}, metav1.CreateOptions{})
	if err != nil {
		return nil, err
	}
	return &metav1.ObjectMeta{Namespace: namespace, Name: name, UID: made.GetUID(), ResourceVersion: made.GetResourceVersion()}, nil
}

// patchConditions is the server's conditions of a patch: a Secret changed since it was read is not patched, where its
// resourceVersion is given.
func patchConditions(read *metav1.ObjectMeta) map[string]any {
	meta := map[string]any{"uid": read.UID}
	if read.ResourceVersion != "" {
		meta["resourceVersion"] = read.ResourceVersion
	}
	return meta
}

func (t serviceAlertingTarget) PatchSecret(ctx context.Context, read *metav1.ObjectMeta, set map[string]string, drop []string) (*metav1.ObjectMeta, error) {
	secrets, err := t.secretMetadata(ctx, read.Namespace)
	if err != nil {
		return nil, err
	}
	data := encoded(set)
	for _, key := range drop {
		data[key] = nil
	}
	patch, err := json.Marshal(map[string]any{"data": data, "metadata": patchConditions(read)})
	if err != nil {
		return nil, err
	}
	got, err := secrets.Patch(ctx, read.Name, types.MergePatchType, patch, metav1.PatchOptions{})
	if err != nil {
		return nil, err
	}
	return &got.ObjectMeta, nil
}

func (t serviceAlertingTarget) DeleteSecret(ctx context.Context, read *metav1.ObjectMeta) error {
	secrets, err := t.secretMetadata(ctx, read.Namespace)
	if err != nil {
		return err
	}
	return secrets.Delete(ctx, read.Name, metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &read.UID, ResourceVersion: &read.ResourceVersion}})
}

// ListClusterReceivers handles GET /api/v1/alerting/receivers.
func (h *Handler) ListClusterReceivers(w http.ResponseWriter, r *http.Request) {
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
	target := h.receivers()

	warnings := []string{}
	objects, truncated, err := target.ReceiverObjects(ctx)
	switch {
	case apierrors.IsNotFound(err):
		warnings = append(warnings, "no_alertmanagerconfig_crd")
	case apierrors.IsForbidden(err):
		response.Error(w, http.StatusForbidden, "forbidden: you may not list AlertmanagerConfigs in this cluster")
		return
	case err != nil:
		response.Error(w, http.StatusBadGateway, "the cluster did not answer the AlertmanagerConfig list")
		return
	}
	alertmanagers, err := target.Alertmanagers(ctx)
	if err != nil {
		alertmanagers = nil
	}
	strategy, _ := alerting.Strategy(alertmanagers)
	if strategy == alerting.StrategyUnknown {
		warnings = append(warnings, "strategy_unknown")
	}
	rows, cut := alerting.ReceiverList(objects, alertmanagers, h.cfg.Gitops, settings.AMTarget)
	namespace := settings.AMNamespace
	if namespace == "" && len(alertmanagers) == 1 {
		namespace = alertmanagers[0].GetNamespace()
	}
	response.JSON(w, http.StatusOK, map[string]any{"amTarget": settings.AMTarget, "strategy": strategy, "receivers": rows,
		"defaults":  map[string]any{"namespace": namespace, "labels": alerting.ReceiverLabels(alertmanagers)},
		"truncated": truncated || cut, "warnings": warnings})
}

func (h *Handler) newReceiverWrite(w http.ResponseWriter, r *http.Request) *ruleWrite {
	s := h.newRuleWrite(w, r, auditReceiverApply)
	s.kind = "alertmanagerconfig"
	return s
}

// openReceivers asks what both writes ask first: the permission on the whole cluster, and the receivers' target.
func (s *ruleWrite) openReceivers() (cluster.ID, bool) {
	id, settings, ok := s.h.alertingGate(s.w, s.r, permAlertReceiverWrite)
	if !ok {
		return "", false
	}
	if settings.AMTarget != cluster.AMTargetAlertmanagerConfig {
		s.refuse(http.StatusConflict, "write_target", "this cluster's receivers are not written as AlertmanagerConfig objects (target "+settings.AMTarget+")")
		return "", false
	}
	return id, true
}

// editableReceiver is the object a write may change, and the input that made it.
func (s *ruleWrite) editableReceiver(existing *unstructured.Unstructured, resourceVersion string) (alerting.ReceiverInput, bool) {
	was, unsupported := alerting.ReadReceivers(existing, s.h.cfg.Gitops.InstanceLabel)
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
		return was, true
	}
	return was, false
}

// secretFailed answers a Secret call that failed, in words of its own: the cluster's may repeat what was sent. wrote
// says the call was a write, which may have been made when it was not answered; left is added to that answer.
func (s *ruleWrite) secretFailed(err error, wrote bool, left string) {
	switch {
	case unanswered(err) && wrote:
		s.after["secret_written"] = "unknown"
		s.refuse(http.StatusGatewayTimeout, "unanswered", "the cluster did not answer the Secret in time; it may have been written"+left)
	case unanswered(err):
		s.refuse(http.StatusBadGateway, "cluster_error", "the cluster did not answer the Secret; nothing was written")
	case apierrors.IsForbidden(err):
		s.refuse(http.StatusForbidden, "forbidden", "forbidden: the cluster refuses this Secret")
	case apierrors.IsConflict(err), apierrors.IsAlreadyExists(err):
		s.refuse(http.StatusConflict, "conflict", "the Secret was changed by someone else; try again")
	default:
		s.refuse(http.StatusBadGateway, "cluster_error", "the cluster did not take the Secret")
	}
}

// refused answers what the cluster said of an object, with its words only for who may list the objects.
func (s *ruleWrite) refused(ctx context.Context, target receiverTarget, err error) {
	s.cluster(err, target.MayList(ctx))
}

// named is the receivers as the row holds them: names and types, and no value or address.
func named(receivers []alerting.Receiver) []map[string]string {
	out := []map[string]string{}
	for _, r := range receivers {
		out = append(out, map[string]string{"name": r.Name, "type": r.Type})
	}
	return out
}

// secretKeys is the receivers that keep a value in the object's Secret, by name.
func secretKeys(receivers []alerting.Receiver) map[string]alerting.Receiver {
	out := map[string]alerting.Receiver{}
	for _, r := range receivers {
		if r.HasSecret() {
			out[r.Name] = r
		}
	}
	return out
}

// PutClusterReceiver handles PUT /api/v1/alerting/receivers/{namespace}/{name}: an empty resourceVersion creates the
// object. The object is dry-run first, then its Secret is written, then the object.
func (h *Handler) PutClusterReceiver(w http.ResponseWriter, r *http.Request) {
	s := h.newReceiverWrite(w, r)
	id, ok := s.openReceivers()
	if !ok {
		return
	}
	var req alerting.ReceiverInput
	if err := jsonbody.Decode(http.MaxBytesReader(w, r.Body, alertingBodyMost), &req); err != nil {
		// the decoder names a field that is not read, never a value
		status, detail := http.StatusBadRequest, jsonbody.Detail("Invalid request body", err)
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			status, detail = http.StatusRequestEntityTooLarge, "request body too large"
		}
		s.after["body"] = "refused"
		s.refuse(status, "invalid", detail)
		return
	}
	req.Namespace, req.Name = s.namespace, s.name
	in, problems := alerting.NormalizeReceivers(req, h.cfg.Gitops.InstanceLabel)
	if len(problems) > 0 {
		for _, p := range problems {
			s.after[p.Field] = "refused"
		}
		s.row(errors.New("invalid"))
		response.JSON(w, http.StatusBadRequest, map[string]any{"ok": false, "problems": problems,
			"detail": problems[0].Field + ": " + problems[0].Detail})
		return
	}
	op := "create"
	if in.ResourceVersion != "" {
		op = "update"
	}
	s.after = map[string]any{"receivers": named(in.Receivers), "secret_written": false, "target": "cr", "op": op}
	for _, rc := range in.Receivers {
		if rc.SecretValue != "" {
			s.secrets = append(s.secrets, rc.SecretValue)
		}
	}

	release, ok := alertingSlot(w, id)
	if !ok {
		s.row(errors.New("busy"))
		return
	}
	defer release()
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), alertingTimeout)
	defer cancel()
	target := h.receivers()

	var existing *unstructured.Unstructured
	var was alerting.ReceiverInput
	if op == "update" {
		got, err := target.ReceiverObject(ctx, in.Namespace, in.Name)
		switch {
		case apierrors.IsNotFound(err):
			s.refuse(http.StatusConflict, "conflict", "the object is not there anymore; read the list again")
			return
		case err != nil:
			s.cluster(err, false)
			return
		}
		old, ok := s.editableReceiver(got, in.ResourceVersion)
		if !ok {
			return
		}
		existing, was = got, old
	}

	// a stored value stays only where it goes where it went: the same receiver, type and mail server
	old, keeps := secretKeys(was.Receivers), false
	for _, rc := range in.Receivers {
		if !rc.KeepSecret {
			continue
		}
		keeps = true
		if o, ok := old[rc.Name]; !ok || o.Type != rc.Type || o.Smarthost != rc.Smarthost {
			s.refuse(http.StatusBadRequest, "secret_required", "the value of "+rc.Name+" is needed again: its type or mail server is not the stored one's")
			return
		}
	}
	for i := range in.Receivers {
		switch rc := &in.Receivers[i]; {
		case rc.KeepSecret:
			rc.Key = old[rc.Name].Key
		case rc.HasSecret():
			rc.Key = alerting.NewKey(rc.Name)
		}
	}

	warnings := []string{}
	alertmanagers, err := target.Alertmanagers(ctx)
	if err != nil {
		alertmanagers = nil
	}
	strategy, strange := alerting.Strategy(alertmanagers)
	if strange {
		s.refuse(http.StatusConflict, "unknown_strategy", "an Alertmanager of this cluster has a matcher strategy Kubeast does not know")
		return
	}
	if strategy == alerting.StrategyUnknown {
		warnings = append(warnings, "strategy_unknown")
	}

	used := secretKeys(in.Receivers)
	var secret *metav1.ObjectMeta
	if len(used) > 0 || len(old) > 0 {
		got, err := target.SecretMeta(ctx, in.Namespace, alerting.SecretName(in.Name))
		switch {
		case apierrors.IsNotFound(err):
		case err != nil:
			s.secretFailed(err, false, "")
			return
		case got.Labels[alerting.ManagedByLabel] != alerting.ManagedByKubeast:
			s.refuse(http.StatusConflict, "secret_not_managed", "a Secret "+alerting.SecretName(in.Name)+" Kubeast did not make is there; it is not written")
			return
		default:
			secret = got
		}
	}
	if secret == nil && keeps {
		s.refuse(http.StatusBadRequest, "secret_required", "no stored value is there; give the values again")
		return
	}

	payload, _ := auth.FromContext(r.Context())
	obj := alerting.SavedReceivers(in, string(id), payload.UserID, existing)
	if err := target.DryRunReceiver(ctx, obj); err != nil {
		s.refused(ctx, target, err)
		return
	}

	values := map[string]string{} // the new keys alone: no key that is there is written over
	for _, rc := range used {
		if !rc.KeepSecret {
			values[rc.Key] = rc.SecretValue
		}
	}
	// said with a create that may have left the Secret and no object
	left := ""
	if op == "create" && len(values) > 0 {
		left = ". If the object is not in the list, " + mayBeLeft(in.Name)
	}
	made := false
	if len(values) > 0 {
		var written *metav1.ObjectMeta
		if secret == nil {
			made = true
			written, err = target.CreateSecret(ctx, in.Namespace, alerting.SecretName(in.Name), values)
		} else {
			written, err = target.PatchSecret(ctx, secret, values, nil)
		}
		if err != nil {
			// a write the client sent again is refused when the first one was stored
			if apierrors.IsConflict(err) || apierrors.IsAlreadyExists(err) {
				undo, done := context.WithTimeout(context.WithoutCancel(r.Context()), 5*time.Second)
				defer done()
				got, readErr := target.SecretMeta(undo, in.Namespace, alerting.SecretName(in.Name))
				if readErr == nil && got.Labels[alerting.ManagedByLabel] == alerting.ManagedByKubeast {
					readErr = dropOwn(undo, target, got, values)
				}
				if readErr != nil && !apierrors.IsNotFound(readErr) {
					s.after["secret_written"] = "unknown"
				}
			}
			s.secretFailed(err, true, left)
			return
		}
		secret, s.after["secret_written"] = written, true
	}

	saved, err := target.SaveReceiver(ctx, obj)
	if err != nil {
		if unanswered(err) {
			// the object may be there and use the new keys, which therefore stay
			s.refuse(http.StatusGatewayTimeout, "unanswered",
				"the cluster did not answer in time; the write may have been made: read the list again"+left)
			return
		}
		if len(values) > 0 {
			undo, done := context.WithTimeout(context.WithoutCancel(r.Context()), 5*time.Second)
			defer done()
			// a write sent again by the client can be refused because the first one was stored
			if names(undo, target, in.Namespace, in.Name, values) {
				s.refuse(http.StatusGatewayTimeout, "unanswered",
					"the object may have been saved: read the list again"+left)
				return
			}
			// nothing names the new keys: they go, and the answer is the cluster's about the object
			var undone error
			if made {
				undone = target.DeleteSecret(undo, secret)
			}
			// someone else wrote the Secret meanwhile: this save's own keys go, and nothing else
			if !made || apierrors.IsConflict(undone) {
				undone = dropOwn(undo, target, secret, values)
			}
			if undone == nil {
				s.after["secret_written"] = false
			} else if !apierrors.IsNotFound(undone) {
				s.tail = left
			}
		}
		s.refused(ctx, target, err)
		return
	}

	// keys nothing names anymore go once the object no longer does
	kept := map[string]bool{}
	for _, rc := range used {
		kept[rc.Key] = true
	}
	var drop []string
	for _, rc := range old {
		if !kept[rc.Key] {
			drop = append(drop, rc.Key)
		}
	}
	slices.Sort(drop)
	if len(drop) > 0 && secret != nil {
		if _, err := target.PatchSecret(ctx, secret, nil, drop); err != nil {
			warnings = append(warnings, "secret_left")
		} else {
			s.after["secret_written"] = true
		}
	}
	warnings = append(warnings, unread(ctx, target, alertmanagers, obj, strategy, in)...)
	s.row(nil)
	status := http.StatusOK
	if op == "create" {
		status = http.StatusCreated
	}
	response.JSON(w, status, map[string]any{"namespace": in.Namespace, "name": in.Name,
		"resourceVersion": saved.GetResourceVersion(), "warnings": warnings})
}

// dropOwn takes the keys of values out of the Secret, whatever was written to it since: the names are this save's own.
func dropOwn(ctx context.Context, target receiverTarget, secret *metav1.ObjectMeta, values map[string]string) error {
	_, err := target.PatchSecret(ctx, &metav1.ObjectMeta{Namespace: secret.Namespace, Name: secret.Name, UID: secret.UID},
		nil, slices.Sorted(maps.Keys(values)))
	return err
}

// names says the object may name one of the new keys: it does, or it cannot be read.
func names(ctx context.Context, target receiverTarget, namespace, name string, keys map[string]string) bool {
	got, err := target.ReceiverObject(ctx, namespace, name)
	if err != nil {
		return !apierrors.IsNotFound(err)
	}
	read, _ := alerting.ReadReceivers(got, "")
	return slices.ContainsFunc(read.Receivers, func(r alerting.Receiver) bool { _, ok := keys[r.Key]; return ok })
}

// unread is what keeps a saved object from doing what it says: no Alertmanager selects it or its namespace, or its
// matcher of the namespace label is replaced with the object's own.
func unread(ctx context.Context, target receiverTarget, alertmanagers []unstructured.Unstructured, obj *unstructured.Unstructured,
	strategy string, in alerting.ReceiverInput) (warnings []string) {
	if len(alertmanagers) > 0 {
		labels, err := target.NamespaceLabels(ctx, in.Namespace)
		if err != nil {
			labels = nil
		}
		switch selected, watched := alerting.ReceiverWatched(alertmanagers, in.Namespace, obj.GetLabels(), labels); {
		case !selected:
			warnings = append(warnings, "selector_mismatch")
		case !watched:
			warnings = append(warnings, "namespace_not_watched")
		}
	}
	if alerting.Scope(in.Namespace, strategy, alertmanagers) == alerting.ScopeNamespace {
		if slices.ContainsFunc(in.Route.Matchers, func(m alerting.Matcher) bool { return m.Name == "namespace" }) {
			warnings = append(warnings, "namespace_matcher_replaced")
		}
	}
	return warnings
}

// DeleteClusterReceiver handles DELETE /api/v1/alerting/receivers/{namespace}/{name}?resourceVersion=: the object, then
// its Secret where Kubeast made it.
func (h *Handler) DeleteClusterReceiver(w http.ResponseWriter, r *http.Request) {
	s := h.newReceiverWrite(w, r)
	id, ok := s.openReceivers()
	if !ok {
		return
	}
	s.namespace, s.name = chi.URLParam(r, "namespace"), chi.URLParam(r, "name")
	version := r.URL.Query().Get("resourceVersion")
	for field, bad := range map[string]bool{
		"namespace":       len(validation.IsDNS1123Label(s.namespace)) > 0,
		"name":            len(validation.IsDNS1123Subdomain(alerting.SecretName(s.name))) > 0,
		"resourceVersion": version == "",
	} {
		if bad {
			s.after[field] = "refused"
		}
	}
	if len(s.after) > 0 {
		s.after["op"] = "delete"
		s.refuse(http.StatusBadRequest, "invalid", "a namespace, an object name and its resourceVersion are needed")
		return
	}
	s.after = map[string]any{"secret_written": false, "target": "cr", "op": "delete"}

	release, ok := alertingSlot(w, id)
	if !ok {
		s.row(errors.New("busy"))
		return
	}
	defer release()
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), alertingTimeout)
	defer cancel()
	target := h.receivers()

	existing, err := target.ReceiverObject(ctx, s.namespace, s.name)
	switch {
	case apierrors.IsNotFound(err):
		s.deleteLeft(ctx, target)
		return
	case err != nil:
		s.cluster(err, false)
		return
	}
	was, ok := s.editableReceiver(existing, version)
	if !ok {
		return
	}
	s.after["receivers"] = named(was.Receivers)
	// read before the object goes: an object made again under the name writes the Secret, which the delete's
	// resourceVersion then refuses
	secret, secretErr := target.SecretMeta(ctx, s.namespace, alerting.SecretName(s.name))
	if err := target.DeleteReceiver(ctx, existing); err != nil {
		// no answer, or a delete the client sent again: one read says whether the object went
		if !unanswered(err) && !apierrors.IsNotFound(err) {
			s.sent(err, false)
			return
		}
		again, done := context.WithTimeout(context.WithoutCancel(r.Context()), 5*time.Second)
		defer done()
		if _, readErr := target.ReceiverObject(again, s.namespace, s.name); !apierrors.IsNotFound(readErr) {
			mayHold := !apierrors.IsNotFound(secretErr) && (secretErr != nil || secret.Labels[alerting.ManagedByLabel] == alerting.ManagedByKubeast)
			if unanswered(err) && mayHold {
				s.refuse(http.StatusGatewayTimeout, "unanswered",
					"the cluster did not answer in time; the write may have been made: read the list again. If the object is not in the list, "+mayBeLeft(s.name))
				return
			}
			s.sent(err, false)
			return
		}
		ctx = again
	}
	warnings := []string{}
	switch err := secretErr; {
	case apierrors.IsNotFound(err):
	case err != nil:
		warnings = append(warnings, "secret_left")
	case secret.Labels[alerting.ManagedByLabel] == alerting.ManagedByKubeast:
		// not found: deleted by someone else since it was read, so nothing is left
		switch err := target.DeleteSecret(ctx, secret); {
		case err == nil:
			s.after["secret_written"] = true
		case !apierrors.IsNotFound(err):
			if unanswered(err) {
				s.after["secret_written"] = "unknown"
			}
			warnings = append(warnings, "secret_left")
		}
	}
	s.row(nil)
	response.JSON(w, http.StatusOK, map[string]any{"namespace": s.namespace, "name": s.name, "warnings": warnings})
}

// mayBeLeft names the Secret a write without an answer may have left, and the way to remove it.
func mayBeLeft(name string) string {
	return "the Secret " + alerting.SecretName(name) + " may be left: deleting under the same name again removes it"
}

// deleteLeft deletes a Secret Kubeast made whose object is gone, which an earlier delete did not finish.
func (s *ruleWrite) deleteLeft(ctx context.Context, target receiverTarget) {
	secret, err := target.SecretMeta(ctx, s.namespace, alerting.SecretName(s.name))
	switch {
	case apierrors.IsNotFound(err), err == nil && secret.Labels[alerting.ManagedByLabel] != alerting.ManagedByKubeast:
		s.refuse(http.StatusNotFound, "not_found", "no such AlertmanagerConfig")
		return
	case err != nil:
		s.secretFailed(err, false, "")
		return
	}
	if err := target.DeleteSecret(ctx, secret); err != nil {
		if apierrors.IsNotFound(err) {
			s.refuse(http.StatusNotFound, "not_found", "no such AlertmanagerConfig")
			return
		}
		s.secretFailed(err, true, ". "+mayBeLeft(s.name))
		return
	}
	s.after["secret_written"] = true
	s.row(nil)
	response.JSON(s.w, http.StatusOK, map[string]any{"namespace": s.namespace, "name": s.name, "warnings": []string{}})
}
