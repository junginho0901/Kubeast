package model

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// Role represents a roles row.
type Role struct {
	ID          int       `json:"id"`
	Name        string    `json:"name"`
	Description string    `json:"description"`
	IsSystem    bool      `json:"is_system"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

// RoleWithPermissions is a Role with its associated permissions.
type RoleWithPermissions struct {
	Role
	Permissions []string `json:"permissions"`
}

// User represents an auth_users row.
type User struct {
	ID           string  `json:"id"`
	Name         string  `json:"name"`
	Email        string  `json:"email"`
	Team         *string `json:"team"`
	RoleID       int     `json:"role_id"`
	RoleName     string  `json:"role_name"`
	PasswordHash string  `json:"-"`
	TokenVersion int     `json:"-"` // bumped to revoke issued tokens ("tv" claim)
	// Login lockout (H13): password failures in the current window, when the
	// last one happened, and until when the account refuses password logins.
	FailedLogins    int        `json:"-"`
	LastFailedLogin *time.Time `json:"-"`
	LockedUntil     *time.Time `json:"-"`
	AuthSource      string     `json:"auth_source"`       // "password" or "oidc" (made by the provider, or a self sign-up it took over)
	SelfSignedUp    bool       `json:"-"`                 // made by the sign-up form (Register); GetUserByEmail and GetUserByID read it
	LastSSOLoginAt  *time.Time `json:"-"`                 // last sign-in through the provider; GetUserByEmail and GetUserByID read it
	LastLoginAt     *time.Time `json:"last_login_at"`     // last successful sign-in; nil = never
	DormantLockedAt *time.Time `json:"dormant_locked_at"` // set by the dormant-account sweeper; nil = not locked
	CreatedAt       time.Time  `json:"created_at"`
	UpdatedAt       time.Time  `json:"updated_at"`
	// A password someone else set: when, and PasswordMark of the hash it was set as (TemporaryPassword).
	TempPasswordSetAt *time.Time `json:"-"`
	TempPasswordOf    *string    `json:"-"`
}

// PasswordMark names a stored password hash without being a copy of it: the SHA-256 of the hash, in hex. The hash
// holds 16 random bytes of salt, so two stored passwords never share a mark.
func PasswordMark(passwordHash string) string {
	sum := sha256.Sum256([]byte(passwordHash))
	return hex.EncodeToString(sum[:])
}

// TemporaryPassword says whether the account's password is one someone else set and the person has not replaced. The
// mark is bound to the hash: a password written without it (the release before, during a rolling upgrade or after a
// rollback) is not temporary.
func (u *User) TemporaryPassword() bool {
	return u.TempPasswordSetAt != nil && u.TempPasswordOf != nil && *u.TempPasswordOf == PasswordMark(u.PasswordHash)
}

// SetTemporary marks the password the account holds now as temporary from at.
func (u *User) SetTemporary(at time.Time) {
	mark := PasswordMark(u.PasswordHash)
	u.TempPasswordSetAt, u.TempPasswordOf = &at, &mark
}

// TempPasswordDeadline is when the temporary password stops signing in, nil when it is not temporary or has no end
// (hours 0, or noLimit: the chart's admin account).
func (u *User) TempPasswordDeadline(hours int, noLimit bool) *time.Time {
	if !u.TemporaryPassword() || hours <= 0 || noLimit {
		return nil
	}
	end := u.TempPasswordSetAt.UTC().Add(time.Duration(hours) * time.Hour)
	return &end
}

const (
	AuthSourcePassword = "password"
	AuthSourceOIDC     = "oidc"
)

// RoleResponse is the role object embedded in API responses.
type RoleResponse struct {
	ID          int      `json:"id"`
	Name        string   `json:"name"`
	Permissions []string `json:"permissions"`
}

// UserResponse is the public API representation (no password hash).
type UserResponse struct {
	ID         string        `json:"id"`
	Name       string        `json:"name"`
	Email      string        `json:"email"`
	Team       *string       `json:"team"`
	Role       *RoleResponse `json:"role"`
	AuthSource string        `json:"auth_source"`
	CreatedAt  time.Time     `json:"created_at"`
	UpdatedAt  time.Time     `json:"updated_at"`
	// Account state for the admin pages: last sign-in, the temporary password
	// lock and the dormant lock (nil when not locked).
	LastLoginAt     *time.Time `json:"last_login_at"`
	LockedUntil     *time.Time `json:"locked_until,omitempty"`
	DormantLockedAt *time.Time `json:"dormant_locked_at,omitempty"`
	// MustChangePassword marks a temporary password; its end (absent when it has none) and whether it has passed, by
	// this server's clock.
	MustChangePassword    bool       `json:"must_change_password"`
	TempPasswordExpiresAt *time.Time `json:"temp_password_expires_at,omitempty"`
	TempPasswordExpired   bool       `json:"temp_password_expired"`
	// BuiltinAdminOff marks the chart's admin account while admin.enabled is false.
	BuiltinAdminOff bool `json:"builtin_admin_off,omitempty"`
}

func (u *User) ToResponse() UserResponse {
	return UserResponse{
		ID:    u.ID,
		Name:  u.Name,
		Email: u.Email,
		Team:  u.Team,
		Role: &RoleResponse{
			ID:   u.RoleID,
			Name: u.RoleName,
		},
		AuthSource:      u.AuthSource,
		CreatedAt:       u.CreatedAt,
		UpdatedAt:       u.UpdatedAt,
		LastLoginAt:     u.LastLoginAt,
		LockedUntil:     u.LockedUntil,
		DormantLockedAt: u.DormantLockedAt,

		MustChangePassword: u.TemporaryPassword(),
	}
}

// ToResponseWithPermissions creates a UserResponse with permissions included.
func (u *User) ToResponseWithPermissions(permissions []string) UserResponse {
	resp := u.ToResponse()
	resp.Role.Permissions = permissions
	return resp
}

// AdminResetPasswordResponse is returned by the admin reset-password endpoint.
// It carries the standard user fields plus the one-time plaintext password
// that was just generated, so the admin can copy it and share with the user.
// The plaintext is NOT stored anywhere — only the PBKDF2-SHA256 hash lives in DB.
type AdminResetPasswordResponse struct {
	UserResponse
	TemporaryPassword string `json:"temporary_password"`
	// Filled while the built-in admin is off: the admins who can still get in and the newest sign-in through single
	// sign-on among them, for a person to judge (a provider can have removed them).
	*AdminsLeft
}

// AuditLog represents an auth_audit_logs row.
type AuditLog struct {
	ID           int              `json:"id"`
	Action       string           `json:"action"`
	ActorUserID  *string          `json:"actor_user_id"`
	ActorEmail   *string          `json:"actor_email"`
	TargetUserID *string          `json:"target_user_id"`
	TargetEmail  *string          `json:"target_email"`
	Before       *json.RawMessage `json:"before"`
	After        *json.RawMessage `json:"after"`
	RequestIP    *string          `json:"request_ip"`
	UserAgent    *string          `json:"user_agent"`
	RequestID    *string          `json:"request_id"`
	Path         *string          `json:"path"`
	CreatedAt    time.Time        `json:"created_at"`
}

// ClusterSetup represents a cluster_setup row.
type ClusterSetup struct {
	ID         int       `json:"id"`
	Mode       string    `json:"mode"`
	SecretName *string   `json:"secret_name"`
	CreatedAt  time.Time `json:"created_at"`
	UpdatedAt  time.Time `json:"updated_at"`
}

// Organization represents an organizations row (Team).
type Organization struct {
	ID        int       `json:"id"`
	Type      string    `json:"type"`
	Name      string    `json:"name"`
	CreatedAt time.Time `json:"created_at"`
}

// --- Request DTOs ---

type RegisterRequest struct {
	Name     string  `json:"name"`
	Email    string  `json:"email"`
	Password string  `json:"password"`
	Team     *string `json:"team,omitempty"`
}

type LoginRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
	// NewPassword replaces a temporary password, sent with it.
	NewPassword string `json:"new_password,omitempty"`
}

// Why a sign-in with the right password opened no session, the code of a LoginRefusal. A new password the rules refuse
// answers as a change does (PasswordRefusal).
const (
	LoginPasswordChangeRequired   = "password_change_required"
	LoginTemporaryPasswordExpired = "temporary_password_expired"
	LoginNewPasswordNotExpected   = "new_password_not_expected"
	LoginPasswordUnchanged        = "password_unchanged"
	LoginPasswordNotStored        = "password_not_stored"
)

// LoginRefusal is that answer. ExpiresAt is the temporary password's end, when it has one, and MinLength the minimum
// the rules apply to the new one.
type LoginRefusal struct {
	Detail    string     `json:"detail"`
	Code      string     `json:"code"`
	ExpiresAt *time.Time `json:"expires_at,omitempty"`
	MinLength int        `json:"min_length,omitempty"`
}

type ChangePasswordRequest struct {
	CurrentPassword string `json:"current_password"`
	NewPassword     string `json:"new_password"`
}

type UpdateRoleRequest struct {
	RoleID int `json:"role_id"`
}

// AdminUpdateUserRequest is the payload for PATCH /auth/admin/users/{user_id}.
// All fields are optional; only the provided ones are updated.
type AdminUpdateUserRequest struct {
	Name   *string `json:"name,omitempty"`
	Team   *string `json:"team,omitempty"`
	RoleID *int    `json:"role_id,omitempty"`
}

type AdminCreateUserRequest struct {
	Name     string  `json:"name"`
	Email    string  `json:"email"`
	Password string  `json:"password"`
	RoleID   int     `json:"role_id"`
	Team     *string `json:"team,omitempty"`
	// MustChangePassword makes the password temporary. The console's forms send it ticked; a call without it does not.
	MustChangePassword bool `json:"must_change_password,omitempty"`
}

type BulkUpdateRoleRequest struct {
	UserIDs []string `json:"user_ids"`
	RoleID  int      `json:"role_id"`
}

// Why a bulk role change left an account as it was. The screen words them from its catalog.
const (
	BulkRoleFailedChange   = "failed"
	BulkRoleFailedNotFound = "not_found"
	BulkRoleFailedSelf     = "self"
	BulkRoleFailedLast     = "last_admin"
)

type BulkRoleFailure struct {
	UserID string `json:"user_id"`
	Email  string `json:"email,omitempty"`
	Reason string `json:"reason"`
}

// BulkRoleResponse answers a call that did not change everyone: 207, or 500 when it changed nobody it set out to.
// A call that changed everyone answers the list alone.
type BulkRoleResponse struct {
	Detail  string            `json:"detail,omitempty"`
	Updated []UserResponse    `json:"updated"`
	Failed  []BulkRoleFailure `json:"failed"`
}

// --- Role request DTOs ---

type CreateRoleRequest struct {
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Permissions []string `json:"permissions"`
}

type UpdateRolePermissionsRequest struct {
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Permissions []string `json:"permissions"`
}

type BulkCreateUserRequest struct {
	Users []AdminCreateUserRequest `json:"users"`
}

// Why a bulk creation left an account out. The screen words them from its catalog.
const (
	BulkCreateFailedFields     = "missing_fields"
	BulkCreateFailedName       = "name"
	BulkCreateFailedNameLength = "name_length"
	BulkCreateFailedPassword   = "password"
	BulkCreateFailedRole       = "role"
	BulkCreateFailedCeiling    = "ceiling"
	BulkCreateFailedTeam       = "team"
	BulkCreateFailedExists     = "exists"
	BulkCreateFailedWrite      = "failed"
)

// PasswordRule is the rule a refused password broke, beside the answer's English sentence: Code
// (security.PasswordTooShort, …) and Values are that sentence for the screen's catalog. Empty for other refusals.
type PasswordRule struct {
	Code   string         `json:"code,omitempty"`
	Values map[string]any `json:"values,omitempty"`
}

// PasswordRefusal answers sign-up and one's own change for a password the rules refused.
type PasswordRefusal struct {
	Detail string `json:"detail"`
	PasswordRule
}

// BulkCreateFailure is one account a bulk creation left out; Detail is what the reason's words cannot say.
type BulkCreateFailure struct {
	Email  string `json:"email"`
	Reason string `json:"reason"`
	Detail string `json:"detail,omitempty"`
	PasswordRule
}

// CreateUserRefusal answers the form that creates one account: Detail is the server's sentence, for clients that read
// only that; Reason, ReasonDetail and the password rule are a BulkCreateFailure's.
type CreateUserRefusal struct {
	Detail       string `json:"detail"`
	Reason       string `json:"reason"`
	ReasonDetail string `json:"reason_detail,omitempty"`
	PasswordRule
}

// BulkCreateUserResponse answers 200, 207 when someone was not created, 500 when a failed write left nobody; Errors is for older clients.
type BulkCreateUserResponse struct {
	Detail  string              `json:"detail,omitempty"`
	Created []UserResponse      `json:"created"`
	Failed  []BulkCreateFailure `json:"failed"`
	Errors  []BulkError         `json:"errors"`
}

type BulkError struct {
	Email   string `json:"email"`
	Message string `json:"message"`
}

type ClusterSetupRequest struct {
	Mode       string  `json:"mode"`
	Kubeconfig *string `json:"kubeconfig,omitempty"`
}

// --- Response DTOs ---

// LoginResponse is the sign-in and refresh answer. The session token is only in
// the HttpOnly cookie, so no script on the page can read it from the body.
type LoginResponse struct {
	User UserResponse `json:"user"`
}

type ClusterSetupStatus struct {
	Configured        bool    `json:"configured"`
	Mode              string  `json:"mode,omitempty"`
	SecretName        *string `json:"secret_name,omitempty"`
	ConnectionStatus  string  `json:"connection_status,omitempty"`
	ConnectionMessage *string `json:"connection_message,omitempty"`
}

// --- Multi-cluster CRUD DTOs ---

// RegisterClusterRequest is the payload for POST /api/v1/clusters.
// Mode is "external" (kubeconfig required) or "self" (in-cluster ServiceAccount).
type RegisterClusterRequest struct {
	Mode         string  `json:"mode"`
	DisplayName  string  `json:"display_name"`
	Kubeconfig   *string `json:"kubeconfig,omitempty"`
	APIServerURL *string `json:"api_server_url,omitempty"`
	// RegisterCode is the one-time code of the command-line registration, in place of a kubeconfig (external mode).
	RegisterCode *string `json:"register_code,omitempty"`
}

// CreateRegisterCodeRequest is the payload for POST /api/v1/clusters/register-codes.
type CreateRegisterCodeRequest struct {
	DisplayName string `json:"display_name"`
}

// RegisterCodeCredentialRequest is the payload for PUT /api/v1/clusters/register-code/credential: the kubeconfig the
// command-line tool made, in base64.
type RegisterCodeCredentialRequest struct {
	KubeconfigBase64 string `json:"kubeconfig_base64"`
}

// UpdateClusterRequest is the payload for PATCH /api/v1/clusters/{id}.
// The cluster ID is immutable; only display name and the display-only API
// server URL can change. nil fields are left unchanged.
type UpdateClusterRequest struct {
	DisplayName  *string `json:"display_name,omitempty"`
	APIServerURL *string `json:"api_server_url,omitempty"`
	// Kubeconfig, when set, rotates the external cluster's stored kubeconfig
	// (credential renewal) — the id and all per-cluster RBAC grants are kept.
	Kubeconfig *string `json:"kubeconfig,omitempty"`
	// AcceptUncomparedKubeconfig replaces the kubeconfig also when its cluster could not be compared with the
	// registered one.
	AcceptUncomparedKubeconfig bool `json:"accept_uncompared_kubeconfig,omitempty"`
	// External Prometheus source. An empty string clears the field; the auth
	// value is written to the cluster-prometheus-<id> Secret and never read back.
	PrometheusURL          *string                `json:"prometheus_url,omitempty"`
	PrometheusClusterLabel *string                `json:"prometheus_cluster_label,omitempty"`
	PrometheusAuth         *PrometheusAuthRequest `json:"prometheus_auth,omitempty"`
	// The tenant sent as X-Scope-OrgID with prometheus_url (Grafana Mimir); "" clears it.
	PrometheusTenant *string `json:"prometheus_tenant,omitempty"`
	// Prometheus Service inside the cluster, "namespace/service:port"; "" clears it.
	PrometheusService *string `json:"prometheus_service,omitempty"`
	// This cluster's own log store (features.logSearch is the deployment-wide
	// one). An empty string clears the field; the auth value is written to the
	// cluster-logsearch-<id> Secret and never read back.
	LogSearchURL          *string            `json:"log_search_url,omitempty"`
	LogSearchTenant       *string            `json:"log_search_tenant,omitempty"`
	LogSearchClusterLabel *string            `json:"log_search_cluster_label,omitempty"`
	LogSearchAuth         *AuthHeaderRequest `json:"log_search_auth,omitempty"`
	// A Loki Service in the cluster, "namespace/[https:]service:port[/path]",
	// read through the cluster's API server; "" clears it. A URL comes before it.
	LogSearchService *string `json:"log_search_service,omitempty"`
	// This cluster's own trace store; URL and Service start with tempo+, jaeger+ or
	// victoriatraces+. An empty string clears the field; the auth value is written to
	// the cluster-tracestore-<id> Secret and never read back.
	TraceStoreURL          *string            `json:"trace_store_url,omitempty"`
	TraceStoreService      *string            `json:"trace_store_service,omitempty"`
	TraceStoreAuth         *AuthHeaderRequest `json:"trace_store_auth,omitempty"`
	TraceStoreTenant       *string            `json:"trace_store_tenant,omitempty"`
	TraceStoreClusterValue *string            `json:"trace_store_cluster_value,omitempty"`
	// The label and attribute names this cluster's reads use in place of the install's, by signal (logs, traces,
	// profiles, metrics): a signal given replaces that signal's names, null clears it, one not given stays.
	LabelNames *json.RawMessage `json:"label_names,omitempty"`
	// The address the caller showed for a store whose credentials it sends ("" for none). When the cluster holds
	// another by then, nothing changes and the answer is 409 with code store_address_changed. Not sent, no check.
	PrometheusURLSeen *string `json:"prometheus_url_seen,omitempty"`
	LogSearchURLSeen  *string `json:"log_search_url_seen,omitempty"`
	TraceStoreURLSeen *string `json:"trace_store_url_seen,omitempty"`
	// The colour and label the cluster is shown with ({"color": "red|amber|green|gray", "label": "1-16 characters"}):
	// an object sets it, null clears it, no key leaves it.
	DisplayMark cluster.DisplayMarkPatch `json:"display_mark"`
}

// CreateClusterStoreRequest is the payload for POST /api/v1/clusters/{id}/stores: one log or trace store of the
// cluster. Kind is required; exactly one of URL and Service names it (neither with the kind prefix of the old
// columns). Auth is the Authorization header, written to the store's Secret and never read back.
type CreateClusterStoreRequest struct {
	Signal       string             `json:"signal"`
	Name         string             `json:"name"`
	DisplayName  *string            `json:"display_name,omitempty"`
	Kind         string             `json:"kind"`
	URL          *string            `json:"url,omitempty"`
	Service      *string            `json:"service,omitempty"`
	Tenant       *string            `json:"tenant,omitempty"`
	ClusterValue *string            `json:"cluster_value,omitempty"`
	Auth         *AuthHeaderRequest `json:"auth,omitempty"`
	IsDefault    *bool              `json:"is_default,omitempty"`
	// ScrapeInterval is a metrics store's ("1m"); "" reads as 15s.
	ScrapeInterval *string `json:"scrape_interval,omitempty"`
}

// UpdateClusterStoreRequest is the payload for PATCH /api/v1/clusters/{id}/stores/{signal}/{name}. The name and the
// signal are fixed; nil leaves a field as it is, and an empty string clears URL, Service, Tenant, ClusterValue, ScrapeInterval and
// DisplayName (naming one of URL and Service clears the other).
type UpdateClusterStoreRequest struct {
	DisplayName  *string            `json:"display_name,omitempty"`
	Kind         *string            `json:"kind,omitempty"`
	URL          *string            `json:"url,omitempty"`
	Service      *string            `json:"service,omitempty"`
	Tenant       *string            `json:"tenant,omitempty"`
	ClusterValue *string            `json:"cluster_value,omitempty"`
	Auth         *AuthHeaderRequest `json:"auth,omitempty"`
	IsDefault    *bool              `json:"is_default,omitempty"`
	// URLSeen is UpdateClusterRequest.PrometheusURLSeen for this store.
	URLSeen *string `json:"url_seen,omitempty"`
	// ScrapeInterval is a metrics store's ("1m"); "" reads as 15s.
	ScrapeInterval *string `json:"scrape_interval,omitempty"`
}

// AuthHeaderRequest is PrometheusAuthRequest for the other stores a cluster
// can name (its log store).
type AuthHeaderRequest = PrometheusAuthRequest

// PrometheusAuthRequest sets ("bearer" with Token, "basic" with Username and
// Password) or clears ("none") the Authorization header for a cluster's
// external Prometheus.
type PrometheusAuthRequest struct {
	Type     string `json:"type"`
	Token    string `json:"token,omitempty"`
	Username string `json:"username,omitempty"`
	Password string `json:"password,omitempty"`
}

// ValidateClusterRequest is the payload for POST /api/v1/clusters/validate
// (pre-registration connection test, no DB write).
type ValidateClusterRequest struct {
	Mode       string  `json:"mode"`
	Kubeconfig *string `json:"kubeconfig,omitempty"`
}

// ClusterConnectionResult is returned by the validate / test endpoints.
type ClusterConnectionResult struct {
	Healthy       bool   `json:"healthy"`
	ServerVersion string `json:"server_version,omitempty"`
	Server        string `json:"server,omitempty"`
	Message       string `json:"message,omitempty"`
	// Refused: the caller may not dial this cluster (k8s-service answered 403), which says nothing of its health.
	Refused bool `json:"refused,omitempty"`
	// EKSCluster and EKSRoleARN: the cluster name and role an aws-iam-authenticator kubeconfig names, for the access
	// entry command the Register cluster window shows. Left out for any other kubeconfig.
	EKSCluster string `json:"eks_cluster,omitempty"`
	EKSRoleARN string `json:"eks_role_arn,omitempty"`
}

// ClusterSwitchRequest is the payload for POST /api/v1/audit/cluster-switch.
type ClusterSwitchRequest struct {
	PreviousCluster string `json:"previous_cluster"`
	NewCluster      string `json:"new_cluster"`
}

// AdminsLeft is what an answer says of the usable admins while the built-in admin is off.
type AdminsLeft struct {
	RemainingAdmins     int        `json:"remaining_admins"`
	LatestAdminSSOLogin *time.Time `json:"latest_admin_sso_login_at,omitempty"`
}
