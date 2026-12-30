package handler

import (
	"log/slog"
	"net/http"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// recentSignInRequired is the reason of a request refused because its person proved who they are too long ago.
const recentSignInRequired = "recent_sign_in_required"

// The ways a person can prove who they are again.
const (
	proveByPassword = "password"
	proveByProvider = "oidc"
)

// recentlyProved says whether a proof at provedAt (0 = not known) is recent enough at now: at most minutes old, and
// always with minutes 0, which asks nothing.
func recentlyProved(provedAt int64, now time.Time, minutes int) bool {
	if minutes <= 0 {
		return true
	}
	return provedAt > 0 && now.Unix()-provedAt <= int64(minutes)*60
}

type recentSignInRefusal struct {
	Detail        string   `json:"detail"`
	Reason        string   `json:"reason"`
	ProvedAt      *string  `json:"proved_at"` // null = not known
	MaxAgeMinutes int      `json:"max_age_minutes"`
	Ways          []string `json:"ways"`
	// NeedsNewSignIn: none of the ways is open, and signing out and in again would help.
	NeedsNewSignIn bool `json:"needs_new_sign_in"`
}

// confirmsByPassword says whether the account can prove itself with its password: the form takes it and it holds a
// password its person chose.
func (h *AuthHandler) confirmsByPassword(user *model.User) bool {
	return confirmsByPassword(h.cfg, user)
}

func confirmsByPassword(cfg config.Config, user *model.User) bool {
	return formAccount(cfg, user) && user.PasswordHash != "" && !user.TemporaryPassword()
}

// askRecentSignIn answers 403 and reports true when the person of payload last proved who they are too long ago. It is
// asked after the request's other checks and before its first write; the caller writes the audit failure row.
func (h *AuthHandler) askRecentSignIn(w http.ResponseWriter, r *http.Request, payload auth.TokenPayload, user *model.User) bool {
	return askRecentSignIn(w, r, h.cfg, h.repo, payload, user)
}

func askRecentSignIn(w http.ResponseWriter, r *http.Request, cfg config.Config, repo *repository.Repository, payload auth.TokenPayload, user *model.User) bool {
	minutes := cfg.RecentSignInMinutes
	if recentlyProved(payload.ProvedAt, time.Now(), minutes) {
		return false
	}
	body := recentSignInRefusal{Detail: "Confirm it is you to go on", Reason: recentSignInRequired, MaxAgeMinutes: minutes, Ways: []string{}}
	if payload.ProvedAt > 0 {
		at := time.Unix(payload.ProvedAt, 0).UTC().Format(time.RFC3339)
		body.ProvedAt = &at
	}
	if confirmsByPassword(cfg, user) {
		closed, err := repo.PasswordConfirmClosed(r.Context(), user.ID)
		if err != nil {
			// the count taken before a password is compared still holds
			slog.WarnContext(r.Context(), "recent sign-in: the confirmation count could not be read", "user", user.ID, "error", err)
		}
		if !closed {
			body.Ways = append(body.Ways, proveByPassword)
		}
	}
	if cfg.OIDC.Enabled && (user.AuthSource == model.AuthSourceOIDC || user.LastSSOLoginAt != nil) {
		body.Ways = append(body.Ways, proveByProvider)
	}
	formOpen := formAccount(cfg, user) && user.PasswordHash != ""
	body.NeedsNewSignIn = len(body.Ways) == 0 && (formOpen || cfg.OIDC.Enabled)
	response.JSON(w, http.StatusForbidden, body)
	return true
}

// provedAfter adds to an audit row's fields when the person who made the change last proved who they are.
func provedAfter(payload auth.TokenPayload, fields map[string]any) map[string]any {
	if payload.ProvedAt > 0 {
		fields["proved_at"] = time.Unix(payload.ProvedAt, 0).UTC().Format(time.RFC3339)
	}
	return fields
}
