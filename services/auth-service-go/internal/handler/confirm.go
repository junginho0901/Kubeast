package handler

import (
	"log/slog"
	"net/http"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

const passwordConfirmUnavailable = "password_confirm_unavailable"

type confirmRequest struct {
	Password string `json:"password"`
}

// Confirm handles POST /auth/confirm: a signed-in person proves with their password that it is still them. The session
// is the same one (auth_time, token_version); only proved_at of its cookie becomes now.
func (h *AuthHandler) Confirm(w http.ResponseWriter, r *http.Request) {
	payload, ok := auth.FromContext(r.Context())
	if !ok {
		response.Error(w, http.StatusUnauthorized, "Unauthorized")
		return
	}
	var req confirmRequest
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
		return
	}
	if req.Password == "" {
		response.Error(w, http.StatusBadRequest, "Password required")
		return
	}
	// read once: the token below is of this row, so a reset made meanwhile ends it
	user, err := h.repo.GetUserByID(r.Context(), payload.UserID)
	if err != nil {
		auth.RefuseSessionUnreadable(w)
		return
	}
	if user == nil {
		response.Error(w, http.StatusUnauthorized, "User not found")
		return
	}
	if h.refuseReissue(w, r, payload, user, "user.session.confirm") {
		return
	}
	if !h.confirmsByPassword(user) {
		h.writeAuditFailure(r, "user.session.confirm", &user.ID, &user.Email, &user.ID, &user.Email, passwordConfirmUnavailable, nil)
		response.JSON(w, http.StatusForbidden, map[string]string{"detail": "This account cannot confirm with a password", "reason": passwordConfirmUnavailable})
		return
	}
	if !h.confirmPassword(w, r, payload, user, req.Password, "user.session.confirm") {
		return
	}
	authTime, now := signedInAt(payload), time.Now()
	token, err := h.issueToken(r.Context(), user, user.TokenVersion, authTime, now)
	if err != nil {
		slog.ErrorContext(r.Context(), "confirm: re-issue session token", "user", user.ID, "error", err)
		h.writeAuditFailure(r, "user.session.confirm", &user.ID, &user.Email, &user.ID, &user.Email, "token_not_issued", nil)
		response.Error(w, http.StatusInternalServerError, "Failed to create token")
		return
	}
	h.setAuthCookie(w, r, token)
	at := now.UTC().Format(time.RFC3339)
	h.writeAuditLog(r, "user.session.confirm", &user.ID, &user.Email, &user.ID, &user.Email, nil,
		jsonRaw(map[string]any{"auth_time": authTime.UTC().Format(time.RFC3339), "proved_at": at}))
	response.JSON(w, http.StatusOK, map[string]string{"proved_at": at})
}
