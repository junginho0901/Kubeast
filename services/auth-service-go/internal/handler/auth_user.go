package handler

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// passwordRuleRefusal is the error of the failure row a password the rules refuse leaves wherever it is chosen: the
// reason only, never the password or the rule's words, which can tell part of it.
const passwordRuleRefusal = "password_rule"

// Register handles POST /auth/register. Self-service sign-up is off unless
// ALLOW_REGISTRATION is set; accounts are otherwise created by an admin.
func (h *AuthHandler) Register(w http.ResponseWriter, r *http.Request) {
	if !h.cfg.AllowRegistration {
		response.Error(w, http.StatusNotFound, "Registration is disabled")
		return
	}
	var req model.RegisterRequest
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
		return
	}

	if !strings.Contains(req.Email, "@") {
		response.Error(w, http.StatusBadRequest, "Invalid email")
		return
	}
	if err := checkAccountName(req.Email); err != nil {
		// No account behind the attempt: the row names only the address asked for.
		writeAudit(h.auditStore, r, auth.TokenPayload{}, auditEvent{action: "user.register", targetType: "user", targetEmail: req.Email, err: err})
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := security.ValidatePassword(req.Password, req.Email, h.cfg.PasswordMinLength); err != nil {
		writeAudit(h.auditStore, r, auth.TokenPayload{}, auditEvent{action: "user.register", targetType: "user", targetEmail: req.Email, err: errors.New(passwordRuleRefusal)})
		refusePassword(w, err)
		return
	}
	if msg := nameTooLong("name", req.Name, userNameMax); msg != "" {
		response.Error(w, http.StatusBadRequest, msg)
		return
	}

	// Validate Team against organizations if provided
	if req.Team != nil && strings.TrimSpace(*req.Team) != "" {
		if ok, _ := h.repo.OrganizationExists(r.Context(), "team", strings.TrimSpace(*req.Team)); !ok {
			response.Error(w, http.StatusBadRequest, "Invalid Team value")
			return
		}
	}

	existing, _ := h.repo.GetUserByEmail(r.Context(), req.Email)
	if existing != nil {
		response.Error(w, http.StatusConflict, "Email already exists")
		return
	}

	hash, err := security.HashPassword(req.Password, h.cfg.PasswordHashIterations)
	if err != nil {
		response.Error(w, http.StatusInternalServerError, "Failed to hash password")
		return
	}

	pendingRole, err := h.repo.GetRoleByName(r.Context(), "Pending")
	if err != nil || pendingRole == nil {
		response.Error(w, http.StatusInternalServerError, "Failed to resolve pending role")
		return
	}

	now := time.Now().UTC()
	user := &model.User{
		ID:           uuid.New().String(),
		Name:         req.Name,
		Email:        req.Email,
		Team:         req.Team,
		RoleID:       pendingRole.ID,
		RoleName:     pendingRole.Name,
		PasswordHash: hash,
		SelfSignedUp: true, // a provider's sign-in reaching it while it waits takes it over (selfSignUpToMove)
		CreatedAt:    now,
		UpdatedAt:    now,
	}

	err = h.repo.CreateUser(r.Context(), user)
	// Self-registration: the new account is both actor and target.
	writeAudit(h.auditStore, r, auth.TokenPayload{UserID: user.ID, Email: user.Email}, auditEvent{
		action: "user.register", targetType: "user", targetID: user.ID, targetEmail: user.Email,
		after: map[string]any{"name": user.Name, "email": user.Email, "role": user.RoleName, "team": derefStr(user.Team)}, err: err,
	})
	if err != nil {
		response.InternalError(w, r, err)
		return
	}

	response.JSON(w, http.StatusOK, user.ToResponse())
}

// Login handles POST /auth/login
//
// Audit 정책: 성공 / 실패 둘 다 기록. 실패 사유는 generic ("Invalid credentials"
// — 사용자 존재 / 비밀번호 일치 여부 둘 다 같은 메시지) 이지만 audit log 에는
// 어떤 단계에서 실패인지 구분 (user_not_found vs password_mismatch) 저장 — security
// 분석 시 brute force 패턴 (특정 email 에 password_mismatch 다발) 탐지용.
func (h *AuthHandler) Login(w http.ResponseWriter, r *http.Request) {
	var req model.LoginRequest
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
		return
	}

	if req.Email == "" {
		response.Error(w, http.StatusBadRequest, "Email required")
		return
	}

	// With OIDC in place the password form is the break-glass path only.
	if !passwordLoginAllowed(h.cfg, req.Email) {
		email := req.Email
		reason := jsonRaw(map[string]interface{}{"reason": "password_login_disabled"})
		h.writeAuditFailure(r, "user.login.failed", nil, nil, nil, &email, "password_login_disabled", reason)
		response.Error(w, http.StatusForbidden, "Password login is disabled; use single sign-on")
		return
	}

	user, err := h.repo.GetUserByEmail(r.Context(), req.Email)
	if err != nil || user == nil {
		// Spend the same hashing work as a real check so an unknown email is
		// not distinguishable from a wrong password by response time (L18).
		security.VerifyPassword(req.Password, h.dummyPasswordHash())
		// failed login — user not found. actorID 없음 (인증 안 됐으니).
		// email 은 target_email 로 기록 (실제 존재 여부 정보 노출 안 되도록
		// actor 자리에는 안 둠).
		email := req.Email
		reason := jsonRaw(map[string]interface{}{"reason": "user_not_found"})
		h.writeAuditFailure(r, "user.login.failed", nil, nil, nil, &email, "user_not_found", reason)
		response.Error(w, http.StatusUnauthorized, "Invalid credentials")
		return
	}

	// The built-in admin turned off answers as a wrong password does, after the same hashing work, and counts nothing
	// toward the lockout.
	if h.refusesTurnedOffAdmin(req.Password, user) {
		reason := jsonRaw(map[string]interface{}{"reason": builtinAdminOffReason})
		h.writeAuditFailure(r, "user.login.failed", &user.ID, &user.Email, &user.ID, &user.Email, builtinAdminOffReason, reason)
		response.Error(w, http.StatusUnauthorized, "Invalid credentials")
		return
	}

	// An account the provider made or took over from a self sign-up signs in there, and a password it holds (an earlier
	// version's reset gave it one) does not open it. The answer is a wrong password's after the same hashing work, so
	// it tells no one which accounts sign in through the provider, and no failure is counted toward the lockout, which
	// guards only this form.
	if h.refusesForSingleSignOn(req.Password, user) {
		reason := jsonRaw(map[string]interface{}{"reason": signInRefusedSingleSignOn, "auth_source": user.AuthSource})
		h.writeAuditFailure(r, "user.login.failed", &user.ID, &user.Email, &user.ID, &user.Email, signInRefusedSingleSignOn, reason)
		response.Error(w, http.StatusUnauthorized, "Invalid credentials")
		return
	}

	// An account the dormant sweeper locked refuses the password until an
	// admin unlocks it; same generic 401, the audit row carries the reason.
	if user.DormantLockedAt != nil {
		reason := jsonRaw(map[string]interface{}{"reason": "dormant", "dormant_locked_at": user.DormantLockedAt.UTC().Format(time.RFC3339)})
		h.writeAuditFailure(r, "user.login.failed", &user.ID, &user.Email, &user.ID, &user.Email, "dormant", reason)
		response.Error(w, http.StatusUnauthorized, "Invalid credentials")
		return
	}

	// H13: a locked account refuses the password without checking it. The
	// response is the same generic 401 as a wrong password so the lock state
	// is not observable from outside; the audit row carries the reason.
	now := time.Now().UTC()
	state := lockoutState{Failures: user.FailedLogins}
	if user.LockedUntil != nil {
		state.LockedUntil = *user.LockedUntil
	}
	if state.isLocked(now) {
		reason := jsonRaw(map[string]interface{}{"reason": "locked", "locked_until": state.LockedUntil.Format(time.RFC3339)})
		h.writeAuditFailure(r, "user.login.failed", &user.ID, &user.Email, &user.ID, &user.Email, "locked", reason)
		response.Error(w, http.StatusUnauthorized, "Invalid credentials")
		return
	}
	if !security.VerifyPassword(req.Password, user.PasswordHash) {
		// failed login — password mismatch. user 존재는 확인됨 → actor 자리에 기록.
		window := time.Duration(h.cfg.LoginLockoutMinutes) * time.Minute
		failures, lockedUntil, err := h.repo.CountLoginFailure(r.Context(), user.ID, now, now.Add(-window), now.Add(window), h.cfg.LoginMaxFailures)
		if err != nil {
			slog.Error("login lockout: count failure", "err", err)
		}
		reason := jsonRaw(map[string]interface{}{"reason": "password_mismatch", "failures": failures})
		h.writeAuditFailure(r, "user.login.failed", &user.ID, &user.Email, &user.ID, &user.Email, "password_mismatch", reason)
		if h.cfg.LoginMaxFailures > 0 && failures >= h.cfg.LoginMaxFailures && lockedUntil != nil {
			after := jsonRaw(map[string]interface{}{"failures": failures, "locked_until": lockedUntil.UTC().Format(time.RFC3339)})
			h.writeAuditFailure(r, "user.login.locked", &user.ID, &user.Email, &user.ID, &user.Email, "too_many_failures", after)
		}
		response.Error(w, http.StatusUnauthorized, "Invalid credentials")
		return
	}
	if state.Failures > 0 || !state.LockedUntil.IsZero() {
		if err := h.repo.ResetLoginFailures(r.Context(), user.ID); err != nil {
			slog.Error("login lockout: reset", "err", err)
		}
	}
	// Whoever signs in with the password may confirm with it again.
	if err := h.repo.ClearPasswordConfirmAccount(r.Context(), user.ID); err != nil {
		slog.Error("password confirm: clear at sign-in", "user", user.ID, "err", err)
	}
	// A hash made with an older iteration count is upgraded now, while the
	// plaintext is at hand (the stored format carries its own count).
	if security.NeedsRehash(user.PasswordHash, h.cfg.PasswordHashIterations) {
		if newHash, err := security.HashPassword(req.Password, h.cfg.PasswordHashIterations); err == nil {
			written, err := h.repo.RehashPassword(r.Context(), user.ID, user.PasswordHash, newHash)
			if err != nil {
				slog.Warn("password rehash on login failed", "user", user.ID, "err", err)
			} else if written {
				// What follows asks about, and writes over, the hash the account holds now.
				if user.TemporaryPassword() {
					mark := model.PasswordMark(newHash)
					user.TempPasswordOf = &mark
				}
				user.PasswordHash = newHash
			}
		}
	}

	// A temporary password opens no session until the person has chosen their own.
	user, done := h.temporaryPasswordStep(w, r, user, req, now)
	if done {
		return
	}

	// JWT carries a per-cluster permission matrix (step 06); the flat
	// `permissions` list is kept only for the UserResponse the frontend reads.
	permissions, grants, err := h.userGrants(r.Context(), user)
	if err != nil {
		response.Error(w, http.StatusInternalServerError, "Failed to load permissions")
		return
	}
	token, err := h.jwtMgr.CreateSessionToken(user.ID, user.Email, user.RoleName, grants.Perms, grants.Roles, grants.Namespaces, user.TokenVersion, time.Time{}, time.Now())
	if errors.Is(err, security.ErrTokenTooLarge) {
		slog.Warn("login: token too large", "user", user.Email, "err", err)
		h.writeAuditFailure(r, "user.login.failed", &user.ID, &user.Email, &user.ID, &user.Email, "token_too_large",
			jsonRaw(map[string]interface{}{"reason": "token_too_large", "clusters": len(grants.Roles)}))
		response.Error(w, http.StatusInternalServerError, "Sign-in token too large: too many clusters with different roles")
		return
	}
	if err != nil {
		response.Error(w, http.StatusInternalServerError, "Failed to create token")
		return
	}
	h.signInCookie(w, token)

	// successful login — actor + target 둘 다 같은 user (본인 로그인).
	h.writeAuditLog(r, "user.login.success", &user.ID, &user.Email, &user.ID, &user.Email, nil, nil)
	h.touchLastLogin(r, user)

	response.JSON(w, http.StatusOK, model.LoginResponse{User: user.ToResponseWithPermissions(permissions)})
}

// setAuthCookie stores a sign-in's token re-issued (a refresh, a password change) in the session cookie, which browser
// WebSocket upgrades authenticate with too. A cookie under the plain name stays beside the first __Host- one, so a pod
// of the release before, still serving during an upgrade, goes on taking it; it is removed once the request shows the
// browser holds both.
func (h *AuthHandler) setAuthCookie(w http.ResponseWriter, r *http.Request, token string) {
	// Secure, and with it the __Host- name, comes from configuration, not from X-Forwarded-Proto: a proxy in between
	// rewrites that header, and the deployment knows whether it is reached over TLS.
	auth.SetSessionCookie(w, h.cfg.AuthCookieName, token, h.cfg.JWTExpiresMinutes*60, h.cfg.CookieSecure)
	if auth.HasBothSessionCookies(r, h.cfg.AuthCookieName) {
		auth.ClearPlainSessionCookie(w, h.cfg.AuthCookieName, h.cfg.CookieSecure)
	}
}

// signInCookie stores a new sign-in's token and removes the cookie under the plain name, so that an earlier person's
// cookie there is not used by a pod of the release before.
func (h *AuthHandler) signInCookie(w http.ResponseWriter, token string) {
	auth.SetSessionCookie(w, h.cfg.AuthCookieName, token, h.cfg.JWTExpiresMinutes*60, h.cfg.CookieSecure)
	auth.ClearPlainSessionCookie(w, h.cfg.AuthCookieName, h.cfg.CookieSecure)
}

// clearAuthCookie removes the session cookie under both of its names.
func (h *AuthHandler) clearAuthCookie(w http.ResponseWriter, _ *http.Request) {
	auth.ClearSessionCookie(w, h.cfg.AuthCookieName, h.cfg.CookieSecure)
}

// Refresh handles POST /auth/refresh: re-issues a token for the caller from
// the current database state (role, cluster grants, token_version), so a
// change made after login takes effect without a password prompt and the
// browser session slides as long as the user stays active. The current token
// must still be valid (the auth middleware checks signature, expiry and tv)
// and its sign-in not signed out (the middleware marks it, security.SignedOut).
// It does not ask how the account signs in, as Login does: a token names no
// sign-in method, and an account the provider made gets its sessions there.
func (h *AuthHandler) Refresh(w http.ResponseWriter, r *http.Request) {
	payload, ok := auth.FromContext(r.Context())
	if !ok {
		response.Error(w, http.StatusUnauthorized, "Unauthorized")
		return
	}
	// A token issued for an API key is not a session: the client exchanges
	// the key again instead (api_keys.go), so the key's scope and the user's
	// current role are re-read every time.
	if payload.APIKeyID != "" {
		response.Error(w, http.StatusUnauthorized, "API key tokens cannot be refreshed; exchange the key again")
		return
	}
	user, err := h.repo.GetUserByID(r.Context(), payload.UserID)
	if err != nil {
		auth.RefuseSessionUnreadable(w)
		return
	}
	if user == nil {
		response.Error(w, http.StatusUnauthorized, "User not found")
		return
	}
	// Absolute lifetime (OWASP Session Management): a session may be refreshed only for SESSION_ABSOLUTE_HOURS after
	// the user last signed in, however active it is. auth_time travels unchanged through every refresh.
	if h.refuseReissue(w, r, payload, user, "user.token.refresh") {
		return
	}
	authTime := signedInAt(payload)
	permissions, grants, err := h.userGrants(r.Context(), user)
	if err != nil {
		response.Error(w, http.StatusInternalServerError, "Failed to load permissions")
		return
	}
	token, err := h.jwtMgr.CreateSessionToken(user.ID, user.Email, user.RoleName, grants.Perms, grants.Roles, grants.Namespaces, user.TokenVersion, authTime, provedAt(payload))
	if err != nil {
		response.Error(w, http.StatusInternalServerError, "Failed to create token")
		return
	}
	h.setAuthCookie(w, r, token)
	h.writeAuditLog(r, "user.token.refresh", &user.ID, &user.Email, &user.ID, &user.Email, nil, nil)

	response.JSON(w, http.StatusOK, model.LoginResponse{User: user.ToResponseWithPermissions(permissions)})
}

// refuseBuiltinAdminOff ends a session of the built-in admin while it is turned off, where a token would be issued
// again: 401, the cookie cleared and a failure row of the action.
func (h *AuthHandler) refuseBuiltinAdminOff(w http.ResponseWriter, r *http.Request, user *model.User, action string) bool {
	if !BuiltinAdminOff(h.cfg, user.Email) {
		return false
	}
	h.writeAuditFailure(r, action, &user.ID, &user.Email, &user.ID, &user.Email, builtinAdminOffReason,
		jsonRaw(map[string]interface{}{"reason": builtinAdminOffReason}))
	h.clearAuthCookie(w, r)
	response.Error(w, http.StatusUnauthorized, "Session expired; sign in again")
	return true
}

// Logout handles POST /auth/logout
//
// Audit 정책: cookie 의 JWT 에서 user 정보 추출해 기록. cookie 없거나 서명이 틀리면
// audit 없이 진행 (silent logout). 세션 종료는 보안 사고 대응 timeline 의 마지막
// 지점이라 누락 시 "user 가 언제까지 활동" 추적 어렵다.
//
// When the person asked to sign out, the sign-in the token belongs to ends on
// the server too (ended_sign_ins): refresh refuses its tokens, every service
// refuses its requests and its open terminals, followed logs and live lists
// end at their next check. The console's own sign-out after a refused request
// sends end_sign_in=false and only clears the cookie; a request without it
// ends the sign-in. A token an API key was exchanged for and a system token
// belong to no sign-in.
func (h *AuthHandler) Logout(w http.ResponseWriter, r *http.Request) {
	// Public route (no auth middleware): the session may already be expired
	// and logout must still succeed. The actor and the sign-in are read from
	// the token the browser or client sends — signature checked, expiry
	// ignored, since a connection held open outlives its token — so the audit
	// row names who signed out. A token whose signature is not ours ends
	// nothing.
	if tokenStr := h.sessionToken(r); tokenStr != "" {
		if claims, err := h.jwtMgr.ClaimsIgnoringExpiry(tokenStr); err == nil {
			userID, _ := claims["sub"].(string)
			email, _ := claims["email"].(string)
			h.endSignIn(r, userID, email, security.SignInTime(claims), r.URL.Query().Get("end_sign_in") != "false")
		}
	}

	h.clearAuthCookie(w, r)
	response.JSON(w, http.StatusOK, map[string]bool{"success": true})
}

// endSignIn writes the user.logout row and, when end is set, records the end
// of the user's sign-in at signIn; the row says whether it ended
// (sign_in_ended). The browser is signed out whether or not the end could be
// stored (its cookie is cleared all the same, and refusing would keep the
// person signed in on that browser while the database is down); a failure is
// logged and its row says so.
func (h *AuthHandler) endSignIn(r *http.Request, userID, email string, signIn int64, end bool) {
	if userID == "" || signIn <= 0 {
		h.writeAuditLog(r, "user.logout", &userID, &email, &userID, &email, nil, nil)
		return
	}
	at := time.Unix(signIn, 0).UTC().Format(time.RFC3339)
	if !end {
		h.writeAuditLog(r, "user.logout", &userID, &email, &userID, &email, nil, jsonRaw(map[string]interface{}{"auth_time": at, "sign_in_ended": false}))
		return
	}
	if err := h.repo.EndSignIn(r.Context(), userID, signIn); err != nil {
		slog.ErrorContext(r.Context(), "sign-out: the end of the sign-in could not be stored; its other tokens and connections go on", "user", email, "error", err)
		h.writeAuditFailure(r, "user.logout", &userID, &email, &userID, &email, "sign_in_end_not_stored", jsonRaw(map[string]interface{}{"auth_time": at, "sign_in_ended": false}))
		return
	}
	h.writeAuditLog(r, "user.logout", &userID, &email, &userID, &email, nil, jsonRaw(map[string]interface{}{"auth_time": at, "sign_in_ended": true}))
}

// sessionToken returns the raw session token from the cookie or the
// Authorization header ("" when neither is present).
func (h *AuthHandler) sessionToken(r *http.Request) string {
	if token, err := auth.SessionCookieToken(r, h.cfg.AuthCookieName); err == nil && token != "" {
		return token
	}
	if hdr := r.Header.Get("Authorization"); strings.HasPrefix(hdr, "Bearer ") {
		return strings.TrimPrefix(hdr, "Bearer ")
	}
	return ""
}

// JWKS handles GET /auth/jwks.json and /auth/.well-known/jwks.json
func (h *AuthHandler) JWKS(w http.ResponseWriter, r *http.Request) {
	response.JSON(w, http.StatusOK, h.jwtMgr.JWKS())
}

// Me handles GET /auth/me
func (h *AuthHandler) Me(w http.ResponseWriter, r *http.Request) {
	payload, ok := auth.FromContext(r.Context())
	if !ok {
		response.Error(w, http.StatusUnauthorized, "Unauthorized")
		return
	}

	user, err := h.repo.GetUserByID(r.Context(), payload.UserID)
	if err != nil {
		auth.RefuseSessionUnreadable(w)
		return
	}
	if user == nil {
		response.Error(w, http.StatusUnauthorized, "User not found")
		return
	}

	// Each read below is the person's access: one that failed answers 503 like the account read above, never an answer
	// with less access than the person has, which the console would draw as a change of access.
	// A key's token carries what that key can do, which is what its holder asks here, and a key cut down to one cluster
	// says nothing of the owner's others.
	if payload.APIKeyID != "" {
		permissions, err := h.repo.GetPermissionsByRoleID(r.Context(), user.RoleID)
		if err != nil {
			auth.RefuseSessionUnreadable(w)
			return
		}
		h.writeMe(w, user, intersectPerms(permissions, keyPermissions(payload.Perms)), payload.Perms, payload.Roles, payload.Namespaces, nil)
		return
	}
	// The browser holds the token only as an HttpOnly cookie, so it cannot read the per-cluster matrix from the JWT;
	// hand it over here (the same grants the token is issued from, and the services read for a token that holds none),
	// with the namespace-scoped grants the namespace selector and the notices read.
	permissions, grants, addons, err := h.userGrantsAndAddons(r.Context(), user)
	if err != nil {
		auth.RefuseSessionUnreadable(w)
		return
	}
	h.writeMe(w, user, permissions, grants.Perms, grants.Roles, grants.Namespaces, &addons)
}

func (h *AuthHandler) writeMe(w http.ResponseWriter, user *model.User, permissions []string, matrix auth.PermissionMatrix, roles map[string]string, namespaces map[string][]string, addons *map[string][]string) {
	if matrix == nil {
		matrix = auth.PermissionMatrix{}
	}
	if roles == nil {
		roles = map[string]string{}
	}
	if namespaces == nil {
		namespaces = map[string][]string{}
	}
	response.JSON(w, http.StatusOK, struct {
		model.UserResponse
		PermissionsMatrix auth.PermissionMatrix `json:"permissions_matrix"`
		ClusterRoles      map[string]string     `json:"cluster_roles"`
		ClusterNamespaces map[string][]string   `json:"cluster_namespaces"`
		TokenTTLMinutes   int                   `json:"token_ttl_minutes"`
		// ClusterAddons is left out of the answer to an API key's token.
		ClusterAddons *map[string][]string `json:"cluster_addons,omitempty"`
	}{h.ownAnswer(user, permissions), matrix, roles, namespaces, h.cfg.JWTExpiresMinutes, addons})
}

// ownAnswer is the account as its own person reads it.
func (h *AuthHandler) ownAnswer(user *model.User, permissions []string) model.UserResponse {
	resp := user.ToResponseWithPermissions(permissions)
	h.tempFields(&resp, user)
	return resp
}

// passwordChangeRefusedSingleSignOn is the error of a change refused for an account the password form does not open.
const passwordChangeRefusedSingleSignOn = "single_sign_on_account"

// ChangePassword handles POST /auth/change-password
func (h *AuthHandler) ChangePassword(w http.ResponseWriter, r *http.Request) {
	payload, ok := auth.FromContext(r.Context())
	if !ok {
		response.Error(w, http.StatusUnauthorized, "Unauthorized")
		return
	}

	var req model.ChangePasswordRequest
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
		return
	}

	if req.CurrentPassword == "" {
		response.Error(w, http.StatusBadRequest, "Current password required")
		return
	}
	user, err := h.repo.GetUserByID(r.Context(), payload.UserID)
	if err != nil {
		auth.RefuseSessionUnreadable(w)
		return
	}
	if user == nil {
		response.Error(w, http.StatusUnauthorized, "User not found")
		return
	}
	if h.refuseReissue(w, r, payload, user, "user.password.change") {
		return
	}
	// An account the password form refuses signs in at the provider: a password it holds is not one it changes, as an
	// admin's reset gives it none.
	if !SignsInWithPassword(h.cfg, user) {
		h.writeAuditFailure(r, "user.password.change", &payload.UserID, &user.Email, &user.ID, &user.Email, passwordChangeRefusedSingleSignOn,
			jsonRaw(map[string]interface{}{"auth_source": user.AuthSource}))
		response.Error(w, http.StatusBadRequest, "Cannot change the password of an account that signs in through single sign-on")
		return
	}

	// The person first: a session that does not know the current password learns nothing of the rules.
	// A wrong current password is a 403 with its reason, not a 401: the console
	// reads a 401 as the sign-in being over. It counts toward no login lockout.
	if !h.confirmPassword(w, r, payload, user, req.CurrentPassword, "user.password.change") {
		return
	}
	// Keeping the temporary password as one's own would leave the one who set it knowing it.
	if user.TemporaryPassword() && req.NewPassword == req.CurrentPassword {
		h.writeAuditFailure(r, "user.password.change", &payload.UserID, &user.Email, &user.ID, &user.Email, model.LoginPasswordUnchanged, nil)
		refuseSignIn(w, http.StatusBadRequest, model.LoginPasswordUnchanged, "Choose a password other than the temporary one")
		return
	}
	if err := security.ValidatePassword(req.NewPassword, user.Email, h.cfg.PasswordMinLength); err != nil {
		h.writeAuditFailure(r, "user.password.change", &payload.UserID, &user.Email, &user.ID, &user.Email, passwordRuleRefusal, nil)
		refusePassword(w, err)
		return
	}

	newHash, err := security.HashPassword(req.NewPassword, h.cfg.PasswordHashIterations)
	if err != nil {
		response.Error(w, http.StatusInternalServerError, "Failed to hash password")
		return
	}

	// Other sessions of this user must log in again with the new password:
	// bumping token_version invalidates every token issued so far, including
	// the one this request came with, so the caller gets a fresh one in the
	// session cookie right here (a later /auth/refresh with the old token
	// would be refused the same way).
	version, changed, err := h.repo.UpdateUserPasswordEndingTokens(r.Context(), user.ID, user.PasswordHash, newHash, user.TokenVersion)
	if err != nil {
		h.writeAuditFailure(r, "user.password.change", &user.ID, &user.Email, &user.ID, &user.Email, err.Error(), nil)
		response.InternalError(w, r, err)
		return
	}
	if !changed {
		h.writeAuditFailure(r, "user.password.change", &payload.UserID, &user.Email, &user.ID, &user.Email, reasonChangedMeanwhile, nil)
		refuseChangedMeanwhile(w)
		return
	}

	// Audit log
	h.writeAuditLog(r, "user.password.change", &payload.UserID, &user.Email, &user.ID, &user.Email, nil, nil)

	// The token is made with the token_version this request wrote, not with one read again: a reset that came in
	// between ends it.
	kept := *user
	kept.PasswordHash, kept.TempPasswordSetAt, kept.TempPasswordOf = newHash, nil, nil
	kept.TokenVersion = version
	updated := &kept
	if token, err := h.issueToken(r.Context(), updated, version, signedInAt(payload), provedAt(payload)); err != nil {
		slog.Error("change-password: re-issue session token", "user", updated.ID, "err", err)
	} else {
		h.setAuthCookie(w, r, token)
	}
	response.JSON(w, http.StatusOK, updated.ToResponse())
}

// reasonChangedMeanwhile is what a write of one's own password says when the account changed between the read and it.
const reasonChangedMeanwhile = "changed_meanwhile"

func refuseChangedMeanwhile(w http.ResponseWriter) {
	response.JSON(w, http.StatusConflict, map[string]string{
		"detail": "The account changed in the meantime, so nothing was saved. Try again", "reason": reasonChangedMeanwhile})
}

// issueToken builds a token for user from the current database state (role
// permissions, cluster grants) for a session that goes on: tokenVersion is the one the request read or wrote, and
// authTime and provedAt are the session's.
func (h *AuthHandler) issueToken(ctx context.Context, user *model.User, tokenVersion int, authTime, provedAt time.Time) (string, error) {
	_, grants, err := h.userGrants(ctx, user)
	if err != nil {
		return "", fmt.Errorf("load grants: %w", err)
	}
	return h.jwtMgr.CreateSessionToken(user.ID, user.Email, user.RoleName, grants.Perms, grants.Roles, grants.Namespaces, tokenVersion, authTime, provedAt)
}
