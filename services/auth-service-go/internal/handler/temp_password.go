package handler

import (
	"log/slog"
	"net/http"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// A temporary password is one someone other than the person set: an admin's reset, an admin's creation with
// must_change_password, and the first start's and reset-admin's with DEFAULT_ADMIN_CHANGE_AT_FIRST_SIGN_IN. It opens
// no session: the sign-in that sends it answers 403 password_change_required until the same request carries
// new_password, which is stored and only then signed in with. Every other route needs a session, so nothing is reached
// before the change. Past TEMP_PASSWORD_HOURS it signs in no more, except the chart's admin account's, which has no
// end so a first install left for days does not shut its admin out.

// TempPasswordDeadline is when user's temporary password stops signing in, nil when it is not temporary or has no end.
func (h *AuthHandler) tempPasswordDeadline(user *model.User) *time.Time {
	return user.TempPasswordDeadline(h.cfg.TempPasswordHours, isChartAdmin(h.cfg, user.Email))
}

// tempFields adds the temporary password's end to an account's answer, which needs the settings, and whether it has
// passed, by the comparison of the sign-in on this server's clock.
func (h *AuthHandler) tempFields(resp *model.UserResponse, user *model.User) {
	resp.TempPasswordExpiresAt = h.tempPasswordDeadline(user)
	resp.TempPasswordExpired = resp.TempPasswordExpiresAt != nil && !time.Now().Before(*resp.TempPasswordExpiresAt)
}

// tempAfter adds to an audit row's after whether the password the write left is temporary and until when. The keys
// avoid the words audit.MaskSensitive masks.
func (h *AuthHandler) tempAfter(user *model.User, after map[string]any) map[string]any {
	after["must_change"] = user.TemporaryPassword()
	if end := h.tempPasswordDeadline(user); end != nil {
		after["expires_at"] = end.Format(time.RFC3339)
	}
	return after
}

func refuseSignIn(w http.ResponseWriter, status int, code, detail string) {
	response.JSON(w, status, model.LoginRefusal{Detail: detail, Code: code})
}

// temporaryPasswordStep runs after the password was found right and before a session is made. It answers the sign-in
// itself (done) when the password is temporary and no acceptable new_password came, or when new_password came for a
// password that is not temporary; it returns the account as stored after the change when new_password replaced a
// temporary password, and user as it was for an ordinary sign-in. A refusal here is no wrong password: the lockout
// count was cleared before it and it adds nothing to it.
func (h *AuthHandler) temporaryPasswordStep(w http.ResponseWriter, r *http.Request, user *model.User, req model.LoginRequest, now time.Time) (signedIn *model.User, done bool) {
	refused := func(action, reason string, after map[string]any) {
		if after == nil {
			after = map[string]any{}
		}
		after["reason"] = reason
		h.writeAuditFailure(r, action, &user.ID, &user.Email, &user.ID, &user.Email, reason, jsonRaw(after))
	}
	if !user.TemporaryPassword() {
		if req.NewPassword == "" {
			return user, false
		}
		refused("user.login.failed", model.LoginNewPasswordNotExpected, nil)
		refuseSignIn(w, http.StatusBadRequest, model.LoginNewPasswordNotExpected, "new_password is only for a temporary password")
		return nil, true
	}
	end := h.tempPasswordDeadline(user)
	if end != nil && !now.Before(*end) {
		refused("user.login.failed", model.LoginTemporaryPasswordExpired, map[string]any{"expired_at": end.Format(time.RFC3339)})
		refuseSignIn(w, http.StatusForbidden, model.LoginTemporaryPasswordExpired, "This temporary password has expired; ask an administrator for a new one")
		return nil, true
	}
	if req.NewPassword == "" {
		after := map[string]any{}
		if end != nil {
			after["expires_at"] = end.Format(time.RFC3339)
		}
		refused("user.login.failed", model.LoginPasswordChangeRequired, after)
		response.JSON(w, http.StatusForbidden, model.LoginRefusal{Detail: "Choose a new password to finish signing in",
			Code: model.LoginPasswordChangeRequired, ExpiresAt: end, MinLength: max(h.cfg.PasswordMinLength, 8)})
		return nil, true
	}

	signIn := map[string]any{"method": "sign_in"}
	// The password was found right just before, so the same text is the temporary password kept as one's own.
	if req.NewPassword == req.Password {
		refused("user.password.change", model.LoginPasswordUnchanged, signIn)
		refuseSignIn(w, http.StatusBadRequest, model.LoginPasswordUnchanged, "Choose a password other than the temporary one")
		return nil, true
	}
	if err := security.ValidatePassword(req.NewPassword, user.Email, h.cfg.PasswordMinLength); err != nil {
		refused("user.password.change", passwordRuleRefusal, signIn)
		refusePassword(w, err)
		return nil, true
	}
	notStored := func(err error) {
		slog.ErrorContext(r.Context(), "sign-in: the new password could not be stored", "user", user.Email, "error", err)
		refused("user.password.change", model.LoginPasswordNotStored, signIn)
		refuseSignIn(w, http.StatusInternalServerError, model.LoginPasswordNotStored, "internal server error")
	}
	hash, err := security.HashPassword(req.NewPassword, h.cfg.PasswordHashIterations)
	if err != nil {
		notStored(err)
		return nil, true
	}
	version, replaced, err := h.repo.ReplaceTemporaryPassword(r.Context(), user.ID, user.PasswordHash, hash, user.TokenVersion)
	if err != nil {
		notStored(err)
		return nil, true
	}
	if !replaced {
		// Reset again, changed or removed since it was read: what was checked is no longer the account.
		refused("user.password.change", "temporary_password_replaced", signIn)
		response.Error(w, http.StatusUnauthorized, "Invalid credentials")
		return nil, true
	}
	h.writeAuditLog(r, "user.password.change", &user.ID, &user.Email, &user.ID, &user.Email, nil, jsonRaw(signIn))

	// The session is made with the token_version this request wrote, not with one read again: a reset that came in
	// between ends it.
	kept := *user
	kept.PasswordHash, kept.TempPasswordSetAt, kept.TempPasswordOf = hash, nil, nil
	kept.TokenVersion = version
	return &kept, false
}
