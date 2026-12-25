package handler

// The engine's own silences, one cluster each. The sender that matches them against notifications comes with the
// notification channels; here they are listed, made and ended.

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alerts"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

const (
	permAlertSilence = "resource.alert.silence"

	alertSilenceMaxDefault = 168 * time.Hour
	alertCommentChars      = 500
)

// ListEngineSilences is GET /api/v1/alertengine/silences?cluster=.
func (h *Handler) ListEngineSilences(w http.ResponseWriter, r *http.Request) {
	if !h.alertReady(w) {
		return
	}
	scope, ok := alertListScope(w, r)
	if !ok {
		return
	}
	limit, offset, ok := alertPage(w, r)
	if !ok {
		return
	}
	items, total, err := h.engineStore.Silences(r.Context(), scope, limit, offset)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]any{"items": orEmpty(items), "total": total, "limit": limit, "offset": offset})
}

// auditSilence writes the row of one silence's write, under its cluster. engine tells it from a silence of an alert
// store, and of the conditions it holds the label names only.
func (h *Handler) auditSilence(r *http.Request, action string, sl alertrules.Silence, minutes int, code string) {
	var err error
	if code != "" {
		err = errors.New(code)
	}
	names := []string{}
	for _, m := range sl.Matchers {
		names = append(names, shortName(m.Name))
	}
	at := r.WithContext(cluster.WithID(r.Context(), cluster.ID(sl.ClusterID)))
	after := map[string]any{"engine": true, "matcher_names": names}
	if minutes > 0 {
		after["duration_minutes"] = minutes
	}
	_ = h.recordAuditWithPayload(at, action, "alert_silence", sl.ID, "", err, nil, audit.MustJSON(after))
}

// CreateEngineSilence is POST /api/v1/alertengine/silences.
func (h *Handler) CreateEngineSilence(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ClusterID       string           `json:"cluster_id"`
		Matchers        []alerts.Matcher `json:"matchers"`
		DurationMinutes int              `json:"duration_minutes"`
		Comment         string           `json:"comment"`
	}
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("invalid body", err))
		return
	}
	if !h.alertReady(w) {
		return
	}
	p, ok := alertCaller(w, r)
	if !ok {
		return
	}
	if !validAlertID(req.ClusterID) {
		response.Error(w, http.StatusBadRequest, "cluster_id is required")
		return
	}
	// the list shows it to everyone who reads the cluster: the user's id, as a rule's owner
	sl := alertrules.Silence{ID: uuid.NewString(), ClusterID: req.ClusterID, Comment: req.Comment, CreatedBy: p.UserID}
	// at most the ten a silence may hold reach the row of a refusal
	for _, m := range req.Matchers[:min(len(req.Matchers), 10)] {
		sl.Matchers = append(sl.Matchers, alertrules.SilenceMatcher{Name: m.Name, Value: m.Value, IsRegex: m.IsRegex, IsEqual: m.IsEqual})
	}
	if status := alertRefusal(p, req.ClusterID, permAlertSilence); status != 0 {
		h.auditSilence(r, "alert.silence.create", sl, req.DurationMinutes, "forbidden")
		refuseAlert(w, status)
		return
	}
	longest := h.alertSilenceMax
	if longest < time.Hour || longest > 90*24*time.Hour {
		longest = alertSilenceMaxDefault
	}
	// compared in minutes: a number of minutes large enough overflows as a duration
	if req.DurationMinutes < 1 || req.DurationMinutes > int(longest/time.Minute) {
		response.Error(w, http.StatusBadRequest, "duration_minutes is from 1 to the longest silence, "+longest.String())
		return
	}
	if err := alerts.CheckMatchers(req.Matchers, alertrules.LabelCluster); err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	if n := utf8.RuneCountInString(req.Comment); n < 1 || n > alertCommentChars || !utf8.ValidString(req.Comment) || strings.ContainsRune(req.Comment, 0) ||
		slices.ContainsFunc(req.Matchers, func(m alerts.Matcher) bool { return !utf8.ValidString(m.Name) }) {
		response.Error(w, http.StatusBadRequest, "a comment of 1 to 500 characters is required")
		return
	}
	if err := h.engineClusters.Known(r.Context(), cluster.ID(req.ClusterID)); err != nil {
		f := checkFailure(err)
		h.auditSilence(r, "alert.silence.create", sl, req.DurationMinutes, f.code)
		response.Error(w, f.status, f.detail)
		return
	}
	stored, err := h.engineStore.CreateSilence(context.WithoutCancel(r.Context()), sl, time.Duration(req.DurationMinutes)*time.Minute)
	if errors.Is(err, alertrules.ErrLimit) {
		h.auditSilence(r, "alert.silence.create", sl, req.DurationMinutes, "limit")
		response.JSON(w, http.StatusConflict, map[string]string{"code": "limit", "detail": "the cluster has as many running silences as it may"})
		return
	}
	if err != nil {
		h.auditSilence(r, "alert.silence.create", sl, req.DurationMinutes, "database")
		response.InternalError(w, r, err)
		return
	}
	h.auditSilence(r, "alert.silence.create", stored, req.DurationMinutes, "")
	response.JSON(w, http.StatusCreated, stored)
}

// ExpireEngineSilence is DELETE /api/v1/alertengine/silences/{id}: it ends a running silence.
func (h *Handler) ExpireEngineSilence(w http.ResponseWriter, r *http.Request) {
	if !h.alertReady(w) {
		return
	}
	p, ok := alertCaller(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "id")
	if !validAlertID(id) {
		refuseAlert(w, http.StatusNotFound)
		return
	}
	sl, err := h.engineStore.GetSilence(r.Context(), id)
	if errors.Is(err, alertrules.ErrNotFound) {
		refuseAlert(w, http.StatusNotFound)
		return
	}
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if status := alertRefusal(p, sl.ClusterID, permAlertSilence); status != 0 {
		if status == http.StatusForbidden {
			h.auditSilence(r, "alert.silence.expire", sl, 0, "forbidden")
		}
		refuseAlert(w, status)
		return
	}
	switch err := h.engineStore.ExpireSilence(r.Context(), id); {
	case errors.Is(err, alertrules.ErrNotFound):
		response.Error(w, http.StatusNotFound, "the silence is not running")
	case err != nil:
		h.auditSilence(r, "alert.silence.expire", sl, 0, "database")
		response.InternalError(w, r, err)
	default:
		h.auditSilence(r, "alert.silence.expire", sl, 0, "")
		w.WriteHeader(http.StatusNoContent)
	}
}
