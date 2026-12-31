package handler

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/google/uuid"
	"golang.org/x/oauth2"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// OIDC login: one provider chosen by configuration (Keycloak, Google, any
// OpenID Connect issuer with discovery). Server-side authorization code flow
// with PKCE (RFC 9700); the browser only follows redirects and ends up with
// the same HttpOnly session cookie a password login sets. Claims → email,
// name, groups; groups → Kubeast role and per-cluster grants.

const (
	oidcStateCookie = "kubeast.oidc"
	oidcStateTTL    = 10 * time.Minute
)

// stateCookie is the state cookie's name and path. A Secure one takes the __Host- prefix, which asks for Path=/, so
// another host of the site cannot plant its own state and sign a person in to its account.
func (h *AuthHandler) stateCookie() (name, path string) {
	if h.cfg.CookieSecure {
		return auth.HostCookiePrefix + oidcStateCookie, "/"
	}
	return oidcStateCookie, "/api/v1/auth/oidc"
}

// oidcClient holds the lazily discovered provider (discovery needs the
// network, so it is not done at startup and a provider outage does not stop
// the service).
type oidcClient struct {
	cfg      config.OIDCConfig
	mu       sync.Mutex
	provider *oidc.Provider
	oauth    *oauth2.Config
}

func newOIDCClient(cfg config.OIDCConfig) *oidcClient {
	return &oidcClient{cfg: cfg}
}

func (c *oidcClient) get(ctx context.Context) (*oidc.Provider, *oauth2.Config, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.provider != nil {
		return c.provider, c.oauth, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	// The provider keeps this client for its keys (go-oidc's remote key set), which come without RSA keys under 2048 bits.
	ctx = oidc.ClientContext(ctx, &http.Client{Transport: security.DropSmallRSAKeys(http.DefaultTransport)})
	p, err := oidc.NewProvider(ctx, c.cfg.IssuerURL)
	if err != nil {
		return nil, nil, fmt.Errorf("oidc discovery %s: %w", c.cfg.IssuerURL, err)
	}
	scopes := []string{oidc.ScopeOpenID}
	for _, s := range c.cfg.Scopes {
		if s = strings.TrimSpace(s); s != "" && s != oidc.ScopeOpenID {
			scopes = append(scopes, s)
		}
	}
	c.provider = p
	c.oauth = &oauth2.Config{
		ClientID:     c.cfg.ClientID,
		ClientSecret: c.cfg.ClientSecret,
		Endpoint:     p.Endpoint(),
		RedirectURL:  c.cfg.RedirectURL,
		Scopes:       scopes,
	}
	return c.provider, c.oauth, nil
}

// oidcState is what the login step remembers across the redirect, in an
// HMAC-signed cookie: CSRF state, ID-token nonce, PKCE verifier, the page to
// return to, and an expiry.
type oidcState struct {
	State    string `json:"s"`
	Nonce    string `json:"n"`
	Verifier string `json:"v"`
	Next     string `json:"next,omitempty"`
	Exp      int64  `json:"exp"`
	// Of a sign-in that asks again who a signed-in person is (reauth.go): who asked, and from which sign-in.
	UserID   string `json:"reauth_user,omitempty"`
	AuthTime int64  `json:"reauth_auth_time,omitempty"`
}

func signState(key []byte, st oidcState) (string, error) {
	// no HTML escaping: it makes six bytes of each & of a return address, and the value goes into no HTML
	var payload bytes.Buffer
	enc := json.NewEncoder(&payload)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(st); err != nil {
		return "", err
	}
	body := base64.RawURLEncoding.EncodeToString(payload.Bytes())
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(body))
	return body + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil)), nil
}

func verifyState(key []byte, cookie string, now time.Time) (oidcState, error) {
	var st oidcState
	body, sig, ok := strings.Cut(cookie, ".")
	if !ok {
		return st, errors.New("malformed state cookie")
	}
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(body))
	want, err := base64.RawURLEncoding.DecodeString(sig)
	if err != nil || !hmac.Equal(want, mac.Sum(nil)) {
		return st, errors.New("state cookie signature mismatch")
	}
	payload, err := base64.RawURLEncoding.DecodeString(body)
	if err != nil {
		return st, err
	}
	if err := json.Unmarshal(payload, &st); err != nil {
		return st, err
	}
	if now.Unix() > st.Exp {
		return st, errors.New("state cookie expired")
	}
	return st, nil
}

func randomToken() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

const maxNextBytes = 2000

// maxCookieBytes is what a browser keeps of a cookie's name and value; a longer one it drops.
const maxCookieBytes = 4096

var (
	errReauthAccount = errors.New("the provider signed in another account than the one that asked")
	errReauthOld     = errors.New("the provider's auth_time is not recent: it did not ask the person again")
)

// safeNext keeps only a same-origin path so the login cannot be turned into an
// open redirect.
func safeNext(raw string) string {
	// a longer one would not fit the state cookie (the sign-in page keeps a long address itself)
	if raw == "" || len(raw) > maxNextBytes || !strings.HasPrefix(raw, "/") || strings.HasPrefix(raw, "//") || strings.HasPrefix(raw, "/\\") {
		return "/"
	}
	if u, err := url.Parse(raw); err != nil || u.Host != "" || u.Scheme != "" {
		return "/"
	}
	return raw
}

// authTimeAhead is how far after iat an auth_time still counts.
const authTimeAhead = 10 * time.Minute

// providerProvedAt is when the provider says the person last proved who they are, on this process's clock: as long
// before now as auth_time is before the ID token's issue time, both of them the provider's clock (Entra ID dates iat
// some minutes early, so a difference below 0 is 0). Zero (not known) without an auth_time that is a number above 0,
// and with one more than authTimeAhead after iat, which is no time of an authentication (milliseconds, say).
func providerProvedAt(raw map[string]any, issuedAt, now time.Time) time.Time {
	at, ok := raw["auth_time"].(float64)
	if !ok || at <= 0 {
		return time.Time{}
	}
	if at-float64(issuedAt.Unix()) > authTimeAhead.Seconds() {
		return time.Time{}
	}
	ago := max(float64(issuedAt.Unix())-at, 0)
	if ago >= float64(now.Unix()) {
		return time.Time{}
	}
	return now.Add(-time.Duration(ago) * time.Second)
}

// oidcClaims is what the callback extracts from the ID token.
type oidcClaims struct {
	Email         string
	EmailVerified *bool
	Name          string
	Groups        []string
	// TeamGroups are groups of a Google or Graph lookup that only the team sync takes (Groups holds the ones the role
	// and cluster mappings use, so the audit rows that list a person's groups stay short).
	TeamGroups []string
	HasGroups  bool // the groups claim was present (empty list still counts)
	// GroupsElsewhere: _claim_names names the groups claim (a distributed claim, OpenID Connect Core 5.6.2), as Entra
	// ID sends in place of the groups of a person in more than 200, so the token does not say which groups they are.
	GroupsElsewhere bool
}

func extractClaims(raw map[string]any, cfg config.OIDCConfig) oidcClaims {
	c := oidcClaims{}
	if v, ok := raw[cfg.EmailClaim].(string); ok {
		c.Email = strings.ToLower(strings.TrimSpace(v))
	}
	if v, ok := raw["email_verified"].(bool); ok {
		c.EmailVerified = &v
	}
	if v, ok := raw[cfg.NameClaim].(string); ok {
		c.Name = strings.TrimSpace(v)
	}
	if v, ok := raw[cfg.GroupsClaim]; ok {
		c.HasGroups = true
		switch g := v.(type) {
		case []any:
			for _, x := range g {
				if s, ok := x.(string); ok && s != "" {
					c.Groups = append(c.Groups, s)
				}
			}
		case string: // some providers send a single group as a string
			if g != "" {
				c.Groups = []string{g}
			}
		}
	}
	if names, ok := raw["_claim_names"].(map[string]any); ok && cfg.GroupsClaim != "" {
		_, c.GroupsElsewhere = names[cfg.GroupsClaim]
	}
	return c
}

// groupsOverage is the error of a sign-in whose ID token says the groups claim is elsewhere (GroupsElsewhere): the
// role and the cluster grants would be worked out without the person's groups, so the sign-in is refused.
func groupsOverage(claim string) error {
	return fmt.Errorf("the ID token names claim %q in _claim_names instead of carrying it (Entra ID does so for a person in more than 200 groups), so the person's groups are unknown: "+
		"have the provider send only the groups assigned to the application, or app roles with auth.oidc.claims.groups set to roles", claim)
}

// nameTakenByPasswordAccount says whether a provider's name that is no address matches an account made with a password
// and still holding one, such as the chart's admin. An address is the provider's to vouch for (email_verified,
// allowedDomains), but with claims.email on a username anyone who may pick that name would be handed the account. An
// account the provider made is its own, and a name nobody holds yet makes a new one.
func (h *AuthHandler) nameTakenByPasswordAccount(ctx context.Context, name string) (bool, error) {
	if strings.Contains(name, "@") {
		return false, nil
	}
	user, err := h.repo.GetUserByEmail(ctx, name)
	if err != nil || user == nil {
		return false, err
	}
	return user.AuthSource != model.AuthSourceOIDC && user.PasswordHash != "", nil
}

func domainAllowed(email string, allowed []string) bool {
	if len(allowed) == 0 {
		return true
	}
	_, domain, ok := strings.Cut(email, "@")
	if !ok {
		return false
	}
	for _, d := range allowed {
		if strings.EqualFold(strings.TrimSpace(d), domain) {
			return true
		}
	}
	return false
}

// rolePrecedence orders roles so a user in several mapped groups gets the
// widest one. Account levels: Admin > custom role > Member > Pending;
// per-cluster grants: Admin > Write > Read. Ties break alphabetically.
func rolePrecedence(name string) int {
	switch name {
	case "Admin":
		return 0
	case "Write":
		return 1
	case "Read":
		return 2
	case "Member":
		return 4
	case "Pending":
		return 5
	}
	return 3
}

// mapRole returns the Kubeast role for the user's groups ("" when none maps).
func mapRole(groups []string, mapping map[string]string) string {
	var roles []string
	for _, g := range groups {
		if r, ok := mapping[g]; ok {
			roles = append(roles, r)
		}
	}
	if len(roles) == 0 {
		return ""
	}
	sort.SliceStable(roles, func(i, j int) bool {
		pi, pj := rolePrecedence(roles[i]), rolePrecedence(roles[j])
		if pi != pj {
			return pi < pj
		}
		return roles[i] < roles[j]
	})
	return roles[0]
}

// clusterGrants reads "<prefix><cluster-id>:<Role>" groups into cluster → role.
func clusterGrants(groups []string, prefix string) map[string]string {
	out := map[string]string{}
	if prefix == "" {
		return out
	}
	for _, g := range groups {
		if !strings.HasPrefix(g, prefix) {
			continue
		}
		id, role, ok := strings.Cut(strings.TrimPrefix(g, prefix), ":")
		if !ok || id == "" || role == "" {
			continue
		}
		if cur, exists := out[id]; !exists || rolePrecedence(role) < rolePrecedence(cur) {
			out[id] = role
		}
	}
	return out
}

// passwordLoginAllowed applies PASSWORD_LOGIN (on / admin-only / off). admin-only opens the form to the chart's admin
// account alone (isChartAdmin), so an address that differs from DEFAULT_ADMIN_EMAIL only in letter case is refused.
func passwordLoginAllowed(cfg config.Config, email string) bool {
	switch cfg.PasswordLogin {
	case "off":
		return false
	case "admin-only":
		return isChartAdmin(cfg, email)
	}
	return true
}

// signInRefusedSingleSignOn is the reason of a password sign-in refused for an account that signs in through single
// sign-on.
const signInRefusedSingleSignOn = "single_sign_on_account"

// isChartAdmin says whether the account at this address is the chart's admin account (DEFAULT_ADMIN_EMAIL). Addresses
// are stored and found as written (auth_users.email is unique as written; boot and reset-admin store the setting so,
// and every read by address is exact), so an account whose address differs from the setting only in letter case, such
// as one the provider made from its lowercased claim, is another account.
func isChartAdmin(cfg config.Config, email string) bool {
	return email == cfg.DefaultAdminEmail
}

// SignsInWithPassword says whether the password form may open the account: a password account (auth_source password),
// or the chart's admin account (isChartAdmin, the break-glass path while the provider is down) whatever made it, as
// reset-admin gives it a password without changing how it was made. An account the provider made, or a self sign-up a
// provider's sign-in reached while it waited for approval (endSelfSignUpCredentials, and a migration for those reached
// by builds that left them password accounts), is oidc. It is the one answer of the password form
// (refusesForSingleSignOn), a person's own change (ChangePassword), an admin's reset (AdminResetPassword) and
// reset-admin (whether it writes a password, and its last line).
func SignsInWithPassword(cfg config.Config, user *model.User) bool {
	return user.AuthSource == model.AuthSourcePassword || isChartAdmin(cfg, user.Email)
}

// refusesForSingleSignOn says whether the password form refuses the account because the provider made it. A refusal
// spends one hash check against the dummy hash first, as an unknown address does, so the time of the answer does not
// tell such an account from a missing one.
func (h *AuthHandler) refusesForSingleSignOn(password string, user *model.User) bool {
	if SignsInWithPassword(h.cfg, user) {
		return false
	}
	h.checkPassword(password, h.dummyPasswordHash())
	return true
}

// --- handlers ---------------------------------------------------------------

// OIDCConfig handles GET /auth/oidc/config — what the login page needs to
// render: whether SSO exists, its button label, whether the password form is
// shown, and whether self-registration is open (ALLOW_REGISTRATION), so the
// page can hide "Create account" instead of letting the form fail with 404.
func (h *AuthHandler) OIDCConfig(w http.ResponseWriter, r *http.Request) {
	response.JSON(w, http.StatusOK, map[string]any{
		"enabled":           h.cfg.OIDC.Enabled,
		"display_name":      h.cfg.OIDC.DisplayName,
		"password_login":    h.cfg.PasswordLogin,
		"registration":      h.cfg.AllowRegistration,
		"roles_from_groups": rolesFromGroups(h.cfg.OIDC),
		// the addon groups are set too: an addon an admin gives to a person who signs in this way does not last
		"addons_from_groups": rolesFromGroups(h.cfg.OIDC) && addonGroupsSet(h.cfg.OIDC),
	})
}

func isGoogle(c config.OIDCConfig) bool {
	return strings.TrimRight(c.IssuerURL, "/") == "https://accounts.google.com"
}

// AddonGroupsWithoutEffect: groups are set to give addons on an install where no sign-in applies groups.
func AddonGroupsWithoutEffect(c config.OIDCConfig) bool {
	return c.Enabled && addonGroupsSet(c) && !rolesFromGroups(c)
}

// rolesFromGroups: every sign-in re-applies the provider's groups, so a role an
// admin sets in Kubeast does not last — the pending page says to ask for a
// group. Google ID tokens carry no groups claim: there only the Workspace group
// lookup brings groups, and without it an admin's grant stays.
func rolesFromGroups(c config.OIDCConfig) bool {
	if !c.Enabled || !c.SyncRoles {
		return false
	}
	if isGoogle(c) {
		return c.GoogleGroups.Enabled
	}
	return c.GroupsClaim != ""
}

// OIDCLogin handles GET /auth/oidc/login?next=/path — starts the code flow.
func (h *AuthHandler) OIDCLogin(w http.ResponseWriter, r *http.Request) {
	if !h.cfg.OIDC.Enabled {
		response.Error(w, http.StatusNotFound, "OIDC login is not enabled")
		return
	}
	// Without a session to ask again from, reauth=1 is an ordinary sign-in.
	var reauthUser string
	var reauthFrom int64
	if r.URL.Query().Get("reauth") == "1" {
		if userID, authTime, ok := h.liveSignIn(r); ok {
			reauthUser, reauthFrom, r = userID, authTime, asReauth(r)
		}
	}
	_, oauthCfg, err := h.oidc.get(r.Context())
	if err != nil {
		slog.Error("oidc: provider unavailable", "err", err)
		h.oidcFail(w, r, "oidc_provider", "", err)
		return
	}
	st := oidcState{
		State:    randomToken(),
		Nonce:    randomToken(),
		Verifier: oauth2.GenerateVerifier(),
		Next:     safeNext(r.URL.Query().Get("next")),
		Exp:      time.Now().Add(oidcStateTTL).Unix(),
		UserID:   reauthUser,
		AuthTime: reauthFrom,
	}
	cookie, err := signState(h.jwtMgr.SharedSecret(), st)
	if err != nil {
		h.oidcFail(w, r, "oidc_state", "", err)
		return
	}
	// Lax, not Strict: the callback arrives as a top-level navigation from the
	// provider (cross-site), which Strict cookies would not accompany.
	stateName, statePath := h.stateCookie()
	// quotes, backslashes or broken text can still grow past what a browser keeps: then the return address is given up
	if len(stateName)+len(cookie) > maxCookieBytes {
		st.Next = "/"
		if cookie, err = signState(h.jwtMgr.SharedSecret(), st); err != nil {
			h.oidcFail(w, r, "oidc_state", "", err)
			return
		}
	}
	http.SetCookie(w, &http.Cookie{
		Name:     stateName,
		Value:    cookie,
		Path:     statePath,
		MaxAge:   int(oidcStateTTL.Seconds()),
		HttpOnly: true,
		Secure:   h.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
	})
	opts := []oauth2.AuthCodeOption{oidc.Nonce(st.Nonce), oauth2.S256ChallengeOption(st.Verifier)}
	if st.UserID != "" {
		opts = append(opts, h.reauthOptions()...)
	}
	http.Redirect(w, r, oauthCfg.AuthCodeURL(st.State, opts...), http.StatusFound)
}

// OIDCCallback handles GET /auth/oidc/callback?code=&state= — finishes the
// flow: state, code exchange (PKCE), ID token (signature, issuer, audience,
// expiry, nonce), claims, provisioning, session cookie.
func (h *AuthHandler) OIDCCallback(w http.ResponseWriter, r *http.Request) {
	if !h.cfg.OIDC.Enabled {
		response.Error(w, http.StatusNotFound, "OIDC login is not enabled")
		return
	}
	q := r.URL.Query()
	stateName, statePath := h.stateCookie()
	c, err := r.Cookie(stateName)
	if err != nil {
		h.oidcFail(w, r, "oidc_state", "", errors.New("missing state cookie"))
		return
	}
	http.SetCookie(w, &http.Cookie{Name: stateName, Value: "", Path: statePath, MaxAge: -1, HttpOnly: true, Secure: h.cfg.CookieSecure, SameSite: http.SameSiteLaxMode})
	st, err := verifyState(h.jwtMgr.SharedSecret(), c.Value, time.Now())
	if err == nil && st.UserID != "" {
		r = asReauth(r)
	}
	if err != nil || q.Get("state") == "" || q.Get("state") != st.State {
		h.oidcFail(w, r, "oidc_state", "", fmt.Errorf("state check failed: %v", err))
		return
	}
	if e := q.Get("error"); e != "" {
		h.oidcFail(w, r, "oidc_denied", "", fmt.Errorf("provider returned %s: %s", e, q.Get("error_description")))
		return
	}
	provider, oauthCfg, err := h.oidc.get(r.Context())
	if err != nil {
		h.oidcFail(w, r, "oidc_provider", "", err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	tok, err := oauthCfg.Exchange(ctx, q.Get("code"), oauth2.VerifierOption(st.Verifier))
	if err != nil {
		h.oidcFail(w, r, "oidc_exchange", "", err)
		return
	}
	rawIDToken, _ := tok.Extra("id_token").(string)
	if rawIDToken == "" {
		h.oidcFail(w, r, "oidc_token", "", errors.New("no id_token in token response"))
		return
	}
	idToken, err := provider.Verifier(&oidc.Config{ClientID: h.cfg.OIDC.ClientID}).Verify(ctx, rawIDToken)
	if err != nil {
		h.oidcFail(w, r, "oidc_token", "", err)
		return
	}
	if idToken.Nonce != st.Nonce {
		h.oidcFail(w, r, "oidc_token", "", errors.New("nonce mismatch"))
		return
	}
	var raw map[string]any
	if err := idToken.Claims(&raw); err != nil {
		h.oidcFail(w, r, "oidc_token", "", err)
		return
	}
	claims := extractClaims(raw, h.cfg.OIDC)
	if claims.Email == "" {
		h.oidcFail(w, r, "oidc_no_email", "", fmt.Errorf("claim %q missing", h.cfg.OIDC.EmailClaim))
		return
	}
	if claims.EmailVerified != nil && !*claims.EmailVerified {
		h.oidcFail(w, r, "oidc_email_unverified", claims.Email, errors.New("email_verified=false"))
		return
	}
	if !domainAllowed(claims.Email, h.cfg.OIDC.AllowedDomains) {
		h.oidcFail(w, r, "oidc_domain", claims.Email, errors.New("email domain not allowed"))
		return
	}
	// Before any account is read or changed for it.
	if BuiltinAdminOff(h.cfg, claims.Email) {
		slog.Warn("oidc: login failed", "code", "oidc_account_off")
		after := map[string]any{"method": "oidc", "reason": builtinAdminOffReason}
		if isReauth(r) {
			after["reauth"] = true
		}
		h.writeAuditFailure(r, "user.login.failed", nil, nil, nil, &claims.Email, builtinAdminOffReason, jsonRaw(after))
		http.Redirect(w, r, signInPage(r, "oidc_account_off"), http.StatusFound)
		return
	}
	if taken, err := h.nameTakenByPasswordAccount(r.Context(), claims.Email); err != nil {
		h.oidcFail(w, r, "oidc_provision", claims.Email, err)
		return
	} else if taken {
		h.oidcFail(w, r, "oidc_account_conflict", claims.Email, errors.New("a name that is no address matches a password account"))
		return
	}
	var proof reauthProof
	if isReauth(r) {
		var ok bool
		if proof, ok = h.checkReauth(w, r, st, claims.Email, raw, idToken.IssuedAt); !ok {
			return
		}
	}
	// Without the groups a first sign-in would get defaultRole and a stored account would keep the role and grants its
	// earlier groups gave it, so the sign-in ends here, unless Microsoft Graph gives them: no account is made or
	// changed and no session is set.
	graphLookup := ""
	if claims.GroupsElsewhere && h.cfg.OIDC.EntraGroups.Enabled {
		graphLookup = h.addEntraGraphGroups(r.Context(), &claims, tok.AccessToken)
	}
	if claims.GroupsElsewhere {
		fields := map[string]any{"claim": h.cfg.OIDC.GroupsClaim}
		if graphLookup != "" {
			fields["groups_lookup"] = graphLookup
		}
		h.oidcFailWith(w, r, "oidc_groups_overage", claims.Email, groupsOverage(h.cfg.OIDC.GroupsClaim), fields)
		return
	}
	groupsLookup := h.addGoogleGroups(r.Context(), &claims)
	if graphLookup != "" {
		groupsLookup = graphLookup
	}

	user, err := h.provisionOIDCUser(r, claims)
	if errors.Is(err, errAccountName) {
		h.oidcFail(w, r, "oidc_email_invalid", claims.Email, err)
		return
	}
	var missing *missingRoleError
	if errors.As(err, &missing) {
		h.oidcFailWith(w, r, "oidc_role_missing", claims.Email, err, map[string]any{"role": missing.role, "setting": missing.setting})
		return
	}
	if err != nil {
		h.oidcFail(w, r, "oidc_provision", claims.Email, err)
		return
	}
	if user.DormantLockedAt != nil {
		h.oidcFail(w, r, "account_dormant", user.Email, errDormant)
		return
	}
	h.syncTeams(r, user, claims)

	_, grants, err := h.userGrants(r.Context(), user)
	if err != nil {
		h.oidcFail(w, r, "oidc_provision", claims.Email, err)
		return
	}
	authTime, proved := time.Now(), providerProvedAt(raw, idToken.IssuedAt, time.Now())
	if isReauth(r) {
		proved = proof.provedAt
	}
	token, err := h.jwtMgr.CreateSessionToken(user.ID, user.Email, user.RoleName, grants.Perms, grants.Roles, grants.Namespaces, user.TokenVersion, authTime, proved)
	if errors.Is(err, security.ErrTokenTooLarge) {
		h.oidcFail(w, r, "token_too_large", claims.Email, err)
		return
	}
	if err != nil {
		h.oidcFail(w, r, "oidc_provision", claims.Email, err)
		return
	}
	loginAfter := map[string]any{"method": "oidc", "issuer": h.cfg.OIDC.IssuerURL}
	if isReauth(r) {
		if !h.startReauthSession(w, r, st, user, token, authTime) {
			return
		}
		loginAfter["reauth"] = true
		if proof.notSent {
			loginAfter["provider_auth_time"] = "not_sent"
		}
	} else {
		h.signInCookie(w, token)
	}
	if groupsLookup != "" {
		loginAfter["groups_lookup"] = groupsLookup
	}
	h.writeAuditLog(r, "user.login.success", &user.ID, &user.Email, &user.ID, &user.Email, nil, jsonRaw(loginAfter))
	h.touchLastLogin(r, user)
	if err := h.repo.TouchSSOLogin(r.Context(), user.ID, h.cfg.OIDC.IssuerURL, time.Now()); err != nil {
		slog.Warn("last_sso_login_at not updated", "user", user.Email, "error", err)
	}
	http.Redirect(w, r, st.Next, http.StatusFound)
}

// missingRoleError is an account level a chart setting names (auth.oidc.roleMapping, auth.oidc.defaultRole) that no
// role holds by that exact name: the sign-in fails as oidc_role_missing, its log line and failure row naming both.
type missingRoleError struct {
	role, setting string
}

func (e *missingRoleError) Error() string {
	return fmt.Sprintf("role %q named by %s does not exist", e.role, e.setting)
}

// provisionOIDCUser finds or creates the user for the verified claims and,
// when SyncRoles is on and the token carries a groups claim, re-applies the
// group → role mapping and the per-cluster grants: the identity provider is
// the source of truth, so a group removed there is a role removed here on the
// next sign-in (no mapped group = DefaultRole). Without a groups claim
// (Google), roles stay as an admin set them.
func (h *AuthHandler) provisionOIDCUser(r *http.Request, claims oidcClaims) (*model.User, error) {
	ctx := r.Context()
	mapped, setting := mapRole(claims.Groups, h.cfg.OIDC.RoleMapping), "auth.oidc.roleMapping"
	if mapped == "" {
		mapped, setting = h.cfg.OIDC.DefaultRole, "auth.oidc.defaultRole"
	}
	user, err := h.repo.GetUserByEmail(ctx, claims.Email)
	if err != nil {
		return nil, err
	}
	if user != nil && selfSignUpToMove(h.cfg, user) {
		if user, err = h.endSelfSignUpCredentials(r, user); err != nil {
			return nil, err
		}
	}
	if user == nil {
		if err := checkAccountName(claims.Email); err != nil {
			return nil, err
		}
		role, err := h.repo.GetRoleByName(ctx, mapped)
		if err != nil {
			return nil, err
		}
		if role == nil {
			return nil, &missingRoleError{role: mapped, setting: setting}
		}
		name := claims.Name
		if name == "" {
			name = claims.Email
		}
		now := time.Now().UTC()
		user = &model.User{
			ID:         uuid.New().String(),
			Name:       name,
			Email:      claims.Email,
			RoleID:     role.ID,
			RoleName:   role.Name,
			AuthSource: model.AuthSourceOIDC,
			CreatedAt:  now,
			UpdatedAt:  now,
			// no password: this account can only sign in through the provider
		}
		if err := h.repo.CreateUser(ctx, user); err != nil {
			return nil, err
		}
		h.writeAuditLog(r, "user.account.provision", &user.ID, &user.Email, &user.ID, &user.Email, nil,
			jsonRaw(map[string]any{"method": "oidc", "role": role.Name, "groups": claims.Groups}))
	} else if h.cfg.OIDC.SyncRoles && claims.HasGroups && mapped != user.RoleName {
		role, err := h.repo.GetRoleByName(ctx, mapped)
		if err != nil {
			return nil, err
		}
		if role == nil {
			return nil, &missingRoleError{role: mapped, setting: setting}
		}
		before := jsonRaw(map[string]any{"role": user.RoleName})
		if err := h.repo.UpdateUserRoleEndingTokens(ctx, user.ID, role.ID); err != nil {
			return nil, err
		}
		// The token of this sign-in is issued from the new version; with an old one it would be refused at once.
		if user.TokenVersion, err = h.repo.GetTokenVersion(ctx, user.ID); err != nil {
			return nil, err
		}
		user.RoleID, user.RoleName = role.ID, role.Name
		h.writeAuditLog(r, "user.role.sync", &user.ID, &user.Email, &user.ID, &user.Email, before,
			jsonRaw(map[string]any{"role": role.Name, "groups": claims.Groups}))
	}

	if h.cfg.OIDC.SyncRoles && claims.HasGroups {
		if err := h.syncClusterGrants(r, user, h.clusterGrantsOf(claims.Groups)); err != nil {
			return nil, err
		}
		// after the roles, on the grants as they are now: a first sign-in's were just made
		if addonGroupsSet(h.cfg.OIDC) {
			if err := h.syncClusterAddons(r, user, h.clusterAddonsOf(claims.Groups)); err != nil {
				return nil, err
			}
		}
	}
	return user, nil
}

// selfSignUpToMove says whether a provider's sign-in takes the account over from a self sign-up: an account the
// sign-up form made (SelfSignedUp) that is still a password account and waits for approval, or holds no password,
// which only that sign-in leaves (a build before this one took the password away and kept the account a password
// account, a rolling upgrade's old pod among them). An account an admin made keeps its password and stays a password
// account whatever its role, Pending included (an admin's choice, or defaultRole on a role sync), and so does the
// chart's admin account, the way in while the provider is down. A self sign-up an admin approved keeps its password
// while it holds a role past Pending. MoveToSingleSignOn asks the same of the row again.
func selfSignUpToMove(cfg config.Config, user *model.User) bool {
	if !user.SelfSignedUp || user.AuthSource != model.AuthSourcePassword || isChartAdmin(cfg, user.Email) {
		return false
	}
	return user.RoleName == "Pending" || user.PasswordHash == ""
}

// endSelfSignUpCredentials is for a provider's sign-in reaching an account selfSignUpToMove names: a sign-up proved
// nothing about the address, so whoever made it must not keep a password or a token that a later approval or role sync
// would widen. The provider has just proved who owns the address, and the account signs in there from now on
// (auth_source oidc), so neither the password form nor an admin's reset gives it a password way in again. One statement
// (MoveToSingleSignOn) does it all and ends the tokens only when it took a password away: one held by no password was
// issued by the provider. When the statement changed nothing, because another sign-in took the account over first or
// an admin approved it meanwhile, the account is read again and this sign-in goes on from what is stored (nil when it
// was deleted meanwhile).
func (h *AuthHandler) endSelfSignUpCredentials(r *http.Request, user *model.User) (*model.User, error) {
	ctx := r.Context()
	move, err := h.repo.MoveToSingleSignOn(ctx, user.ID)
	if err != nil {
		return nil, err
	}
	if !move.Moved {
		return h.repo.GetUserByEmail(ctx, user.Email)
	}
	before := jsonRaw(map[string]any{"auth_source": user.AuthSource})
	user.PasswordHash, user.AuthSource, user.TokenVersion = "", model.AuthSourceOIDC, move.TokenVersion
	h.writeAuditLog(r, "user.account.link", &user.ID, &user.Email, &user.ID, &user.Email, before,
		jsonRaw(map[string]any{"method": "oidc", "password_removed": move.PasswordRemoved, "auth_source": model.AuthSourceOIDC}))
	return user, nil
}

// endTokens ends every token issued to the user so far and keeps user current,
// so a token issued from it next is valid.
func (h *AuthHandler) endTokens(ctx context.Context, user *model.User) error {
	if err := h.repo.BumpTokenVersion(ctx, user.ID); err != nil {
		return err
	}
	v, err := h.repo.GetTokenVersion(ctx, user.ID)
	if err != nil {
		return err
	}
	user.TokenVersion = v
	return nil
}

// syncClusterGrants sets the per-cluster roles the user's groups name; each
// change is a user.cluster_role.set/.unset row (after.via = oidc, the user as
// actor), like an admin's grant. A grant lost or replaced ends the tokens the
// user's other devices hold, which carry the old matrix; a new grant takes
// nothing away, so they get it at their next refresh.
func (h *AuthHandler) syncClusterGrants(r *http.Request, user *model.User, want map[string]string) (err error) {
	ctx, userID := r.Context(), user.ID
	lost := false
	defer func() {
		if !lost {
			return
		}
		if endErr := h.endTokens(ctx, user); endErr != nil && err == nil {
			err = endErr
		}
	}()
	self := auth.TokenPayload{UserID: user.ID, Email: user.Email}
	have, err := h.repo.ListUserClusterRoleNames(ctx, userID)
	if err != nil {
		return err
	}
	// An approved access request (temporary grant) outlives the sync: the
	// cluster keeps the elevated role until it expires, then returns to the
	// role the grant remembers.
	grants, err := h.repo.ListUserClusterGrants(ctx, userID)
	if err != nil {
		return err
	}
	temporary := map[string]bool{}
	for _, g := range grants {
		if g.ExpiresAt != nil {
			temporary[g.ClusterID] = true
		}
	}
	for clusterID, roleName := range want {
		if temporary[clusterID] || have[clusterID] == roleName {
			continue
		}
		role, err := h.repo.GetRoleByName(ctx, roleName)
		if err != nil || role == nil {
			slog.Warn("oidc: cluster group names unknown role", "cluster", clusterID, "role", roleName)
			continue
		}
		// a role sharing another role's group is not given, as by a grant or an approval (refuseSharedGroupRole)
		shared, err := sharedGroupOf(ctx, h.repo, role.ID)
		if err != nil {
			return err
		}
		if shared != nil {
			h.auditClusterRole(r, "user.cluster_role.set", self, userID, user.Email, clusterID,
				map[string]any{"role": roleName, "previous": have[clusterID], "via": "oidc"}, shared)
			slog.Warn("oidc: cluster group names a role sharing another role's group, skipped", "cluster", clusterID, "role", roleName, "same_group_as", shared.other)
			continue
		}
		change, err := h.repo.SetUserClusterRole(ctx, userID, clusterID, role.ID, nil) // group-driven grants are cluster-wide
		// A group for a cluster that is not (or no longer) registered must
		// not fail the whole login: skip it and keep the other grants (L21).
		if err != nil && repository.IsForeignKeyViolation(err) {
			slog.Warn("oidc: cluster group names an unregistered cluster, skipped", "cluster", clusterID, "role", roleName)
			continue
		}
		h.auditClusterRoleChange(r, "user.cluster_role.set", self, userID, user.Email, clusterID, change,
			map[string]any{"role": roleName, "previous": have[clusterID], "via": "oidc"}, err)
		if err != nil {
			return err
		}
		lost = lost || have[clusterID] != ""
	}
	for clusterID := range have {
		if temporary[clusterID] {
			continue
		}
		if _, keep := want[clusterID]; !keep {
			_, addons, err := h.repo.DeleteUserClusterRole(ctx, userID, clusterID)
			h.auditClusterRoleChange(r, "user.cluster_role.unset", self, userID, user.Email, clusterID, repository.AddonChange{Before: addons},
				map[string]any{"previous": have[clusterID], "via": "oidc"}, err)
			if err != nil {
				return err
			}
			lost = true
		}
	}
	return nil
}

// oidcFail records the failure and sends the browser back to the login page
// with a short error code (details stay in the log and the audit row).
func (h *AuthHandler) oidcFail(w http.ResponseWriter, r *http.Request, code, email string, err error) {
	h.oidcFailWith(w, r, code, email, err, nil)
}

// oidcFailWith is oidcFail whose failure row carries more fields in after.
func (h *AuthHandler) oidcFailWith(w http.ResponseWriter, r *http.Request, code, email string, err error, fields map[string]any) {
	slog.Warn("oidc: login failed", "code", code, "err", err)
	var target *string
	if email != "" {
		target = &email
	}
	after := map[string]any{"method": "oidc", "reason": code}
	if isReauth(r) {
		after["reauth"] = true
	}
	for k, v := range fields {
		after[k] = v
	}
	h.writeAuditFailure(r, "user.login.failed", nil, nil, nil, target, code, jsonRaw(after))
	http.Redirect(w, r, signInPage(r, code), http.StatusFound)
}
