package handler

import (
	"context"
	"encoding/json"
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
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		response.Error(w, http.StatusBadRequest, "Invalid request body")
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
		response.Error(w, http.StatusBadRequest, err.Error())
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
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		response.Error(w, http.StatusBadRequest, "Invalid request body")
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
	if user.LastFailedLogin != nil {
		state.LastFailure = *user.LastFailedLogin
	}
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
		next, locked := state.afterFailure(now, h.cfg.LoginMaxFailures, window)
		var lockedUntil *time.Time
		if !next.LockedUntil.IsZero() {
			t := next.LockedUntil
			lockedUntil = &t
		}
		if err := h.repo.SaveLoginFailure(r.Context(), user.ID, next.Failures, next.LastFailure, lockedUntil); err != nil {
			slog.Error("login lockout: save failure state", "err", err)
		}
		reason := jsonRaw(map[string]interface{}{"reason": "password_mismatch", "failures": next.Failures})
		h.writeAuditFailure(r, "user.login.failed", &user.ID, &user.Email, &user.ID, &user.Email, "password_mismatch", reason)
		if locked {
			after := jsonRaw(map[string]interface{}{"failures": next.Failures, "locked_until": next.LockedUntil.Format(time.RFC3339)})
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
	// A hash made with an older iteration count is upgraded now, while the
	// plaintext is at hand (the stored format carries its own count).
	if security.NeedsRehash(user.PasswordHash, h.cfg.PasswordHashIterations) {
		if newHash, err := security.HashPassword(req.Password, h.cfg.PasswordHashIterations); err == nil {
			if err := h.repo.UpdateUserPassword(r.Context(), user.ID, newHash); err != nil {
				slog.Warn("password rehash on login failed", "user", user.ID, "err", err)
			}
		}
	}

	permissions, err := h.repo.GetPermissionsByRoleID(r.Context(), user.RoleID)
	if err != nil {
		response.Error(w, http.StatusInternalServerError, "Failed to load permissions")
		return
	}

	// JWT carries a per-cluster permission matrix (step 06); the flat
	// `permissions` list is kept only for the UserResponse the frontend reads.
	matrix, err := h.buildPermissionMatrix(r.Context(), user.ID, permissions)
	if err != nil {
		response.Error(w, http.StatusInternalServerError, "Failed to build permissions")
		return
	}

	clusterRoles, err := h.repo.ListUserClusterRoleNames(r.Context(), user.ID)
	if err != nil {
		response.Error(w, http.StatusInternalServerError, "Failed to load cluster roles")
		return
	}
	namespaces, err := h.repo.ListUserClusterNamespaces(r.Context(), user.ID)
	if err != nil {
		response.Error(w, http.StatusInternalServerError, "Failed to load cluster roles")
		return
	}
	token, err := h.jwtMgr.CreateToken(user.ID, user.Email, user.RoleName, matrix, clusterRoles, namespaces, user.TokenVersion)
	if errors.Is(err, security.ErrTokenTooLarge) {
		slog.Warn("login: token too large", "user", user.Email, "err", err)
		h.writeAuditFailure(r, "user.login.failed", &user.ID, &user.Email, &user.ID, &user.Email, "token_too_large",
			jsonRaw(map[string]interface{}{"reason": "token_too_large", "clusters": len(clusterRoles)}))
		response.Error(w, http.StatusInternalServerError, "Sign-in token too large: too many clusters with different roles")
		return
	}
	if err != nil {
		response.Error(w, http.StatusInternalServerError, "Failed to create token")
		return
	}
	h.setAuthCookie(w, r, token)

	// successful login — actor + target 둘 다 같은 user (본인 로그인).
	h.writeAuditLog(r, "user.login.success", &user.ID, &user.Email, &user.ID, &user.Email, nil, nil)
	h.touchLastLogin(r, user)

	response.JSON(w, http.StatusOK, model.LoginResponse{
		AccessToken: token,
		TokenType:   "bearer",
		User:        user.ToResponseWithPermissions(permissions),
	})
}

// setAuthCookie stores the token in the HttpOnly session cookie (what browser
// WebSocket upgrades authenticate with).
func (h *AuthHandler) setAuthCookie(w http.ResponseWriter, r *http.Request, token string) {
	// Secure comes from configuration, not from X-Forwarded-Proto: a proxy in
	// between rewrites that header, and the deployment knows whether it is
	// reached over TLS.
	http.SetCookie(w, &http.Cookie{
		Name:     h.cfg.AuthCookieName,
		Value:    token,
		Path:     "/",
		MaxAge:   h.cfg.JWTExpiresMinutes * 60,
		HttpOnly: true,
		Secure:   h.cfg.CookieSecure,
		// Strict: the cookie never rides a cross-site request. Deep links still
		// work — the first request only fetches the SPA's static HTML.
		SameSite: http.SameSiteStrictMode,
	})
}

// clearAuthCookie removes the session cookie (same attributes as setAuthCookie
// so the browser matches it).
func (h *AuthHandler) clearAuthCookie(w http.ResponseWriter, _ *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name:     h.cfg.AuthCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   h.cfg.CookieSecure,
		SameSite: http.SameSiteStrictMode,
	})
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
	// Absolute lifetime (OWASP Session Management): a session may be refreshed
	// only for SESSION_ABSOLUTE_HOURS after the user last signed in, however
	// active it is. auth_time travels unchanged through every refresh.
	authTime := time.Unix(payload.AuthTime, 0)
	if payload.AuthTime <= 0 {
		authTime = time.Now()
	}
	// A signed-out sign-in is over however recent: answered as a session past
	// its absolute lifetime.
	if security.SignedOut(r.Context()) {
		reason := jsonRaw(map[string]interface{}{"reason": "session_signed_out", "auth_time": authTime.UTC().Format(time.RFC3339)})
		h.writeAuditFailure(r, "user.token.refresh", &user.ID, &user.Email, &user.ID, &user.Email, "session_signed_out", reason)
		h.clearAuthCookie(w, r)
		response.Error(w, http.StatusUnauthorized, "Session expired; sign in again")
		return
	}
	if limit := time.Duration(h.cfg.SessionAbsoluteHours) * time.Hour; limit > 0 && time.Since(authTime) > limit {
		reason := jsonRaw(map[string]interface{}{"reason": "session_absolute_lifetime", "auth_time": authTime.UTC().Format(time.RFC3339), "limit_hours": h.cfg.SessionAbsoluteHours})
		h.writeAuditFailure(r, "user.token.refresh", &user.ID, &user.Email, &user.ID, &user.Email, "session_absolute_lifetime", reason)
		h.clearAuthCookie(w, r)
		response.Error(w, http.StatusUnauthorized, "Session expired; sign in again")
		return
	}
	permissions, err := h.repo.GetPermissionsByRoleID(r.Context(), user.RoleID)
	if err != nil {
		response.Error(w, http.StatusInternalServerError, "Failed to load permissions")
		return
	}
	matrix, err := h.buildPermissionMatrix(r.Context(), user.ID, permissions)
	if err != nil {
		response.Error(w, http.StatusInternalServerError, "Failed to build permissions")
		return
	}
	clusterRoles, err := h.repo.ListUserClusterRoleNames(r.Context(), user.ID)
	if err != nil {
		response.Error(w, http.StatusInternalServerError, "Failed to load cluster roles")
		return
	}
	namespaces, err := h.repo.ListUserClusterNamespaces(r.Context(), user.ID)
	if err != nil {
		response.Error(w, http.StatusInternalServerError, "Failed to load cluster roles")
		return
	}
	token, err := h.jwtMgr.CreateTokenAt(user.ID, user.Email, user.RoleName, matrix, clusterRoles, namespaces, user.TokenVersion, authTime)
	if err != nil {
		response.Error(w, http.StatusInternalServerError, "Failed to create token")
		return
	}
	h.setAuthCookie(w, r, token)
	h.writeAuditLog(r, "user.token.refresh", &user.ID, &user.Email, &user.ID, &user.Email, nil, nil)

	response.JSON(w, http.StatusOK, model.LoginResponse{
		AccessToken: token,
		TokenType:   "bearer",
		User:        user.ToResponseWithPermissions(permissions),
	})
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

	// Same attributes as setAuthCookie so the browser matches the cookie it holds.
	http.SetCookie(w, &http.Cookie{
		Name:     h.cfg.AuthCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   h.cfg.CookieSecure,
		SameSite: http.SameSiteStrictMode,
	})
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
	if c, err := r.Cookie(h.cfg.AuthCookieName); err == nil && c.Value != "" {
		return c.Value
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
	permissions, err := h.repo.GetPermissionsByRoleID(r.Context(), user.RoleID)
	if err != nil {
		auth.RefuseSessionUnreadable(w)
		return
	}
	// A key's token carries what that key can do, which is what its holder asks here, and a key cut down to one cluster
	// says nothing of the owner's others.
	if payload.APIKeyID != "" {
		h.writeMe(w, user, intersectPerms(permissions, keyPermissions(payload.Perms)), payload.Perms, payload.Roles, payload.Namespaces)
		return
	}
	// The browser holds the token only as an HttpOnly cookie, so it cannot
	// read the per-cluster matrix from the JWT; hand it over here (same
	// buildPermissionMatrix the token is issued from).
	matrix, err := h.buildPermissionMatrix(r.Context(), user.ID, permissions)
	if err != nil {
		auth.RefuseSessionUnreadable(w)
		return
	}
	clusterRoles, err := h.repo.ListUserClusterRoleNames(r.Context(), user.ID)
	if err != nil {
		auth.RefuseSessionUnreadable(w)
		return
	}
	// Namespace-scoped grants: the namespace selector and the notices read
	// the same map the token carries ("ns" claim).
	clusterNamespaces, err := h.repo.ListUserClusterNamespaces(r.Context(), user.ID)
	if err != nil {
		auth.RefuseSessionUnreadable(w)
		return
	}
	h.writeMe(w, user, permissions, matrix, clusterRoles, clusterNamespaces)
}

func (h *AuthHandler) writeMe(w http.ResponseWriter, user *model.User, permissions []string, matrix auth.PermissionMatrix, roles map[string]string, namespaces map[string][]string) {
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
	}{user.ToResponseWithPermissions(permissions), matrix, roles, namespaces, h.cfg.JWTExpiresMinutes})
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
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		response.Error(w, http.StatusBadRequest, "Invalid request body")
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
	if !security.VerifyPassword(req.CurrentPassword, user.PasswordHash) {
		h.writeAuditFailure(r, "user.password.change", &payload.UserID, &user.Email, &user.ID, &user.Email, "password_mismatch", nil)
		response.JSON(w, http.StatusForbidden, map[string]string{"detail": "Invalid current password", "reason": "password_mismatch"})
		return
	}
	if err := security.ValidatePassword(req.NewPassword, user.Email, h.cfg.PasswordMinLength); err != nil {
		h.writeAuditFailure(r, "user.password.change", &payload.UserID, &user.Email, &user.ID, &user.Email, passwordRuleRefusal, nil)
		response.Error(w, http.StatusBadRequest, err.Error())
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
	if err := h.repo.UpdateUserPasswordEndingTokens(r.Context(), user.ID, newHash); err != nil {
		h.writeAuditFailure(r, "user.password.change", &user.ID, &user.Email, &user.ID, &user.Email, err.Error(), nil)
		response.InternalError(w, r, err)
		return
	}

	// Audit log
	h.writeAuditLog(r, "user.password.change", &payload.UserID, &user.Email, &user.ID, &user.Email, nil, nil)

	updated, _ := h.repo.GetUserByID(r.Context(), user.ID)
	if updated == nil {
		updated = user
	}
	if token, err := h.issueToken(r.Context(), updated); err != nil {
		slog.Error("change-password: re-issue session token", "user", updated.ID, "err", err)
	} else {
		h.setAuthCookie(w, r, token)
	}
	response.JSON(w, http.StatusOK, updated.ToResponse())
}

// issueToken builds a token for user from the current database state (role
// permissions, cluster grants, token_version) — what login and refresh issue.
func (h *AuthHandler) issueToken(ctx context.Context, user *model.User) (string, error) {
	permissions, err := h.repo.GetPermissionsByRoleID(ctx, user.RoleID)
	if err != nil {
		return "", fmt.Errorf("load permissions: %w", err)
	}
	matrix, err := h.buildPermissionMatrix(ctx, user.ID, permissions)
	if err != nil {
		return "", fmt.Errorf("build permissions: %w", err)
	}
	clusterRoles, err := h.repo.ListUserClusterRoleNames(ctx, user.ID)
	if err != nil {
		return "", fmt.Errorf("load cluster roles: %w", err)
	}
	namespaces, err := h.repo.ListUserClusterNamespaces(ctx, user.ID)
	if err != nil {
		return "", fmt.Errorf("load cluster namespaces: %w", err)
	}
	return h.jwtMgr.CreateToken(user.ID, user.Email, user.RoleName, matrix, clusterRoles, namespaces, user.TokenVersion)
}
