package main

import (
	"context"
	"log/slog"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
)

// adminOffEvery is how often the built-in admin's tokens are ended again while it is off: a pod of the release before,
// left by a rollout that stopped part way, can issue it new ones meanwhile.
const adminOffEvery = 10 * time.Minute

// adminOffRestore is how the built-in admin is turned on again, in the warning of no usable admin. With the password
// form closed to everyone, turning the account on opens nothing until the form is opened to it.
func adminOffRestore(passwordOff bool) string {
	set, env := "--set admin.enabled=true", "DEFAULT_ADMIN_ENABLED=true"
	if passwordOff {
		set, env = set+" --set auth.passwordLogin=admin-only", env+" PASSWORD_LOGIN=admin-only"
	}
	return "helm upgrade <release> <chart> -f <your values> " + set + " (compose: " + env + ")"
}

type adminOffStore interface {
	EndTokensOfAccount(ctx context.Context, email string) error
	UsableAdmins(ctx context.Context, rule repository.AdminRule) (repository.AdminCount, error)
	GetUserByEmail(ctx context.Context, email string) (*model.User, error)
}

// adminOffWatch is what auth-service does while admin.enabled is false: the account's tokens end, and the log says
// when no other admin can get in. The start never stops for that: the server-side ways back stay.
type adminOffWatch struct {
	store adminOffStore
	rule  repository.AdminRule
	log   *slog.Logger
	// passwordOff is PASSWORD_LOGIN=off, which the way back has to change too
	passwordOff bool
	had         bool // the last count found a usable admin who holds *
}

// start ends the account's tokens and says who is left. Its error is the end of the tokens only.
func (w *adminOffWatch) start(ctx context.Context) error {
	if err := w.store.EndTokensOfAccount(ctx, w.rule.BuiltinEmail); err != nil {
		return err
	}
	if user, err := w.store.GetUserByEmail(ctx, w.rule.BuiltinEmail); err != nil {
		w.log.Warn("built-in admin not read", "error", err)
	} else if user != nil && user.AuthSource == model.AuthSourceOIDC {
		w.log.Warn("the turned-off built-in admin account is one single sign-on made: admin.email is a real person's address", "email", w.rule.BuiltinEmail)
	}
	n, err := w.store.UsableAdmins(ctx, w.rule)
	if err != nil {
		w.log.Warn("admin.enabled is false and the usable admins could not be counted", "error", err)
		return nil
	}
	w.had = n.Full > 0
	if !w.had {
		w.warnNone(n)
		return nil
	}
	latest := ""
	if n.LatestSSOLogin != nil {
		latest = n.LatestSSOLogin.UTC().Format(time.RFC3339)
	}
	w.log.Info("the built-in admin account is off (admin.enabled: false)", "usable_admins", n.Full, "latest_admin_sso_login_at", latest)
	return nil
}

// check ends the account's tokens again and warns once when the usable admins went from some to none.
func (w *adminOffWatch) check(ctx context.Context) {
	if err := w.store.EndTokensOfAccount(ctx, w.rule.BuiltinEmail); err != nil {
		w.log.Warn("the built-in admin's tokens could not be ended", "error", err)
	}
	n, err := w.store.UsableAdmins(ctx, w.rule)
	if err != nil {
		w.log.Warn("usable admins not counted", "error", err)
		return
	}
	if w.had && n.Full == 0 {
		w.warnNone(n)
	}
	w.had = n.Full > 0
}

func (w *adminOffWatch) warnNone(n repository.AdminCount) {
	w.log.Warn("admin.enabled is false and no other admin holding every permission (*) can sign in",
		"admins_without_every_permission", n.Usable, "admins_dormant_locked", n.Dormant, "admins_without_a_way_in", n.NoWayIn,
		"admins_on_a_temporary_password", n.Temporary, "turn_it_on", adminOffRestore(w.passwordOff))
}

func (w *adminOffWatch) run(ctx context.Context, every time.Duration) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			w.check(ctx)
		}
	}
}
