package handler

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// passwordConfirmStore is what a confirmation writes: the repository, a fake in tests.
type passwordConfirmStore interface {
	CountPasswordConfirm(ctx context.Context, userID string, authTime int64) (repository.PasswordConfirmCount, error)
	ClearPasswordConfirm(ctx context.Context, userID string, authTime int64) error
	EndSignIn(ctx context.Context, userID string, authTime int64) error
}

// The reasons a confirmation is refused with, all 403: the console reads a 401 as the sign-in being over.
const (
	passwordMismatch      = "password_mismatch"
	passwordConfirmClosed = "password_confirm_closed"
	signInEnded           = "sign_in_ended"
)

// confirmPassword compares the password a signed-in person typed to confirm it is them, and answers the refusal itself.
// The try is counted before the hash is compared: PasswordConfirmSignInMax wrong ones end the sign-in, and
// PasswordConfirmAccountMax in a window close this way of confirming for the account. Neither count touches the
// password form's lock, so nobody is kept from signing in by them. action is the audit row's.
func (h *AuthHandler) confirmPassword(w http.ResponseWriter, r *http.Request, payload auth.TokenPayload, user *model.User, password, action string) bool {
	store := h.confirms
	if store == nil {
		store = h.repo
	}
	// A token of no sign-in (an API key's, an OAuth grant's, a system one's) gets a new auth_time each time it is made,
	// which would be five new tries; and auth_time 0 is the account's row.
	signIn := payload.SignIn()
	if signIn <= 0 {
		response.JSON(w, http.StatusForbidden, map[string]string{"detail": "Sign in again", "reason": "sign_in_again"})
		return false
	}
	count, err := store.CountPasswordConfirm(r.Context(), user.ID, signIn)
	if err != nil {
		slog.ErrorContext(r.Context(), "password confirm: count", "user", user.ID, "error", err)
		response.Error(w, http.StatusServiceUnavailable, "Could not check the password; try again")
		return false
	}

	// What was counted is followed through also when the client has gone.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 10*time.Second)
	defer cancel()
	r = r.WithContext(ctx)
	fail := func(action, reason string, after map[string]interface{}) {
		if after == nil {
			h.writeAuditFailure(r, action, &user.ID, &user.Email, &user.ID, &user.Email, reason, nil)
			return
		}
		h.writeAuditFailure(r, action, &user.ID, &user.Email, &user.ID, &user.Email, reason, jsonRaw(after))
	}
	signedInAt := time.Unix(signIn, 0).UTC().Format(time.RFC3339)
	// endSignIn ends the sign-in on the server and in this browser; the count refuses it either way.
	endSignIn := func() error {
		err := store.EndSignIn(ctx, user.ID, signIn)
		if err != nil {
			slog.ErrorContext(ctx, "password confirm: the end of the sign-in could not be stored", "user", user.ID, "error", err)
		}
		h.clearAuthCookie(w, r)
		response.JSON(w, http.StatusForbidden, map[string]string{"detail": "Too many wrong passwords; sign in again", "reason": signInEnded})
		return err
	}

	if count.SignInEnded {
		fail(action, signInEnded, map[string]interface{}{"auth_time": signedInAt})
		_ = endSignIn()
		return false
	}
	if count.Closed {
		fail(action, passwordConfirmClosed, nil)
		response.JSON(w, http.StatusForbidden, map[string]interface{}{
			"detail":   "Too many wrong passwords; checking the password is closed for a while",
			"reason":   passwordConfirmClosed,
			"retry_at": count.RetryAt.UTC().Format(time.RFC3339),
			// a password sign-in clears the account's count, where the form is open to this account
			"reopens_by_sign_in": passwordLoginAllowed(h.cfg, user.Email),
		})
		return false
	}

	if h.checkPassword(password, user.PasswordHash) {
		if err := store.ClearPasswordConfirm(ctx, user.ID, signIn); err != nil {
			slog.ErrorContext(ctx, "password confirm: clear", "user", user.ID, "error", err)
		}
		return true
	}

	fail(action, passwordMismatch, nil)
	if count.Account >= repository.PasswordConfirmAccountMax {
		fail("user.password.confirm_closed", "too_many_failures",
			map[string]interface{}{"failures": count.Account, "retry_at": count.RetryAt.UTC().Format(time.RFC3339)})
	}
	left := repository.PasswordConfirmSignInMax - count.SignIn
	if left > 0 {
		response.JSON(w, http.StatusForbidden, map[string]interface{}{"detail": "Invalid current password", "reason": passwordMismatch, "attempts_left": left})
		return false
	}
	ended := map[string]interface{}{"auth_time": signedInAt, "failures": count.SignIn}
	if err := endSignIn(); err != nil {
		fail("user.session.end", "sign_in_end_not_stored", ended)
		return false
	}
	h.writeAuditLog(r, "user.session.end", &user.ID, &user.Email, &user.ID, &user.Email, nil, jsonRaw(ended))
	return false
}
