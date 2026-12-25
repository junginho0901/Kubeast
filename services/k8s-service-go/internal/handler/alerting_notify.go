package handler

// Where the engine sends and the routing tree (alerting.mode c), under /api/v1/alertengine/. Both are settings of the
// whole install, so they need admin.alerting.manage. A contact point holds no address and no secret: it names a Secret
// the chart mounts into the engine, and no answer or audit row holds what is in it.

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

const permAlertNotify = "admin.alerting.manage"

// notifyStore is what the API reads and writes of the notification settings (alertrules.Store).
type notifyStore interface {
	ContactPoints(ctx context.Context) ([]alertrules.ContactPoint, error)
	ContactPoint(ctx context.Context, id string) (alertrules.ContactPoint, error)
	CreateContactPoint(ctx context.Context, c alertrules.ContactPoint) (alertrules.ContactPoint, error)
	UpdateContactPoint(ctx context.Context, c alertrules.ContactPoint) (alertrules.ContactPoint, error)
	DeleteContactPoint(ctx context.Context, id string, version int) error
	RequestContactTest(ctx context.Context, id string) error
	Policy(ctx context.Context) (alertrules.Policy, error)
	PutPolicy(ctx context.Context, tree alertrules.Route, version int, by string) (alertrules.Policy, error)
}

// SetAlertContactSecrets names the Secrets the chart mounts into the engine (alerting.engine.contactPointSecrets).
func (h *Handler) SetAlertContactSecrets(names []string) { h.alertContactSecrets = names }

// notifyCaller answers when the caller may not touch the notification settings.
func (h *Handler) notifyCaller(w http.ResponseWriter, r *http.Request) (auth.TokenPayload, bool) {
	p, ok := alertCaller(w, r)
	if !ok {
		return p, false
	}
	if h.engineNotify == nil {
		response.Error(w, http.StatusNotFound, "not found")
		return p, false
	}
	if !p.HasPermission(permAlertNotify) {
		response.Error(w, http.StatusForbidden, "forbidden: requires "+permAlertNotify+" permission")
		return p, false
	}
	return p, true
}

type contactFields struct {
	Name        string                     `json:"name"`
	Kind        string                     `json:"kind"`
	SecretName  string                     `json:"secret_name"`
	Settings    alertrules.ContactSettings `json:"settings"`
	AllClusters bool                       `json:"all_clusters"`
	Clusters    []string                   `json:"clusters"`
	Watchdog    bool                       `json:"watchdog"`
}

func (f contactFields) point() alertrules.ContactPoint {
	clusters := slices.Sorted(slices.Values(f.Clusters))
	return alertrules.ContactPoint{Name: f.Name, Kind: f.Kind, SecretName: f.SecretName, Settings: f.Settings,
		AllClusters: f.AllClusters, Clusters: slices.Compact(clusters), Watchdog: f.Watchdog}
}

func (h *Handler) checkContact(c alertrules.ContactPoint) error {
	if err := c.Validate(); err != nil {
		return err
	}
	if !slices.Contains(h.alertContactSecrets, c.SecretName) {
		return errors.New("secret_name is one of the chart's alerting.engine.contactPointSecrets")
	}
	return nil
}

// contactAfter is what a row says of a contact point: names and settings, nothing of the Secret but its name.
func contactAfter(c alertrules.ContactPoint) json.RawMessage {
	return audit.MustJSON(map[string]any{"name": c.Name, "kind": c.Kind, "secret_name": c.SecretName,
		"all_clusters": c.AllClusters, "clusters": c.Clusters, "chatId": c.Settings.ChatID, "to": c.Settings.To, "watchdog": c.Watchdog})
}

var notifyRefusals = []struct {
	err    error
	status int
}{
	{alertrules.ErrContactNotFound, http.StatusNotFound},
	{alertrules.ErrContactExists, http.StatusConflict},
	{alertrules.ErrContactConflict, http.StatusConflict},
	{alertrules.ErrContactInUse, http.StatusConflict},
	{alertrules.ErrContactLimit, http.StatusConflict},
	{alertrules.ErrWatchdogExists, http.StatusConflict},
	{alertrules.ErrPolicyConflict, http.StatusConflict},
	{alertrules.ErrPolicyContact, http.StatusBadRequest},
}

// auditNotify writes the row of a change that was tried; a database's words stay out of it.
func (h *Handler) auditNotify(r *http.Request, action, targetType, targetID string, failed error, after json.RawMessage) {
	if failed != nil && !slices.ContainsFunc(notifyRefusals, func(f struct {
		err    error
		status int
	}) bool {
		return errors.Is(failed, f.err)
	}) {
		failed = errors.New("internal error")
	}
	_ = h.recordAuditWithPayload(r, action, targetType, targetID, "", failed, nil, after)
}

func notifyError(w http.ResponseWriter, r *http.Request, err error) {
	for _, f := range notifyRefusals {
		if errors.Is(err, f.err) {
			response.Error(w, f.status, f.err.Error())
			return
		}
	}
	response.InternalError(w, r, err)
}

// contactID is the {id} of a route, one of those this server makes; false means it was answered.
func contactID(w http.ResponseWriter, r *http.Request) (string, bool) {
	id := chi.URLParam(r, "id")
	if !validAlertID(id) {
		notifyError(w, r, alertrules.ErrContactNotFound)
		return "", false
	}
	return id, true
}

// ListContactPoints answers every contact point and the Secrets one may name.
func (h *Handler) ListContactPoints(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.notifyCaller(w, r); !ok {
		return
	}
	items, err := h.engineNotify.ContactPoints(r.Context())
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]any{"items": orEmpty(items), "secret_names": orEmpty(h.alertContactSecrets)})
}

func (h *Handler) CreateContactPoint(w http.ResponseWriter, r *http.Request) {
	var req contactFields
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("invalid body", err))
		return
	}
	p, ok := h.notifyCaller(w, r)
	if !ok {
		return
	}
	c := req.point()
	if err := h.checkContact(c); err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	c.ID, c.CreatedBy = uuid.NewString(), p.UserID
	stored, err := h.engineNotify.CreateContactPoint(r.Context(), c)
	h.auditNotify(r, "alert.contactpoint.create", "alert_contact_point", c.ID, err, contactAfter(c))
	if err != nil {
		notifyError(w, r, err)
		return
	}
	response.JSON(w, http.StatusCreated, stored)
}

func (h *Handler) UpdateContactPoint(w http.ResponseWriter, r *http.Request) {
	var req struct {
		contactFields
		Version int `json:"version"`
	}
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("invalid body", err))
		return
	}
	if _, ok := h.notifyCaller(w, r); !ok {
		return
	}
	id, ok := contactID(w, r)
	if !ok {
		return
	}
	c := req.point()
	c.ID, c.Version = id, req.Version
	if c.Version < 1 {
		response.Error(w, http.StatusBadRequest, "version is required")
		return
	}
	if err := h.checkContact(c); err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	old, err := h.engineNotify.ContactPoint(r.Context(), id)
	if err != nil {
		notifyError(w, r, err)
		return
	}
	// another kind is another destination, which knows nothing of the alerts and incidents of this one
	if old.Kind != c.Kind {
		response.Error(w, http.StatusBadRequest, "the kind of a contact point cannot be changed; make a new one")
		return
	}
	stored, err := h.engineNotify.UpdateContactPoint(r.Context(), c)
	h.auditNotify(r, "alert.contactpoint.update", "alert_contact_point", id, err, contactAfter(c))
	if err != nil {
		notifyError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, stored)
}

func (h *Handler) DeleteContactPoint(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.notifyCaller(w, r); !ok {
		return
	}
	id, ok := contactID(w, r)
	if !ok {
		return
	}
	version, err := strconv.Atoi(r.URL.Query().Get("version"))
	if err != nil || version < 1 {
		response.Error(w, http.StatusBadRequest, "version is required")
		return
	}
	old, err := h.engineNotify.ContactPoint(r.Context(), id)
	if err != nil {
		notifyError(w, r, err)
		return
	}
	err = h.engineNotify.DeleteContactPoint(r.Context(), id, version)
	h.auditNotify(r, "alert.contactpoint.delete", "alert_contact_point", id, err, contactAfter(old))
	if err != nil {
		notifyError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]any{"deleted": id})
}

// TestContactPoint leaves a test for the engine, which sends it within its next turn and writes what it got as the
// contact point's last_error: the API's pods hold no Secret.
func (h *Handler) TestContactPoint(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.notifyCaller(w, r); !ok {
		return
	}
	id, ok := contactID(w, r)
	if !ok {
		return
	}
	c, err := h.engineNotify.ContactPoint(r.Context(), id)
	if err != nil {
		notifyError(w, r, err)
		return
	}
	err = h.engineNotify.RequestContactTest(r.Context(), id)
	h.auditNotify(r, "alert.contactpoint.test", "alert_contact_point", id, err, contactAfter(c))
	if err != nil {
		notifyError(w, r, err)
		return
	}
	response.JSON(w, http.StatusAccepted, map[string]any{"requested": id})
}

func (h *Handler) GetNotificationPolicy(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.notifyCaller(w, r); !ok {
		return
	}
	policy, err := h.engineNotify.Policy(r.Context())
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, policy)
}

func (h *Handler) PutNotificationPolicy(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Tree    *alertrules.Route `json:"tree"`
		Version int               `json:"version"`
	}
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("invalid body", err))
		return
	}
	p, ok := h.notifyCaller(w, r)
	if !ok {
		return
	}
	if req.Tree == nil {
		response.Error(w, http.StatusBadRequest, "tree is required")
		return
	}
	if err := req.Tree.Validate(); err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	stored, err := h.engineNotify.PutPolicy(r.Context(), *req.Tree, req.Version, p.UserID)
	h.auditNotify(r, "alert.policy.update", "alert_policy", "1", err,
		audit.MustJSON(map[string]any{"version": req.Version, "contact_points": req.Tree.ContactPoints()}))
	if err != nil {
		notifyError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, stored)
}
