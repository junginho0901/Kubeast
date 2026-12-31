package handler

import (
	"context"
	"log/slog"
	"net/http"
	"net/url"
	"time"

	"golang.org/x/oauth2"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
)

// A sign-in at the provider that asks a signed-in person again who they are (/oidc/login?reauth=1). The state cookie
// holds who asked and the sign-in they asked from, as the callback gets no session cookie. Its failures go back to
// /reauth, the session being alive.

// The reasons of such a sign-in's own refusals.
const (
	reauthOtherAccount = "reauth_other_account"
	reauthNotRecent    = "reauth_not_recent"
	reauthNotStored    = "reauth_not_stored"
)

// reauthMaxAge is the max_age sent, in seconds. How recent the answer is is checked here; 0 would make an identity
// provider behind Keycloak's "Pass max_age" fail nearly always.
const reauthMaxAge = "60"

type reauthKey struct{}

// asReauth marks r as part of such a sign-in, which is where oidcFail sends its failures and what its rows say.
func asReauth(r *http.Request) *http.Request {
	return r.WithContext(context.WithValue(r.Context(), reauthKey{}, true))
}

func isReauth(r *http.Request) bool {
	v, _ := r.Context().Value(reauthKey{}).(bool)
	return v
}

// signInPage is where a failed provider sign-in of r goes back to.
func signInPage(r *http.Request, code string) string {
	page := "/login"
	if isReauth(r) {
		page = "/reauth"
	}
	return page + "?error=" + url.QueryEscape(code)
}

// reauthOptions are the parameters such a sign-in adds to the authorization request.
func (h *AuthHandler) reauthOptions() []oauth2.AuthCodeOption {
	opts := []oauth2.AuthCodeOption{oauth2.SetAuthURLParam("max_age", reauthMaxAge)}
	prompt := h.cfg.OIDC.ReauthPrompt
	if prompt == config.ReauthPromptAuto {
		// Google takes no prompt=login: choosing the account is what it offers
		prompt = "login"
		if isGoogle(h.cfg.OIDC) {
			prompt = "select_account"
		}
	}
	if prompt != "" {
		opts = append(opts, oauth2.SetAuthURLParam("prompt", prompt))
	}
	return opts
}

// reauthProof is what the callback of such a sign-in found, before it reads or changes any account for it.
type reauthProof struct {
	provedAt time.Time
	notSent  bool // the ID token has no auth_time: the provider was asked to sign the person in again, and did
}

// checkReauth answers the refusal itself and reports false: another account than the one that asked, or a sign-in the
// provider did not ask for again. Nothing is written but the audit row.
func (h *AuthHandler) checkReauth(w http.ResponseWriter, r *http.Request, st oidcState, email string, raw map[string]any, issuedAt time.Time) (reauthProof, bool) {
	user, err := h.repo.GetUserByEmail(r.Context(), email)
	if err != nil {
		h.oidcFail(w, r, "oidc_provision", email, err)
		return reauthProof{}, false
	}
	if user == nil || user.ID != st.UserID {
		h.oidcFail(w, r, reauthOtherAccount, email, errReauthAccount)
		return reauthProof{}, false
	}
	now := time.Now()
	if _, sent := raw["auth_time"]; !sent {
		return reauthProof{provedAt: now, notSent: true}, true
	}
	proof := reauthProof{provedAt: providerProvedAt(raw, issuedAt, now)}
	if minutes := h.cfg.RecentSignInMinutes; minutes > 0 && (proof.provedAt.IsZero() || !recentlyProved(proof.provedAt.Unix(), now, minutes)) {
		h.oidcFail(w, r, reauthNotRecent, email, errReauthOld)
		return reauthProof{}, false
	}
	return proof, true
}

// startReauthSession replaces the session that asked with the new one: the token first, the end of the old sign-in,
// then the cookie. It answers the failure itself and reports false.
func (h *AuthHandler) startReauthSession(w http.ResponseWriter, r *http.Request, st oidcState, user *model.User, token string, authTime time.Time) bool {
	// A sign-in is named by its auth_time: ending one of the same second would end the new one.
	if authTime.Unix() != st.AuthTime {
		if err := h.repo.EndSignIn(r.Context(), st.UserID, st.AuthTime); err != nil {
			slog.ErrorContext(r.Context(), "reauth: the end of the earlier sign-in could not be stored", "user", user.ID, "error", err)
			h.oidcFail(w, r, reauthNotStored, user.Email, err)
			return false
		}
	}
	h.signInCookie(w, token)
	return true
}

// liveSignIn is the session a request for such a sign-in comes from.
func (h *AuthHandler) liveSignIn(r *http.Request) (string, int64, bool) {
	userID, authTime, ok := security.LiveSignIn(r, h.jwtMgr, h.repo.SessionStateFor, h.cfg.AuthCookieName)
	if limit := time.Duration(h.cfg.SessionAbsoluteHours) * time.Hour; ok && limit > 0 && time.Since(time.Unix(authTime, 0)) > limit {
		return "", 0, false
	}
	return userID, authTime, ok
}
