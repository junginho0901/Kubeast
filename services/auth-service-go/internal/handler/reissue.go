package handler

import (
	"net/http"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// refuseReissue answers where a signed-in person's token would be made again (a refresh, a confirmation, a password
// change, a reset of one's own) and reports whether it did. user is the one read of the account the request makes; it
// is asked before a password is compared or made. The middleware does not look at a session's absolute lifetime, and
// the account may have changed since it looked.
func (h *AuthHandler) refuseReissue(w http.ResponseWriter, r *http.Request, payload auth.TokenPayload, user *model.User, action string) bool {
	if h.refuseBuiltinAdminOff(w, r, user, action) {
		return true
	}
	// Another tab may hold the cookie of the newer token, so it stays.
	if user.TokenVersion != payload.TokenVersion {
		response.Error(w, http.StatusUnauthorized, "Token revoked")
		return true
	}
	authTime := signedInAt(payload)
	reason, after := "", map[string]interface{}{"auth_time": authTime.UTC().Format(time.RFC3339)}
	// A signed-out sign-in is over however recent: answered as a session past its absolute lifetime.
	if security.SignedOut(r.Context()) {
		reason = "session_signed_out"
	} else if limit := time.Duration(h.cfg.SessionAbsoluteHours) * time.Hour; limit > 0 && time.Since(authTime) > limit {
		reason, after["limit_hours"] = "session_absolute_lifetime", h.cfg.SessionAbsoluteHours
	}
	if reason == "" {
		return false
	}
	after["reason"] = reason
	h.writeAuditFailure(r, action, &user.ID, &user.Email, &user.ID, &user.Email, reason, jsonRaw(after))
	h.clearAuthCookie(w, r)
	response.Error(w, http.StatusUnauthorized, "Session expired; sign in again")
	return true
}

// signedInAt is when the session of payload began, which a token made again keeps.
func signedInAt(payload auth.TokenPayload) time.Time {
	if payload.AuthTime <= 0 {
		return time.Now()
	}
	return time.Unix(payload.AuthTime, 0)
}

// provedAt is when the person of payload last proved who they are, which a token made again keeps: zero stays zero.
func provedAt(payload auth.TokenPayload) time.Time {
	if payload.ProvedAt <= 0 {
		return time.Time{}
	}
	return time.Unix(payload.ProvedAt, 0)
}
