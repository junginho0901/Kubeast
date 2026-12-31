package main

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/internalauth"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/pathparams"
)

// writeBodies are the write routes whose handlers read a JSON body, with jsonbody.Decode, which refuses a field the
// handler does not read. Every other POST, PUT, PATCH and DELETE route reads none and refuses a body naming a field
// before its handler runs: jsonbody.NoFieldsOutside in the groups of the routes that take a token, jsonbody.NoFields
// on the two without one. TestEveryWriteRouteRefusesAFieldItDoesNotRead holds each route to the side it is on.
var writeBodies = map[string]bool{
	"POST /api/v1/auth/register":                                         true,
	"POST /api/v1/auth/login":                                            true,
	"POST /api/v1/auth/internal/investigator-token":                      true,
	"POST /api/v1/clusters":                                              true,
	"POST /api/v1/clusters/validate":                                     true,
	"POST /api/v1/clusters/register-codes":                               true,
	"PUT /api/v1/clusters/register-code/credential":                      true,
	"PATCH /api/v1/clusters/{id}":                                        true,
	"POST /api/v1/clusters/{id}/stores":                                  true,
	"PUT /api/v1/clusters/{id}/alerting":                                 true,
	"PATCH /api/v1/clusters/{id}/stores/{signal}/{name}":                 true,
	"POST /api/v1/audit/cluster-switch":                                  true,
	"POST /api/v1/auth/setup":                                            true,
	"POST /api/v1/auth/change-password":                                  true,
	"POST /api/v1/auth/confirm":                                          true,
	"POST /api/v1/auth/admin/roles":                                      true,
	"PUT /api/v1/auth/admin/roles/{id}":                                  true,
	"POST /api/v1/auth/admin/organizations":                              true,
	"POST /api/v1/auth/admin/users/bulk":                                 true,
	"PATCH /api/v1/auth/admin/users/bulk-role":                           true,
	"POST /api/v1/auth/admin/users":                                      true,
	"PATCH /api/v1/auth/admin/users/{user_id}":                           true,
	"PUT /api/v1/auth/admin/users/{user_id}/cluster-roles/{cluster_id}":  true,
	"PUT /api/v1/auth/admin/users/{user_id}/cluster-addons/{cluster_id}": true,
	"POST /api/v1/auth/access-requests":                                  true,
	"POST /api/v1/auth/admin/access-requests/{id}/approve":               true,
	"POST /api/v1/auth/admin/access-requests/{id}/reject":                true,
	"POST /api/v1/auth/api-keys":                                         true,
	"POST /api/v1/auth/oauth/consent":                                    true,
	"POST /api/v1/auth/oauth/register":                                   true,
	"POST /api/v1/auth/admin/access-review/signoff":                      true,
	"POST /api/v1/auth/admin/audit/integrity/verify":                     true,
}

// publicAuthRoutes registers the /api/v1/auth routes that take no token.
func publicAuthRoutes(r chi.Router, authHandler *handler.AuthHandler, setupHandler *handler.SetupHandler, internalAPIToken string) {
	// The two that take credentials accept only application/json bodies (login
	// CSRF: a cross-site form cannot send that content type without a preflight).
	r.With(handler.RequireJSON).Post("/register", authHandler.Register)
	r.With(handler.RequireJSON).Post("/login", authHandler.Login)
	r.With(jsonbody.NoFields).Post("/logout", authHandler.Logout)
	// OIDC login (provider chosen by configuration); the session it sets is
	// the same cookie a password login sets.
	r.Get("/oidc/config", authHandler.OIDCConfig)
	r.Get("/oidc/login", authHandler.OIDCLogin)
	r.Get("/oidc/callback", authHandler.OIDCCallback)
	r.Get("/jwks.json", authHandler.JWKS)
	r.Get("/.well-known/jwks.json", authHandler.JWKS)
	// Service-to-service: the other services' validators ask for the
	// bearer's current token_version (not routed by the gateway).
	r.With(pathparams.Unescape).Get("/internal/token-version/{userID}", authHandler.TokenVersion)
	// The alert investigator's short token (features.alertInvestigation):
	// ai-service asks with the internal token, per investigation.
	r.With(internalauth.Middleware(internalAPIToken)).Post("/internal/investigator-token", authHandler.InvestigatorToken)
	// The alert engine's check of a rule's owner (alerting.mode c).
	if authHandler.AlertEngineEnabled() {
		r.With(internalauth.Middleware(internalAPIToken)).Post("/internal/owner-grants", authHandler.OwnerGrants)
	}
	// API key → access token (Authorization: Bearer kbk_…); the gateway
	// rate-limits it like sign-in.
	r.With(jsonbody.NoFields).Post("/token", authHandler.ExchangeAPIKey)
	// MCP OAuth (mcp.oauth.enabled): no route exists while it is off.
	if authHandler.OAuthEnabled() {
		r.Get("/oauth/authorize", authHandler.OAuthAuthorize)
		r.With(jsonbody.NoFields).Post("/oauth/token", authHandler.OAuthToken)
		r.With(handler.RequireJSON).Post("/oauth/register", authHandler.OAuthRegister)
		r.With(jsonbody.NoFields).Post("/oauth/revoke", authHandler.OAuthRevoke)
	}

	// Setup: only "is a cluster registered yet" is public (login page routing).
	r.Get("/setup", setupHandler.GetSetupPublic)

	// Public (for the registration form's dropdown)
	r.Get("/organizations", authHandler.ListOrganizations)
}

// topLevelRoutes registers multi-cluster CRUD, system info and the cluster-switch
// audit. They live outside /api/v1/auth and all require a valid token; the
// admin.clusters.* permission is enforced inside each cluster handler.
func topLevelRoutes(r chi.Router, authMiddleware, clusterListAuth func(http.Handler) http.Handler, authHandler *handler.AuthHandler, clustersHandler *handler.ClustersHandler, setupHandler *handler.SetupHandler, auditStore audit.Store) {
	// The AI tool clusters_list reads this in an alert investigation too: the only
	// route that takes the investigator's token.
	r.With(clusterListAuth).Get("/api/v1/clusters", clustersHandler.ListClusters)

	r.Group(func(r chi.Router) {
		r.Use(authMiddleware)
		r.Use(handler.AdminWritesGate(auditStore))
		r.Use(pathparams.Unescape)
		r.Use(jsonbody.NoFieldsOutside(writeBodies))

		r.Post("/api/v1/clusters", clustersHandler.RegisterCluster)
		r.Post("/api/v1/clusters/validate", clustersHandler.ValidateCluster)
		r.Get("/api/v1/clusters/target-rbac", clustersHandler.TargetRBAC)
		// The command-line registration's code (auth.clusterRegisterCodes): made in the window by a session, never by a key.
		r.With(handler.RefuseAPIKeyToken(auditStore, "admin.cluster.code.create")).Post("/api/v1/clusters/register-codes", clustersHandler.CreateRegisterCode)
		r.Get("/api/v1/clusters/register-codes/{id}", clustersHandler.GetRegisterCode)
		r.Delete("/api/v1/clusters/{id}", clustersHandler.DeleteCluster)
		r.Patch("/api/v1/clusters/{id}", clustersHandler.UpdateCluster)
		r.Post("/api/v1/clusters/{id}/test", clustersHandler.TestCluster)
		// A cluster's own log and trace stores, several per signal (cluster_stores).
		r.Get("/api/v1/clusters/{id}/stores", clustersHandler.ListClusterStores)
		r.Post("/api/v1/clusters/{id}/stores", clustersHandler.CreateClusterStore)
		r.Patch("/api/v1/clusters/{id}/stores/{signal}/{name}", clustersHandler.UpdateClusterStore)
		r.Delete("/api/v1/clusters/{id}/stores/{signal}/{name}", clustersHandler.DeleteClusterStore)
		// Where alert rules and receivers are written (alerting.mode b; 404 otherwise).
		r.Get("/api/v1/clusters/{id}/alerting", clustersHandler.GetClusterAlerting)
		r.Put("/api/v1/clusters/{id}/alerting", clustersHandler.PutClusterAlerting)

		r.Get("/api/v1/system/deployment-mode", setupHandler.DeploymentMode)
		// The picker's own beacon: no key has a picker, and its row reads as the person's.
		r.With(handler.RefuseAPIKeyToken(auditStore, "user.cluster.switch")).Post("/api/v1/audit/cluster-switch", authHandler.ClusterSwitch)
	})

	registerCodeRoutes(r, clustersHandler, auditStore)
}

// registerCodeRoutes registers the routes the command-line tool calls with a code and no session. Each takes the switch
// and the limit of its source first, then the code in X-Kubeast-Register-Code; a write is refused while the audit store
// cannot take its row, and the credential's body is read with jsonbody.Decode in the handler (it is in writeBodies).
// They are public routes as publicAuthRoutes' are: they take no token, and what a token adds to a request changes nothing.
func registerCodeRoutes(r chi.Router, clustersHandler *handler.ClustersHandler, auditStore audit.Store) {
	r.Group(func(r chi.Router) {
		r.Use(handler.AdminWritesGate(auditStore))
		r.Get("/api/v1/clusters/register-code/target-rbac", clustersHandler.RegisterCodeTargetRBAC)
		r.Get("/api/v1/clusters/register-code/status", clustersHandler.RegisterCodeStatus)
		r.Put("/api/v1/clusters/register-code/credential", clustersHandler.PutRegisterCodeCredential)
	})
}

// protectedAuthRoutes registers the /api/v1/auth routes that take a token. The
// caller adds the auth middleware and the audit gate around them, in an inline
// group, where pathparams.Unescape sees the matched route.
func protectedAuthRoutes(r chi.Router, authHandler *handler.AuthHandler, roleHandler *handler.RoleHandler, setupHandler *handler.SetupHandler, auditStore audit.Store) {
	r.Use(pathparams.Unescape)
	r.Use(jsonbody.NoFieldsOutside(writeBodies))
	sessionOnly := func(action string) func(http.Handler) http.Handler {
		return handler.RefuseAPIKeyToken(auditStore, action)
	}

	// Setup wizard (admin.clusters.create, checked in the handler)
	r.Get("/setup/status", setupHandler.GetSetup)
	r.Post("/setup", setupHandler.PostSetup)
	r.Get("/setup/rollout-status", setupHandler.RolloutStatus)

	r.Get("/me", authHandler.Me)
	r.Post("/refresh", authHandler.Refresh)
	r.With(sessionOnly("user.password.change")).Post("/change-password", authHandler.ChangePassword)
	r.With(sessionOnly("user.session.confirm")).Post("/confirm", authHandler.Confirm)
	r.Get("/roles", roleHandler.ListRoles)
	r.Get("/permissions", roleHandler.ListPermissions)

	// Admin endpoints
	r.Post("/admin/roles", roleHandler.CreateRole)
	r.Put("/admin/roles/{id}", roleHandler.UpdateRole)
	r.Delete("/admin/roles/{id}", roleHandler.DeleteRole)
	r.Get("/admin/organizations", authHandler.AdminListOrganizations)
	r.Get("/admin/organizations/{id}/members", authHandler.AdminListTeamMembers)
	r.Post("/admin/organizations", authHandler.AdminCreateOrganization)
	r.Delete("/admin/organizations/{id}", authHandler.AdminDeleteOrganization)
	r.Get("/admin/audit-logs", authHandler.AdminListAuditLogs)
	r.Get("/admin/audit-logs/export", authHandler.AdminExportAuditLogs)
	r.Get("/admin/ai-usage", authHandler.AdminAIUsage)
	r.Post("/admin/users/bulk", authHandler.AdminBulkCreateUsers)
	r.Patch("/admin/users/bulk-role", authHandler.AdminBulkUpdateRole)
	r.Post("/admin/users", authHandler.AdminCreateUser)
	r.Get("/admin/users", authHandler.AdminListUsers)
	r.Get("/admin/oidc/groups", authHandler.AdminOIDCGroups)
	r.Patch("/admin/users/{user_id}", authHandler.AdminUpdateUser)
	r.Post("/admin/users/{user_id}/reset-password", authHandler.AdminResetPassword)
	r.Delete("/admin/users/{user_id}", authHandler.AdminDeleteUser)

	// Per-cluster role grants (step 08) — admin.users.update.
	r.Get("/admin/users/{user_id}/cluster-roles", authHandler.GetUserClusterRoles)
	r.Get("/admin/users/{user_id}/cluster-grants", authHandler.GetUserClusterGrants)
	r.Put("/admin/users/{user_id}/cluster-roles/{cluster_id}", authHandler.SetUserClusterRole)
	r.Delete("/admin/users/{user_id}/cluster-roles/{cluster_id}", authHandler.DeleteUserClusterRole)
	r.Put("/admin/users/{user_id}/cluster-addons/{cluster_id}", authHandler.SetUserClusterAddons)
	// Inverse view: the per-cluster access list (who has a grant on a cluster).
	r.Get("/admin/clusters/{cluster_id}/user-roles", authHandler.GetClusterUserRoles)

	// Access requests: a user asks for a higher role on a cluster for a
	// bounded time; admin.users.update approves or rejects (not their own).
	r.Get("/access-requests/config", authHandler.AccessRequestsConfig)
	r.Get("/access-requests", authHandler.ListMyAccessRequests)
	// A key may ask: the MCP tool request_access files through here, and an admin decides.
	r.Post("/access-requests", authHandler.CreateAccessRequest)
	r.With(sessionOnly("access.request.cancel")).Delete("/access-requests/{id}", authHandler.CancelAccessRequest)
	r.Get("/admin/access-requests", authHandler.AdminListAccessRequests)
	r.Post("/admin/access-requests/{id}/approve", authHandler.AdminApproveAccessRequest)
	r.Post("/admin/access-requests/{id}/reject", authHandler.AdminRejectAccessRequest)

	// API keys: a user's own (issue, list, revoke); admin.users.update
	// lists and revokes anyone's, never issues.
	r.Get("/api-keys/config", authHandler.APIKeysConfig)
	r.Get("/api-keys", authHandler.ListMyAPIKeys)
	r.With(sessionOnly("user.apikey.create")).Post("/api-keys", authHandler.CreateAPIKey)
	r.With(sessionOnly("user.apikey.delete")).Delete("/api-keys/{id}", authHandler.DeleteMyAPIKey)
	if authHandler.OAuthEnabled() {
		// What a person agreed to for MCP clients: the consent page's two calls, the list and the revocation. A token an
		// API key or a grant was made for is refused (sessionOnly).
		r.With(sessionOnly("user.oauth.consent")).Get("/oauth/consent-info", authHandler.OAuthConsentInfo)
		r.With(sessionOnly("user.oauth.consent")).Post("/oauth/consent", authHandler.OAuthConsent)
		r.Get("/oauth/grants", authHandler.OAuthListGrants)
		r.With(sessionOnly("user.oauth.revoke")).Delete("/oauth/grants/{id}", authHandler.OAuthRevokeGrant)
		r.Delete("/admin/oauth/clients/{id}", authHandler.OAuthAdminDeleteClient)
	}
	r.Get("/admin/users/{user_id}/api-keys", authHandler.AdminListUserAPIKeys)
	r.Delete("/admin/users/{user_id}/api-keys/{id}", authHandler.AdminDeleteUserAPIKey)

	// Access review: the periodic "who has what" report, its CSV and the
	// sign-off that records a review was done (admin.review.*).
	r.Get("/access-review/config", authHandler.AccessReviewConfig)
	r.Get("/admin/access-review", authHandler.AdminAccessReview)
	r.Get("/admin/access-review/export", authHandler.AdminAccessReviewExport)
	r.Post("/admin/access-review/signoff", authHandler.AdminAccessReviewSignoff)
	r.Get("/admin/access-review/history", authHandler.AdminAccessReviewHistory)
	r.Get("/admin/access-review/history/{id}", authHandler.AdminAccessReviewSnapshot)

	// Dormant accounts: the config the console reads, "sweep now" and
	// unlock (admin.users.update).
	r.Get("/dormant-accounts/config", authHandler.DormantAccountsConfig)
	r.Post("/admin/dormant-accounts/sweep", authHandler.AdminDormantSweep)
	r.Post("/admin/users/{user_id}/unlock", authHandler.AdminUnlockUser)

	// Audit log integrity: chain status, a verification run
	// (admin.audit.read) and "anchor now" (admin.audit.export).
	r.Get("/admin/audit/integrity", authHandler.AuditIntegrityStatus)
	r.Post("/admin/audit/integrity/verify", authHandler.AdminAuditVerify)
	r.Post("/admin/audit/integrity/anchor", authHandler.AdminAuditAnchor)
}
