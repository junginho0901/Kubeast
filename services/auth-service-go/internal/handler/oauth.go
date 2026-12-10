package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/oauth"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// MCP OAuth (chart mcp.oauth.enabled): the second way, beside an API key, for an MCP client to get a token. The
// client registers, sends the person's browser to /authorize, which hands it to the console's consent page; the
// person picks clusters, a role ceiling and an expiry; the client trades the code (PKCE S256) at the token endpoint
// for an access token of the same kind an API key is exchanged for (permissions cut to the grant, "akid" =
// "oauth:<grant id>", so a revoked or expired grant ends it at the next token-version check) and a refresh token it
// uses once. Rules: internal/oauth. docs/threat-model/v0.8.4.md has what each step defends against.
//
//   GET  /.well-known/oauth-authorization-server   (RFC 8414, at the gateway's root)
//   GET  /api/v1/auth/oauth/authorize              (public; checks the request, sends the browser to /oauth/consent)
//   POST /api/v1/auth/oauth/token                  (public; form)
//   POST /api/v1/auth/oauth/register               (public; JSON, RFC 7591)
//   POST /api/v1/auth/oauth/revoke                 (public; form, RFC 7009)
//   GET  /api/v1/auth/oauth/consent-info           (signed-in person, session only)
//   POST /api/v1/auth/oauth/consent                (signed-in person, session only)
//   GET  /api/v1/auth/oauth/grants                 (own)
//   DELETE /api/v1/auth/oauth/grants/{id}          (own, session only)

const (
	auditOAuthRegister = "user.oauth.register"
	auditOAuthConsent  = "user.oauth.consent"
	auditOAuthDeny     = "user.oauth.deny"
	auditOAuthToken    = "user.oauth.token"
	auditOAuthRefresh  = "user.oauth.refresh"
	auditOAuthRevoke   = "user.oauth.revoke"

	auditOAuthClientDelete = "admin.oauth.client.delete"

	// consentPath is the console page the browser is sent to.
	consentPath = "/oauth/consent"

	oauthFormMaxBytes = 16 << 10
	oauthMaxDays      = 90
)

// SetOAuth turns the OAuth server on (nil leaves it off, and its routes unregistered).
func (h *AuthHandler) SetOAuth(s *oauth.Service) { h.oauth = s }

// OAuthEnabled: the server is on.
func (h *AuthHandler) OAuthEnabled() bool { return h.oauth != nil }

// OAuthConfigFor builds the service the chart's settings describe.
func OAuthServiceFor(repo *repository.Repository, issuer string, writeTools bool) *oauth.Service {
	return oauth.New(oauth.Config{Issuer: issuer, Resource: issuer + "/api/v1/ai/mcp", WriteTools: writeTools}, repo.OAuth(), nil)
}

// OAuthSweepEvery is how often the stale clients, grants and codes are deleted.
const OAuthSweepEvery = time.Hour

// RunOAuthSweep deletes what nobody can use any more, now and then every OAuthSweepEvery, until ctx is done.
func (h *AuthHandler) RunOAuthSweep(ctx context.Context) {
	t := time.NewTicker(OAuthSweepEvery)
	defer t.Stop()
	for {
		if n, err := h.oauth.Sweep(ctx); err != nil && ctx.Err() == nil {
			slog.Warn("oauth: cleanup failed", "error", err)
		} else if n > 0 {
			slog.Info("oauth: cleanup", "rows", n)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func noStore(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
}

// OAuthMetadata is the authorization server metadata (RFC 8414).
func (h *AuthHandler) OAuthMetadata(w http.ResponseWriter, r *http.Request) {
	iss := h.oauth.Config().Issuer
	scopes := []string{oauth.ScopeRead}
	if h.oauth.Config().WriteTools {
		scopes = append(scopes, oauth.ScopeWrite)
	}
	response.JSON(w, http.StatusOK, map[string]any{
		"issuer":                                         iss,
		"authorization_endpoint":                         iss + "/api/v1/auth/oauth/authorize",
		"token_endpoint":                                 iss + "/api/v1/auth/oauth/token",
		"registration_endpoint":                          iss + "/api/v1/auth/oauth/register",
		"revocation_endpoint":                            iss + "/api/v1/auth/oauth/revoke",
		"response_types_supported":                       []string{"code"},
		"grant_types_supported":                          []string{"authorization_code", "refresh_token"},
		"code_challenge_methods_supported":               []string{"S256"},
		"token_endpoint_auth_methods_supported":          []string{"none"},
		"revocation_endpoint_auth_methods_supported":     []string{"none"},
		"scopes_supported":                               scopes,
		"authorization_response_iss_parameter_supported": true,
		"client_id_metadata_document_supported":          false,
	})
}

func oauthError(w http.ResponseWriter, status int, code, desc string) {
	noStore(w)
	response.JSON(w, status, map[string]string{"error": code, "error_description": desc})
}

// OAuthAuthorize checks an authorization request and hands the browser to the consent page. A fault in the client or
// the address, or any other fault of the request, is shown and never redirected to.
func (h *AuthHandler) OAuthAuthorize(w http.ResponseWriter, r *http.Request) {
	noStore(w)
	q := r.URL.Query()
	p := oauth.AuthorizeParams{
		ResponseType: q.Get("response_type"), ClientID: q.Get("client_id"), RedirectURI: q.Get("redirect_uri"),
		CodeChallenge: q.Get("code_challenge"), CodeChallengeMethod: q.Get("code_challenge_method"),
		State: q.Get("state"), Resource: q.Get("resource"), Scope: q.Get("scope"),
	}
	if _, err := h.oauth.ResolveClient(r.Context(), p.ClientID, p.RedirectURI); err != nil {
		if errors.Is(err, oauth.ErrInvalidClient) || errors.Is(err, oauth.ErrInvalidRequest) {
			response.Error(w, http.StatusBadRequest, "This sign-in request names a client or a return address Kubeast does not know")
			return
		}
		response.InternalError(w, r, err)
		return
	}
	if _, _, err := h.oauth.CheckAuthorize(p); err != nil {
		var re *oauth.RedirectError
		if errors.As(err, &re) {
			// Anyone can register a return address, so a bad request is shown here and never sent on to it: an
			// automatic redirect to an address nobody checked would make this server an open redirector
			// (RFC 9700 4.11.2; MCP authorization, Open Redirection).
			response.Error(w, http.StatusBadRequest, "This sign-in request is not valid ("+re.Code+": "+re.Description+")")
			return
		}
		response.InternalError(w, r, err)
		return
	}
	v := url.Values{}
	for k, val := range q {
		switch k {
		case "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state", "resource", "scope", "response_type":
			v[k] = val[:1]
		}
	}
	http.Redirect(w, r, consentPath+"?"+v.Encode(), http.StatusFound)
}

type oauthRegisterRequest struct {
	ClientName              string   `json:"client_name"`
	RedirectURIs            []string `json:"redirect_uris"`
	TokenEndpointAuthMethod string   `json:"token_endpoint_auth_method"`
	GrantTypes              []string `json:"grant_types"`
	ResponseTypes           []string `json:"response_types"`
	ApplicationType         string   `json:"application_type"`
	Scope                   string   `json:"scope"`
	ClientURI               string   `json:"client_uri"`
	LogoURI                 string   `json:"logo_uri"`
}

// clipAudit shortens text an unauthenticated caller wrote before it goes into an audit row.
func clipAudit(s string) string {
	if r := []rune(s); len(r) > oauth.MaxClientName {
		return string(r[:oauth.MaxClientName])
	}
	return s
}

func redirectHosts(uris []string) []string {
	var out []string
	for _, s := range uris {
		if len(out) >= oauth.MaxRedirects {
			break
		}
		if u, err := url.Parse(s); err == nil {
			out = append(out, clipAudit(u.Host))
		}
	}
	return out
}

// OAuthRegister is dynamic client registration (RFC 7591) for public clients only.
func (h *AuthHandler) OAuthRegister(w http.ResponseWriter, r *http.Request) {
	noStore(w)
	var req oauthRegisterRequest
	// RFC 7591 clients send metadata this server does not read (software_id, contacts, ...): unknown fields are ignored.
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, oauthFormMaxBytes)).Decode(&req); err != nil {
		oauthError(w, http.StatusBadRequest, "invalid_client_metadata", "The request body is not a client registration")
		return
	}
	if m := req.TokenEndpointAuthMethod; m != "" && m != "none" {
		oauthError(w, http.StatusBadRequest, "invalid_client_metadata", "Only token_endpoint_auth_method none is offered (a public client with PKCE)")
		return
	}
	c, err := h.oauth.Register(r.Context(), req.ClientName, req.RedirectURIs)
	if err != nil {
		h.auditOAuth(r, auditOAuthRegister, auth.TokenPayload{}, "oauth_client", "", map[string]any{"client_name": clipAudit(req.ClientName), "redirect_hosts": redirectHosts(req.RedirectURIs)}, err)
		switch {
		case errors.Is(err, oauth.ErrInvalidRequest):
			oauthError(w, http.StatusBadRequest, "invalid_redirect_uri", strings.TrimPrefix(err.Error(), oauth.ErrInvalidRequest.Error()+": "))
		case errors.Is(err, oauth.ErrTooManyClients):
			oauthError(w, http.StatusServiceUnavailable, "temporarily_unavailable", "Too many clients are registered; ask an administrator")
		default:
			response.InternalError(w, r, err)
		}
		return
	}
	h.auditOAuth(r, auditOAuthRegister, auth.TokenPayload{}, "oauth_client", c.ID, map[string]any{"client_name": c.Name, "redirect_hosts": redirectHosts(c.RedirectURIs)}, nil)
	response.JSON(w, http.StatusCreated, map[string]any{
		"client_id": c.ID, "client_name": c.Name, "redirect_uris": c.RedirectURIs,
		"token_endpoint_auth_method": "none", "grant_types": []string{"authorization_code", "refresh_token"}, "response_types": []string{"code"},
	})
}

type tokenResponse struct {
	AccessToken  string `json:"access_token"`
	TokenType    string `json:"token_type"`
	ExpiresIn    int    `json:"expires_in"`
	RefreshToken string `json:"refresh_token"`
	Scope        string `json:"scope"`
}

// OAuthToken is the token endpoint: an authorization code or a refresh token for an access token and a new refresh
// token. Every refusal is the same shape (RFC 6749 §5.2) and leaves an audit row.
func (h *AuthHandler) OAuthToken(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, oauthFormMaxBytes)
	if err := r.ParseForm(); err != nil {
		oauthError(w, http.StatusBadRequest, "invalid_request", "The request is not a form")
		return
	}
	form := r.PostForm // parameters in the query are not read: a token request is a body
	grantType, clientID := form.Get("grant_type"), form.Get("client_id")
	var (
		issued *oauth.Issued
		err    error
		action string
	)
	switch grantType {
	case "authorization_code":
		action = auditOAuthToken
		issued, err = h.oauth.ExchangeCode(r.Context(), clientID, form.Get("code"), form.Get("code_verifier"), form.Get("redirect_uri"), form.Get("resource"))
	case "refresh_token":
		action = auditOAuthRefresh
		issued, err = h.oauth.Refresh(r.Context(), clientID, form.Get("refresh_token"), form.Get("scope"), form.Get("resource"))
	default:
		oauthError(w, http.StatusBadRequest, "unsupported_grant_type", "grant_type is authorization_code or refresh_token")
		return
	}
	if err != nil {
		h.refuseOAuthToken(w, r, action, clientID, err)
		return
	}
	g := issued.Grant
	ceiling, scope := oauthTokenTerms(g, h.oauth.Config().WriteTools)
	token, expires, err := h.mintOAuthToken(r.Context(), g, ceiling)
	if err != nil {
		h.refuseOAuthToken(w, r, action, clientID, err)
		return
	}
	if terr := h.oauth.Touch(r.Context(), g.ID); terr != nil {
		slog.Warn("oauth: record last use", "grant", g.ID, "err", terr)
	}
	h.auditOAuthFor(r, action, g.UserID, "oauth_grant", g.ID, map[string]any{"client_id": g.ClientID, "akid": repository.OAuthGrantTokenPrefix + g.ID, "clusters": g.ClusterIDs, "ceiling": ceiling}, nil)
	noStore(w)
	response.JSON(w, http.StatusOK, tokenResponse{AccessToken: token, TokenType: "Bearer", ExpiresIn: expires, RefreshToken: issued.RefreshToken, Scope: scope})
}

func (h *AuthHandler) refuseOAuthToken(w http.ResponseWriter, r *http.Request, action, clientID string, err error) {
	var reused *oauth.ReusedError
	if errors.As(err, &reused) {
		reason := "authorization code reused"
		if reused.Refresh {
			reason = "refresh token reused"
		}
		owner := ""
		if g, _, gerr := h.oauth.MayMint(r.Context(), reused.GrantID); gerr == nil && g != nil {
			owner = g.UserID
		}
		h.auditOAuthFor(r, action, owner, "oauth_grant", reused.GrantID, map[string]any{"client_id": clipAudit(clientID)}, errors.New(reason))
		h.auditOAuthFor(r, auditOAuthRevoke, owner, "oauth_grant", reused.GrantID, map[string]any{"client_id": clipAudit(clientID), "by": "reuse"}, nil)
		oauthError(w, http.StatusBadRequest, "invalid_grant", "The code or refresh token is not valid")
		return
	}
	switch {
	case errors.Is(err, oauth.ErrInvalidGrant), errors.Is(err, errOAuthOwnerGone):
		h.auditOAuthFor(r, action, "", "oauth_client", clipAudit(clientID), nil, err)
		oauthError(w, http.StatusBadRequest, "invalid_grant", "The code or refresh token is not valid")
	case errors.Is(err, oauth.ErrInvalidTarget):
		h.auditOAuthFor(r, action, "", "oauth_client", clipAudit(clientID), nil, err)
		oauthError(w, http.StatusBadRequest, "invalid_target", "resource is not this server's MCP address")
	case errors.Is(err, oauth.ErrInvalidScope):
		h.auditOAuthFor(r, action, "", "oauth_client", clipAudit(clientID), nil, err)
		oauthError(w, http.StatusBadRequest, "invalid_scope", "scope is not within the grant")
	default:
		slog.ErrorContext(r.Context(), "oauth token", "err", err)
		oauthError(w, http.StatusServiceUnavailable, "temporarily_unavailable", "Try again")
	}
}

// OAuthRevoke is RFC 7009 for a refresh token; an unknown token is answered 200 as the RFC asks.
func (h *AuthHandler) OAuthRevoke(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, oauthFormMaxBytes)
	if err := r.ParseForm(); err != nil {
		oauthError(w, http.StatusBadRequest, "invalid_request", "The request is not a form")
		return
	}
	g, err := h.oauth.Revoke(r.Context(), r.PostForm.Get("client_id"), r.PostForm.Get("token"))
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if g != nil {
		h.auditOAuthFor(r, auditOAuthRevoke, g.UserID, "oauth_grant", g.ID, map[string]any{"client_id": g.ClientID, "by": "client"}, nil)
	}
	noStore(w)
	w.WriteHeader(http.StatusOK)
}

var errOAuthOwnerGone = errors.New("oauth: the grant's person cannot sign in")

// oauthMintCeiling is the role ceiling a token is made at: a Write grant made while the write tools were on is Read
// while they are off.
func oauthMintCeiling(grantCeiling string, writeTools bool) string {
	if grantCeiling == "Write" && !writeTools {
		return "Read"
	}
	return grantCeiling
}

// oauthTokenTerms is what the token endpoint makes a token at, worked out once: the role ceiling the token is cut to and
// the scope the answer states, which is that ceiling's, so the answer never says more than the token holds.
func oauthTokenTerms(g *oauth.Grant, writeTools bool) (ceiling, scope string) {
	ceiling = oauthMintCeiling(g.RoleCeiling, writeTools)
	return ceiling, oauth.ScopeForCeiling(ceiling)
}

// mintOAuthToken makes the access token of a grant: the person's permissions as they are now, cut to the grant's
// clusters and the role ceiling it is given (oauthTokenTerms). A person whose role was lowered gets the lower ceiling; a
// person gone, Pending or dormant gets none.
func (h *AuthHandler) mintOAuthToken(ctx context.Context, g *oauth.Grant, ceilingName string) (string, int, error) {
	user, err := h.repo.GetUserByID(ctx, g.UserID)
	if err != nil {
		return "", 0, err
	}
	if user == nil || user.RoleName == "Pending" || user.DormantLockedAt != nil {
		return "", 0, errOAuthOwnerGone
	}
	permissions, err := h.repo.GetPermissionsByRoleID(ctx, user.RoleID)
	if err != nil {
		return "", 0, err
	}
	matrix, err := h.buildPermissionMatrix(ctx, user.ID, permissions)
	if err != nil {
		return "", 0, err
	}
	roles, err := h.repo.ListUserClusterRoleNames(ctx, user.ID)
	if err != nil {
		return "", 0, err
	}
	ceiling, err := h.repo.GetRoleByName(ctx, ceilingName)
	if err != nil || ceiling == nil {
		return "", 0, fmt.Errorf("oauth grant ceiling role %q: %w", ceilingName, err)
	}
	narrowed, narrowedRoles := narrowForAPIKey(matrix, roles, g.ClusterIDs, ceilingName, ceiling.Permissions)
	allNamespaces, err := h.repo.ListUserClusterNamespaces(ctx, user.ID)
	if err != nil {
		return "", 0, err
	}
	namespaces := map[string][]string{}
	for c := range narrowed {
		if ns := allNamespaces[c]; len(ns) > 0 {
			namespaces[c] = ns
		}
	}
	token, err := h.jwtMgr.CreateAPIKeyToken(user.ID, user.Email, user.RoleName, narrowed, narrowedRoles, namespaces, user.TokenVersion, repository.OAuthGrantTokenPrefix+g.ID)
	if err != nil {
		return "", 0, err
	}
	return token, h.cfg.JWTExpiresMinutes * 60, nil
}

type oauthConsentInfo struct {
	ClientName       string   `json:"client_name"`
	RedirectHost     string   `json:"redirect_host"`
	RedirectLoopback bool     `json:"redirect_loopback"`
	Scope            string   `json:"scope"`
	ClusterIDs       []string `json:"cluster_ids"`
	MaxRoleCeiling   string   `json:"max_role_ceiling"`
	MaxDays          int      `json:"max_days"`
}

// OAuthConsentInfo is what the consent page shows: who asks, where the browser goes back to, and what this person
// may hand over.
func (h *AuthHandler) OAuthConsentInfo(w http.ResponseWriter, r *http.Request) {
	noStore(w)
	payload, ok := auth.FromContext(r.Context())
	if !ok {
		response.Error(w, http.StatusUnauthorized, "Unauthorized")
		return
	}
	q := r.URL.Query()
	client, err := h.oauth.ResolveClient(r.Context(), q.Get("client_id"), q.Get("redirect_uri"))
	if err != nil {
		response.Error(w, http.StatusBadRequest, "This sign-in request names a client or a return address Kubeast does not know")
		return
	}
	_, scope, cerr := h.oauth.CheckAuthorize(oauth.AuthorizeParams{ResponseType: "code", CodeChallenge: q.Get("code_challenge"), CodeChallengeMethod: q.Get("code_challenge_method"), State: q.Get("state"), Resource: q.Get("resource"), Scope: q.Get("scope")})
	if cerr != nil {
		response.Error(w, http.StatusBadRequest, "This sign-in request is not valid")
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
	reach, err := h.reachableClusterIDs(r.Context(), user)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	rank, err := h.userRoleRank(r.Context(), user, reach)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	u, _ := url.Parse(q.Get("redirect_uri"))
	maxRole := "Read"
	if rank >= roleRank["Write"] && h.oauth.Config().WriteTools {
		maxRole = "Write"
	}
	days := h.cfg.APIKeys.MaxDays
	if days > oauthMaxDays || days < 1 {
		days = oauthMaxDays
	}
	if reach == nil {
		reach = []string{}
	}
	response.JSON(w, http.StatusOK, oauthConsentInfo{ClientName: client.Name, RedirectHost: u.Host, RedirectLoopback: u.Scheme == "http", Scope: scope, ClusterIDs: reach, MaxRoleCeiling: maxRole, MaxDays: days})
}

// userRoleRank is the highest built-in role the person holds on the clusters: Admin for a global admin, else the
// rank of their grant on each (a custom role has none, so only a Read ceiling).
func (h *AuthHandler) userRoleRank(ctx context.Context, user *model.User, clusters []string) (int, error) {
	permissions, err := h.repo.GetPermissionsByRoleID(ctx, user.RoleID)
	if err != nil {
		return 0, err
	}
	if containsString(permissions, "*") {
		return roleRank["Admin"], nil
	}
	roles, err := h.repo.ListUserClusterRoleNames(ctx, user.ID)
	if err != nil {
		return 0, err
	}
	best := 0
	for _, c := range clusters {
		if rk := roleRank[roles[c]]; rk > best {
			best = rk
		}
	}
	return best, nil
}

// consentAnswer is what the consent page does next: go to this address.
type consentAnswer struct {
	RedirectTo string `json:"redirect_to"`
}

// OAuthConsent takes the person's decision. It runs every check of the request again (the page's own are for
// show), refuses a cluster the person cannot reach and a ceiling above the role they hold there, and answers the
// address the browser goes back to the client with: a code, or access_denied.
func (h *AuthHandler) OAuthConsent(w http.ResponseWriter, r *http.Request) {
	noStore(w)
	payload, ok := auth.FromContext(r.Context())
	if !ok {
		response.Error(w, http.StatusUnauthorized, "Unauthorized")
		return
	}
	var req oauthConsentRequest
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
		return
	}
	client, err := h.oauth.ResolveClient(r.Context(), req.ClientID, req.RedirectURI)
	if err != nil {
		response.Error(w, http.StatusBadRequest, "This sign-in request names a client or a return address Kubeast does not know")
		return
	}
	host := ""
	if u, perr := url.Parse(req.RedirectURI); perr == nil {
		host = u.Host
	}
	if req.Decision == "deny" {
		to, uerr := h.oauth.DenyURL(req.RedirectURI, req.State)
		if uerr != nil {
			response.Error(w, http.StatusBadRequest, "Invalid request")
			return
		}
		h.auditOAuth(r, auditOAuthDeny, payload, "oauth_client", client.ID, map[string]any{"redirect_host": host}, nil)
		response.JSON(w, http.StatusOK, consentAnswer{RedirectTo: to})
		return
	}
	if req.Decision != "allow" {
		response.Error(w, http.StatusBadRequest, "decision is allow or deny")
		return
	}
	resource, scope, cerr := h.oauth.CheckAuthorize(oauth.AuthorizeParams{ResponseType: "code", CodeChallenge: req.CodeChallenge, CodeChallengeMethod: req.CodeChallengeMethod, State: req.State, Resource: req.Resource, Scope: req.Scope})
	if cerr != nil {
		response.Error(w, http.StatusBadRequest, "This sign-in request is not valid")
		return
	}
	fail := func(status int, msg string) {
		h.auditOAuth(r, auditOAuthConsent, payload, "oauth_client", client.ID, map[string]any{"client_id": client.ID, "redirect_host": host, "cluster_ids": req.ClusterIDs, "role_ceiling": req.RoleCeiling}, errors.New(msg))
		response.Error(w, status, msg)
	}
	maxDays := h.cfg.APIKeys.MaxDays
	if maxDays > oauthMaxDays || maxDays < 1 {
		maxDays = oauthMaxDays
	}
	if req.ExpiresInDays < 1 || req.ExpiresInDays > maxDays {
		fail(http.StatusBadRequest, fmt.Sprintf("expires_in_days must be between 1 and %d", maxDays))
		return
	}
	ceiling, ok := map[string]string{"read": "Read", "write": "Write"}[strings.ToLower(strings.TrimSpace(req.RoleCeiling))]
	if !ok {
		fail(http.StatusBadRequest, "role_ceiling must be Read or Write")
		return
	}
	if ceiling == "Write" && scope == oauth.ScopeRead {
		// the client asked for read only (no scope asks for read); a person may still grant less than asked, never more
		fail(http.StatusBadRequest, "role_ceiling is above what the client asked for")
		return
	}
	if ceiling == "Write" && !h.oauth.Config().WriteTools {
		fail(http.StatusBadRequest, "this server grants Read only (the MCP write tools are off)")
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
	reach, err := h.reachableClusterIDs(r.Context(), user)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	var clusters []string
	seen := map[string]bool{}
	for _, id := range req.ClusterIDs {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		if !containsString(reach, id) {
			fail(http.StatusBadRequest, fmt.Sprintf("cluster %q is not one you can reach", id))
			return
		}
		seen[id] = true
		clusters = append(clusters, id)
	}
	if len(clusters) == 0 {
		fail(http.StatusBadRequest, "pick at least one cluster")
		return
	}
	rank, err := h.userRoleRank(r.Context(), user, clusters)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if roleRank[ceiling] > rank && ceiling != "Read" {
		fail(http.StatusForbidden, "role_ceiling is above the role you hold on those clusters")
		return
	}
	expires := time.Now().Add(time.Duration(req.ExpiresInDays) * 24 * time.Hour)
	grantID, to, err := h.oauth.Approve(r.Context(), oauth.Approval{UserID: user.ID, Client: client, RedirectURI: req.RedirectURI, CodeChallenge: req.CodeChallenge,
		State: req.State, Resource: resource, ClusterIDs: clusters, RoleCeiling: ceiling, ExpiresAt: expires})
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	h.auditOAuth(r, auditOAuthConsent, payload, "oauth_grant", grantID, map[string]any{
		"client_id": client.ID, "client_name": client.Name, "redirect_host": host,
		"cluster_ids": clusters, "role_ceiling": ceiling, "expires_at": expires.UTC().Format(time.RFC3339),
	}, nil)
	response.JSON(w, http.StatusOK, consentAnswer{RedirectTo: to})
}

// OAuthListGrants lists the signed-in person's grants.
func (h *AuthHandler) OAuthListGrants(w http.ResponseWriter, r *http.Request) {
	payload, ok := auth.FromContext(r.Context())
	if !ok {
		response.Error(w, http.StatusUnauthorized, "Unauthorized")
		return
	}
	grants, err := h.oauth.List(r.Context(), payload.UserID)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	noStore(w)
	response.JSON(w, http.StatusOK, grants)
}

// OAuthAdminDeleteClient is an administrator's way to empty the registry of registered clients: the client goes with its
// grants, codes and refresh tokens, so every token made for it stops at the next check.
func (h *AuthHandler) OAuthAdminDeleteClient(w http.ResponseWriter, r *http.Request) {
	actor, ok := requirePerm(h.auditStore, w, r, "admin.users.update")
	if !ok {
		return
	}
	id := chi.URLParam(r, "id")
	err := h.oauth.DeleteClient(r.Context(), id)
	if errors.Is(err, oauth.ErrNotFound) {
		response.Error(w, http.StatusNotFound, "Client not found")
		return
	}
	h.auditOAuth(r, auditOAuthClientDelete, actor, "oauth_client", clipAudit(id), nil, err)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// OAuthRevokeGrant ends one of the person's own grants.
func (h *AuthHandler) OAuthRevokeGrant(w http.ResponseWriter, r *http.Request) {
	payload, ok := auth.FromContext(r.Context())
	if !ok {
		response.Error(w, http.StatusUnauthorized, "Unauthorized")
		return
	}
	id := chi.URLParam(r, "id")
	g, err := h.oauth.RevokeOwn(r.Context(), id, payload.UserID)
	if errors.Is(err, oauth.ErrNotFound) {
		response.Error(w, http.StatusNotFound, "Grant not found")
		return
	}
	var fields map[string]any
	if g != nil {
		fields = map[string]any{"client_id": g.ClientID, "by": "user"}
	}
	h.auditOAuth(r, auditOAuthRevoke, payload, "oauth_grant", id, fields, err)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *AuthHandler) auditOAuth(r *http.Request, action string, actor auth.TokenPayload, targetType, targetID string, after map[string]any, opErr error) {
	rec := audit.FromHTTPRequest(r)
	rec.Service = audit.ServiceAuth
	rec.Action = action
	rec.TargetType = targetType
	rec.TargetID = targetID
	rec.ActorUserID = actor.UserID
	rec.ActorEmail = actor.Email
	if after != nil {
		rec.After = audit.MustJSON(after)
	}
	if opErr != nil {
		rec.Result = audit.ResultFailure
		rec.Error = opErr.Error()
	}
	if _, err := h.auditStore.Write(r.Context(), rec); err != nil {
		slog.Error("failed to create audit log", "error", err, "action", action)
	}
}

// auditOAuthFor writes a row for a person known by id only (the token endpoint has no session).
func (h *AuthHandler) auditOAuthFor(r *http.Request, action, userID, targetType, targetID string, after map[string]any, opErr error) {
	actor := auth.TokenPayload{UserID: userID}
	if userID != "" {
		if u, err := h.repo.GetUserByID(r.Context(), userID); err == nil && u != nil {
			actor.Email = u.Email
		}
	}
	h.auditOAuth(r, action, actor, targetType, targetID, after, opErr)
}

type oauthConsentRequest struct {
	ClientID            string   `json:"client_id"`
	RedirectURI         string   `json:"redirect_uri"`
	CodeChallenge       string   `json:"code_challenge"`
	CodeChallengeMethod string   `json:"code_challenge_method"`
	State               string   `json:"state"`
	Resource            string   `json:"resource"`
	Scope               string   `json:"scope"`
	Decision            string   `json:"decision"`
	ClusterIDs          []string `json:"cluster_ids"`
	RoleCeiling         string   `json:"role_ceiling"`
	ExpiresInDays       int      `json:"expires_in_days"`
}
