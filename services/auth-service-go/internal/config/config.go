package config

import (
	"fmt"
	"os"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
	pkgconfig "github.com/junginho0901/kubeast/services/pkg/config"
	"github.com/junginho0901/kubeast/services/pkg/internalauth"
)

type Config struct {
	Port  int
	Debug bool

	DatabaseURL string
	// Schema migrations (services/pkg/dbmigrate): "startup" applies pending
	// migrations at boot, "job" only waits for the required version because a
	// hook Job ran them. MigrateOnly runs them and exits (the Job's entrypoint).
	MigrationsMode string
	MigrateOnly    bool

	// Data retention in days (0 = keep forever). auth-service purges once at
	// boot and then daily (internal/retention); session-service reads
	// RETENTION_CHAT_DAYS and purges the AI chats.
	RetentionAuditDays         int // audit log rows and finished session recordings (RETENTION_AUDIT_DAYS, 0)
	RetentionReviewDays        int // access review and hygiene sign-offs (RETENTION_REVIEW_DAYS, 1095)
	RetentionInvestigationDays int // alert_investigations and alert_inbox (RETENTION_INVESTIGATION_DAYS, 90)

	// JWT
	JWTIssuer         string
	JWTAudience       string
	JWTExpiresMinutes int
	// SessionAbsoluteHours caps how long a session can be refreshed after the
	// user last signed in, whatever its activity (OWASP: absolute timeout,
	// 4-8 h for a working day). 0 disables the cap.
	SessionAbsoluteHours int
	// MaxRequestBodyBytes caps every request body (http.MaxBytesReader).
	MaxRequestBodyBytes int
	// Password login lockout: LoginMaxFailures failures within
	// LoginLockoutMinutes lock the account for LoginLockoutMinutes.
	LoginMaxFailures    int
	LoginLockoutMinutes int
	KeyDir              string

	// CORS
	AllowedOrigins []string

	// Password
	PasswordHashIterations int

	// Default users
	DefaultAdminEmail    string
	DefaultAdminPassword string
	// DefaultAdminEnabled is DEFAULT_ADMIN_ENABLED, "true" (default) or "false": false turns the account
	// DefaultAdminEmail names off for every way in (AdminTurnedOff).
	DefaultAdminEnabled string
	// DefaultAdminChangeAtFirstSignIn is DEFAULT_ADMIN_CHANGE_AT_FIRST_SIGN_IN, "true" (default) or "false": the
	// password the first start and reset-admin give is temporary (ChangeAtFirstSignIn).
	DefaultAdminChangeAtFirstSignIn string
	// TempPasswordHours (TEMP_PASSWORD_HOURS, default 72, 0-720) is how long a temporary password signs in; 0 is no
	// end. The chart's admin account's has none.
	TempPasswordHours int
	// RecentSignInMinutes (RECENT_SIGN_IN_MINUTES, default 15, 0-1440) is how old a person's last proof of who they
	// are may be where it is asked for again; 0 asks nothing.
	RecentSignInMinutes  int
	DefaultReadEmail     string
	DefaultReadPassword  string
	DefaultWriteEmail    string
	DefaultWritePassword string

	// Auth cookie
	AuthCookieName string
	// CookieSecure marks the session and OIDC state cookies Secure (sent only
	// over HTTPS). Set from COOKIE_SECURE; defaults to true unless DEBUG.
	CookieSecure bool

	// Account policy
	AllowRegistration  bool // self-service POST /auth/register (off: 404)
	BootstrapDemoUsers bool // create the read/write demo accounts at boot (dev only)
	PasswordMinLength  int
	// PasswordLogin: "on" (default), "admin-only" (only DefaultAdminEmail, as
	// written, may use a password — break-glass next to OIDC), "off". An account the
	// provider made never signs in with a password, DefaultAdminEmail's aside.
	PasswordLogin string

	// LogSearchBackend is LOG_SEARCH_BACKEND, exactly "loki" (default) or "victorialogs"; it decides which tenant
	// shape a cluster's log_search_tenant may take.
	LogSearchBackend string

	// OIDC login (one provider, chosen by configuration: Keycloak, Google, …).
	OIDC OIDCConfig

	// AccessRequests: a user asks for a higher role on a cluster for a bounded
	// time and an admin approves (temporary per-cluster grants).
	AccessRequests AccessRequestsConfig
	// AccessReview: the periodic "who has what" report and its sign-off
	// (Admin → Access review).
	AccessReview AccessReviewConfig
	// DormantAccounts: lock accounts with no sign-in or API key use for Days.
	DormantAccounts DormantAccountsConfig
	// AuditIntegrity: hash-chain the audit rows and anchor the chain head in
	// an S3 sink (internal/auditchain).
	AuditIntegrity AuditIntegrityConfig

	// ClusterRegisterCodes: the one-time codes of the command-line cluster registration (handler/cluster_register_codes.go).
	ClusterRegisterCodes ClusterRegisterCodesConfig

	// APIKeys: long-lived credentials a user issues for automation, exchanged
	// for short access tokens (handler/api_keys.go).
	APIKeys APIKeysConfig
	// OAuth: the MCP clients' sign-in (off by default).
	OAuth OAuthConfig

	// ClusterStoresMaxPerSignal: how many stores of one signal a cluster may have (CLUSTER_STORES_MAX_PER_SIGNAL, chart
	// features.clusterStores.maxPerSignal, 1 to 10; another number is 5).
	ClusterStoresMaxPerSignal int

	// AlertingMode: chart alerting.mode, a, b or c (pkg/config AlertingMode).
	AlertingMode string

	// Audit sinks (internal/auditsink): the sinks file the chart renders from
	// audit.sinks (empty = none) and where each sink's Secret is mounted.
	AuditSinksFile      string
	AuditSinkSecretsDir string

	// K8s setup
	SetupNamespace          string
	SetupKubeconfigSecret   string
	SetupConfigMapName      string
	SetupRestartDeployments []string

	// Deployment mode: "k8s" (default, helm/kind) or "docker" (docker-compose)
	DeploymentMode       string
	DockerKubeconfigPath string
	K8sServiceHealthURL  string
	K8sServiceURL        string
	// HealthChecksOff: k8s-service probes no cluster (MC_HEALTHCHECK_INTERVAL_SEC 0 or less).
	HealthChecksOff bool
	// TargetRBACDir holds the files the chart rendered for registering a cluster (rbac.yaml, credential.yaml,
	// chart_version); empty where no chart ran, as in Docker Compose.
	TargetRBACDir string
	// InternalAPIToken is sent on calls to k8s-service's /internal routes
	// (kubeconfig validate, bundle invalidate) — services/pkg/internalauth.
	InternalAPIToken string
	ToolServerURL    string
	// AlertInvestigationEnabled (features.alertInvestigation.enabled) lets
	// ai-service fetch the investigator's short token at
	// /internal/investigator-token; off, that route and the investigator's
	// token-version answer refuse, so an issued token stops working at once.
	AlertInvestigationEnabled bool
	// AlertInvestigationNetworkPolicy (features.alertInvestigation.networkPolicy,
	// off by default) adds resource.networkpolicy.read to that token, which the
	// NetworkPolicy tools' screens ask (repository.InvestigatorPermissionsWith).
	AlertInvestigationNetworkPolicy bool
	// InvestigatorTokenMinutes is that token's lifetime.
	InvestigatorTokenMinutes int
	// ImpersonationCustomRoles is what auth.impersonation.customRoles binds on the
	// clusters: a role of such a name acts as a group that already holds ClusterRoles.
	// The chart hands over the role names (a comma as "-", the same group), and each
	// reader makes the group with auth.RoleGroupSlug.
	ImpersonationCustomRoles []string
	// Credential plugins a registered kubeconfig may name (exec.command base names).
	KubeconfigExecCommands []string

	// Multi-cluster: per-cluster kubeconfig stores. These MUST match the values
	// k8s-service reads from so both services agree on where kubeconfigs live.
	PodNamespace  string // namespace holding per-cluster kubeconfig Secrets (k8s mode)
	KubeconfigDir string // directory holding per-cluster kubeconfig files (docker mode)
}

// OIDCConfig is the provider-agnostic OpenID Connect client configuration.
// Any provider with discovery works; the claim names and the group→role map
// absorb the differences between them (Keycloak sends "groups", Google sends
// no groups but "hd").
type OIDCConfig struct {
	Enabled      bool
	IssuerURL    string
	ClientID     string
	ClientSecret string
	// ReauthPrompt (OIDC_REAUTH_PROMPT: unset is "auto" ("login", "select_account" with Google), "login",
	// "select_account", or set empty for none) is the prompt
	// parameter of the sign-in that asks a signed-in person again who they are.
	ReauthPrompt string
	RedirectURL  string   // public callback URL, must match the provider registration exactly
	Scopes       []string // "openid" is always added
	EmailClaim   string
	NameClaim    string
	GroupsClaim  string
	// AllowedDomains restricts sign-in to these email domains (empty = any).
	AllowedDomains []string
	// RoleMapping maps a group claim value to an account level: Admin, Member
	// (approved; access comes from per-cluster grants) or a custom role. Read
	// and Write are per-cluster roles and are rejected here (Validate).
	RoleMapping map[string]string
	// DefaultRole is used when no group maps (Pending = an admin must approve).
	DefaultRole string
	// SyncRoles re-applies the group→role mapping on every login.
	SyncRoles bool
	// ClusterGroupPrefix: groups "<prefix><cluster-id>:<Read|Write|Admin>" grant
	// a per-cluster role.
	ClusterGroupPrefix string
	// ClusterGroupMapping grants a per-cluster role to a group whose name cannot
	// follow ClusterGroupPrefix (a Google group email, an Entra group ID):
	// group → "<cluster-id>:<Read|Write|Admin>".
	ClusterGroupMapping map[string]string
	// ClusterAddonGroupPrefix: groups "<prefix><cluster-id>:<addon>" put an addon (model.AddonKeys) on the grant the
	// person holds on that cluster. ClusterAddonGroupMapping does the same for other group names: group → each
	// "<cluster-id>:<addon>" it gives. With either set, a role sync makes every grant's addons what the groups say;
	// with both empty it leaves them alone.
	ClusterAddonGroupPrefix  string
	ClusterAddonGroupMapping map[string][]string
	// BadAddonMapping is the entries of that setting that are not "<group>=<value>" (Validate refuses them).
	BadAddonMapping []string
	DisplayName     string
	GoogleGroups    GoogleGroupsConfig
	EntraGroups     EntraGroupsConfig
	// TeamSync turns the groups a sign-in brings into Teams (docs/oidc.md, "Teams from groups").
	TeamSync TeamSyncConfig
}

// TeamSyncConfig says which of a person's sign-in groups are teams. With Prefix and Mapping both empty (the default)
// every group is, except the role mapping's groups and the cluster grants' (ClusterGroupPrefix, ClusterGroupMapping),
// and the team is named by the group's value. With either set, only a group that starts with Prefix (the team is the
// rest of the value) or is named in Mapping, "<group value>=<team name>" (a Google group email, an Entra group ID), is
// a team. MaxGroups bounds the groups one sign-in brings as teams: past it no team is made and no membership added for
// that sign-in, and the memberships of groups the provider no longer sends are still removed. Off by default; a team
// only decides who sees a dashboard shared with it.
type TeamSyncConfig struct {
	Enabled   bool
	Prefix    string
	Mapping   map[string]string
	MaxGroups int
	// BadMapping is the entries of the mapping setting that are not "<group>=<name>": parseRoleMapping drops them, which
	// would widen a mapping meant to narrow the sync (DisableUnusableTeamSync turns the sync off for them).
	BadMapping []string
}

// EntraGroupsConfig reads the groups of a person whose ID token leaves them out (Microsoft Entra ID's groups overage,
// past 200) from Microsoft Graph: POST <GraphURL>/v1.0/me/getMemberGroups with the sign-in's access token, which needs
// Graph's delegated User.Read. SecurityGroupsOnly asks for security groups only. Off, such a sign-in is refused.
type EntraGroupsConfig struct {
	Enabled            bool
	GraphURL           string
	SecurityGroupsOnly bool
}

// GoogleGroupsConfig adds the signed-in user's Google Workspace groups (Admin
// SDK Directory API) to the token's groups — Google's ID token carries none.
// CredentialsFile is a Google credential file: external_account (Workload
// Identity Federation, no key) or a service_account key; the service account
// needs the Workspace admin role Groups Reader. Domain is the Workspace domain
// to look in (empty = the user's email domain).
type GoogleGroupsConfig struct {
	Enabled         bool
	CredentialsFile string
	Domain          string
}

// AccessRequestsConfig bounds what a user may request. Roles lists the role
// names a request may name; whatever it lists, the server also refuses a role
// whose permissions exceed the built-in Write role. The sweeper that reverts
// expired grants runs every SweepSec seconds whether or not Enabled, so grants
// made before the feature was switched off still end.
type AccessRequestsConfig struct {
	Enabled  bool
	MaxHours int
	Roles    []string
	SweepSec int
	// HelpText / HelpURL tell a user with no cluster where to ask for one
	// (shown with "no accessible cluster"); empty = the generic sentence.
	HelpText string
	HelpURL  string
}

// AccessReviewConfig: DormantDays flags an account with no sign-in and no API
// key use for that long (the activity the dormant lock reads, with days of
// its own); IntervalDays is how often a review is due, counted from the last
// sign-off.
type AccessReviewConfig struct {
	Enabled      bool
	DormantDays  int
	IntervalDays int
}

// DormantAccountsConfig: the sweeper locks an account whose last activity
// (sign-in, API key use, or creation) is older than Days, every SweepHours;
// ExemptAdmins leaves accounts with "*" / admin.* permissions alone. An
// account already locked stays locked when the feature is turned off.
type DormantAccountsConfig struct {
	Enabled      bool
	Days         int
	ExemptAdmins bool
	SweepHours   int
}

// AuditIntegrityConfig: the sealer chains new audit rows every SealSeconds;
// with AnchorSink (the name of an s3 sink in the sinks file) the anchorer
// writes the chain head there every AnchorHours.
type AuditIntegrityConfig struct {
	Enabled     bool
	SealSeconds int
	AnchorSink  string
	AnchorHours int
}

// Validate rejects a zero or negative seal interval or anchor period.
func (c AuditIntegrityConfig) Validate() error {
	if !c.Enabled {
		return nil
	}
	if c.SealSeconds < 1 {
		return fmt.Errorf("AUDIT_INTEGRITY_SEAL_SEC must be at least 1 (got %d)", c.SealSeconds)
	}
	if c.AnchorSink != "" && c.AnchorHours < 1 {
		return fmt.Errorf("AUDIT_INTEGRITY_ANCHOR_HOURS must be at least 1 (got %d)", c.AnchorHours)
	}
	return nil
}

// ClusterRegisterCodesConfig: the one-time codes with which the command-line tool registers a cluster
// (CLUSTER_REGISTER_CODES_ENABLED, off by default). A code stands for TTLMinutes.
type ClusterRegisterCodesConfig struct {
	Enabled    bool
	TTLMinutes int
}

// Validate rejects a lifetime of a code that is not between 1 and 120 minutes.
func (c ClusterRegisterCodesConfig) Validate() error {
	if !c.Enabled {
		return nil
	}
	if c.TTLMinutes < 1 || c.TTLMinutes > 120 {
		return fmt.Errorf("CLUSTER_REGISTER_CODES_TTL_MINUTES must be between 1 and 120 (got %d)", c.TTLMinutes)
	}
	return nil
}

// APIKeysConfig: whether keys may be issued and exchanged, and the longest
// expiry a key may be given (days).
type APIKeysConfig struct {
	Enabled bool
	MaxDays int
}

// OAuthConfig: the authorization server MCP clients sign in through (chart
// mcp.oauth.enabled, which needs mcp.enabled). Issuer is the gateway's public
// origin, "https://host", with no path.
type OAuthConfig struct {
	Enabled bool
	Issuer  string
	// WriteTools is the MCP server's own switch (MCP_WRITE_TOOLS, chart mcp.writeTools): off, no grant above Read.
	WriteTools bool
}

// parseRoleMapping reads "group=Role,group2=Role".
func parseRoleMapping(s string) map[string]string {
	out, _ := parseMappingChecked(s)
	return out
}

// parseMappingChecked is parseRoleMapping that also gives the entries it dropped (no "=", or no group or no value).
func parseMappingChecked(s string) (out map[string]string, bad []string) {
	out = map[string]string{}
	for _, pair := range strings.Split(s, ",") {
		pair = strings.TrimSpace(pair)
		if pair == "" {
			continue
		}
		k, v, ok := strings.Cut(pair, "=")
		if k, v = strings.TrimSpace(k), strings.TrimSpace(v); !ok || k == "" || v == "" {
			bad = append(bad, pair)
			continue
		}
		out[k] = v
	}
	return out, bad
}

// parseMappingLists is parseMappingChecked for a setting where one group may be written again with another value.
func parseMappingLists(s string) (out map[string][]string, bad []string) {
	out = map[string][]string{}
	for _, pair := range strings.Split(s, ",") {
		one, dropped := parseMappingChecked(pair)
		bad = append(bad, dropped...)
		for group, value := range one {
			out[group] = append(out[group], value)
		}
	}
	return out, bad
}

// teamGroupMapping reads OIDC_TEAM_GROUP_MAPPING.
func teamGroupMapping() (map[string]string, []string) {
	return parseMappingChecked(pkgconfig.GetEnv("OIDC_TEAM_GROUP_MAPPING", ""))
}

// ReauthPromptAuto leaves the prompt to the provider's address: nobody chose one.
const ReauthPromptAuto = "auto"

// reauthPromptEnv reads OIDC_REAUTH_PROMPT, where a variable set empty means no prompt parameter.
func reauthPromptEnv() string {
	if v, ok := os.LookupEnv("OIDC_REAUTH_PROMPT"); ok {
		return v
	}
	return ReauthPromptAuto
}

func Load() Config {
	debug := pkgconfig.GetEnvBool("DEBUG", false)
	teamMapping, teamMappingBad := teamGroupMapping()
	addonMapping, addonMappingBad := parseMappingLists(pkgconfig.GetEnv("OIDC_CLUSTER_ADDON_GROUP_MAPPING", ""))
	return Config{
		PasswordLogin:    pkgconfig.GetEnv("PASSWORD_LOGIN", "on"),
		LogSearchBackend: pkgconfig.GetEnv("LOG_SEARCH_BACKEND", "loki"),
		OIDC: OIDCConfig{
			Enabled:             pkgconfig.GetEnvBool("OIDC_ENABLED", false),
			IssuerURL:           pkgconfig.GetEnv("OIDC_ISSUER_URL", ""),
			ClientID:            pkgconfig.GetEnv("OIDC_CLIENT_ID", ""),
			ClientSecret:        pkgconfig.GetEnv("OIDC_CLIENT_SECRET", ""),
			RedirectURL:         pkgconfig.GetEnv("OIDC_REDIRECT_URL", ""),
			ReauthPrompt:        reauthPromptEnv(),
			Scopes:              pkgconfig.GetEnvList("OIDC_SCOPES", "openid,email,profile"),
			EmailClaim:          pkgconfig.GetEnv("OIDC_EMAIL_CLAIM", "email"),
			NameClaim:           pkgconfig.GetEnv("OIDC_NAME_CLAIM", "name"),
			GroupsClaim:         pkgconfig.GetEnv("OIDC_GROUPS_CLAIM", "groups"),
			AllowedDomains:      pkgconfig.GetEnvList("OIDC_ALLOWED_DOMAINS", ""),
			RoleMapping:         parseRoleMapping(pkgconfig.GetEnv("OIDC_ROLE_MAPPING", "")),
			DefaultRole:         pkgconfig.GetEnv("OIDC_DEFAULT_ROLE", "Pending"),
			SyncRoles:           pkgconfig.GetEnvBool("OIDC_SYNC_ROLES", true),
			ClusterGroupPrefix:  pkgconfig.GetEnv("OIDC_CLUSTER_GROUP_PREFIX", "kubeast:cluster:"),
			ClusterGroupMapping: parseRoleMapping(pkgconfig.GetEnv("OIDC_CLUSTER_GROUP_MAPPING", "")),
			DisplayName:         pkgconfig.GetEnv("OIDC_DISPLAY_NAME", "SSO"),

			ClusterAddonGroupPrefix:  pkgconfig.GetEnv("OIDC_CLUSTER_ADDON_GROUP_PREFIX", ""),
			ClusterAddonGroupMapping: addonMapping,
			BadAddonMapping:          addonMappingBad,
			GoogleGroups: GoogleGroupsConfig{
				Enabled:         pkgconfig.GetEnvBool("OIDC_GOOGLE_GROUPS_ENABLED", false),
				CredentialsFile: pkgconfig.GetEnv("OIDC_GOOGLE_GROUPS_CREDENTIALS", ""),
				Domain:          pkgconfig.GetEnv("OIDC_GOOGLE_GROUPS_DOMAIN", ""),
			},
			EntraGroups: EntraGroupsConfig{
				Enabled:            pkgconfig.GetEnvBool("OIDC_ENTRA_GROUPS_ENABLED", false),
				GraphURL:           pkgconfig.GetEnv("OIDC_ENTRA_GRAPH_URL", "https://graph.microsoft.com"),
				SecurityGroupsOnly: pkgconfig.GetEnvBool("OIDC_ENTRA_SECURITY_GROUPS_ONLY", true),
			},
			TeamSync: TeamSyncConfig{
				Enabled:    pkgconfig.GetEnvBool("OIDC_TEAM_SYNC_ENABLED", false),
				Prefix:     pkgconfig.GetEnv("OIDC_TEAM_GROUP_PREFIX", ""),
				Mapping:    teamMapping,
				MaxGroups:  pkgconfig.GetEnvInt("OIDC_TEAM_MAX_GROUPS", 200),
				BadMapping: teamMappingBad,
			},
		},
		AccessRequests: AccessRequestsConfig{
			Enabled:  pkgconfig.GetEnvBool("ACCESS_REQUESTS_ENABLED", false),
			MaxHours: pkgconfig.GetEnvInt("ACCESS_REQUESTS_MAX_HOURS", 8),
			Roles:    pkgconfig.GetEnvList("ACCESS_REQUESTS_ROLES", "Write"),
			SweepSec: pkgconfig.GetEnvInt("ACCESS_REQUESTS_SWEEP_SEC", 60),
			HelpText: pkgconfig.GetEnv("ACCESS_HELP_TEXT", ""),
			HelpURL:  pkgconfig.GetEnv("ACCESS_HELP_URL", ""),
		},
		AccessReview: AccessReviewConfig{
			Enabled:      pkgconfig.GetEnvBool("ACCESS_REVIEW_ENABLED", true),
			DormantDays:  pkgconfig.GetEnvInt("ACCESS_REVIEW_DORMANT_DAYS", 90),
			IntervalDays: pkgconfig.GetEnvInt("ACCESS_REVIEW_INTERVAL_DAYS", 90),
		},
		DormantAccounts: DormantAccountsConfig{
			Enabled:      pkgconfig.GetEnvBool("DORMANT_ACCOUNTS_ENABLED", false),
			Days:         pkgconfig.GetEnvInt("DORMANT_ACCOUNTS_DAYS", 90),
			ExemptAdmins: pkgconfig.GetEnvBool("DORMANT_ACCOUNTS_EXEMPT_ADMINS", true),
			SweepHours:   pkgconfig.GetEnvInt("DORMANT_ACCOUNTS_SWEEP_HOURS", 24),
		},
		AuditIntegrity: AuditIntegrityConfig{
			Enabled:     pkgconfig.GetEnvBool("AUDIT_INTEGRITY_ENABLED", true),
			SealSeconds: pkgconfig.GetEnvInt("AUDIT_INTEGRITY_SEAL_SEC", 10),
			AnchorSink:  pkgconfig.GetEnv("AUDIT_INTEGRITY_ANCHOR_SINK", ""),
			AnchorHours: pkgconfig.GetEnvInt("AUDIT_INTEGRITY_ANCHOR_HOURS", 24),
		},
		ClusterRegisterCodes: ClusterRegisterCodesConfig{
			Enabled:    pkgconfig.GetEnvBool("CLUSTER_REGISTER_CODES_ENABLED", false),
			TTLMinutes: pkgconfig.GetEnvInt("CLUSTER_REGISTER_CODES_TTL_MINUTES", 15),
		},
		AuditSinksFile:      pkgconfig.GetEnv("AUDIT_SINKS_FILE", ""),
		AuditSinkSecretsDir: pkgconfig.GetEnv("AUDIT_SINK_SECRETS_DIR", "/etc/kubeast/audit-sinks/secrets"),
		APIKeys: APIKeysConfig{
			Enabled: pkgconfig.GetEnvBool("API_KEYS_ENABLED", true),
			MaxDays: pkgconfig.GetEnvInt("API_KEYS_MAX_DAYS", 90),
		},
		ClusterStoresMaxPerSignal: pkgconfig.GetEnvInt("CLUSTER_STORES_MAX_PER_SIGNAL", 5),
		AlertingMode:              pkgconfig.AlertingMode(pkgconfig.GetEnv("ALERTING_MODE", "")),
		OAuth: OAuthConfig{
			Enabled: pkgconfig.GetEnvBool("MCP_OAUTH_ENABLED", false),
			Issuer:  strings.TrimRight(strings.TrimSpace(pkgconfig.GetEnv("MCP_OAUTH_ISSUER", "")), "/"),
			// the same one-switch rule ai-service reads it by
			WriteTools: pkgconfig.EnvSwitch("MCP_WRITE_TOOLS"),
		},
		Port:  pkgconfig.GetEnvInt("PORT", 8004),
		Debug: debug,

		DatabaseURL: pkgconfig.GetEnv("DATABASE_URL", "postgres://kubeast:password@localhost:5432/kubeast?sslmode=disable"),

		MigrationsMode: pkgconfig.GetEnv("MIGRATIONS_MODE", "startup"),
		MigrateOnly:    pkgconfig.GetEnvBool("MIGRATE_ONLY", false),

		RetentionAuditDays:         pkgconfig.GetEnvInt("RETENTION_AUDIT_DAYS", 0),
		RetentionReviewDays:        pkgconfig.GetEnvInt("RETENTION_REVIEW_DAYS", 1095),
		RetentionInvestigationDays: pkgconfig.GetEnvInt("RETENTION_INVESTIGATION_DAYS", 90),

		JWTIssuer:            pkgconfig.GetEnv("JWT_ISSUER", "kubeast-auth"),
		JWTAudience:          pkgconfig.GetEnv("JWT_AUDIENCE", "kubeast"),
		JWTExpiresMinutes:    pkgconfig.GetEnvInt("JWT_EXPIRES_MINUTES", 15),
		SessionAbsoluteHours: pkgconfig.GetEnvInt("SESSION_ABSOLUTE_HOURS", 8),
		MaxRequestBodyBytes:  pkgconfig.GetEnvInt("MAX_REQUEST_BODY_BYTES", 1<<20),
		LoginMaxFailures:     pkgconfig.GetEnvInt("LOGIN_MAX_FAILURES", 5),
		LoginLockoutMinutes:  pkgconfig.GetEnvInt("LOGIN_LOCKOUT_MINUTES", 15),
		KeyDir:               pkgconfig.GetEnv("KEY_DIR", "/app/.keys"),

		AllowedOrigins: pkgconfig.LookupEnvList("ALLOWED_ORIGINS", "http://localhost:3000,http://localhost:5173"),

		// OWASP Password Storage: PBKDF2-HMAC-SHA256 at 600,000 iterations.
		// Older hashes are re-hashed on the next successful login.
		PasswordHashIterations: pkgconfig.GetEnvInt("PASSWORD_HASH_ITERATIONS", 600000),

		DefaultAdminEmail: pkgconfig.GetEnv("DEFAULT_ADMIN_EMAIL", "admin"),
		// 프로덕션에서는 반드시 DEFAULT_ADMIN_PASSWORD 환경변수로 강한 값을 주입하세요.
		// helm chart 는 자동으로 랜덤 생성합니다 (templates/secret.yaml 참고).
		DefaultAdminPassword:            pkgconfig.GetEnv("DEFAULT_ADMIN_PASSWORD", "change-me-do-not-use-in-prod"),
		DefaultAdminEnabled:             pkgconfig.GetEnv("DEFAULT_ADMIN_ENABLED", "true"),
		DefaultAdminChangeAtFirstSignIn: pkgconfig.GetEnv("DEFAULT_ADMIN_CHANGE_AT_FIRST_SIGN_IN", "true"),
		TempPasswordHours:               pkgconfig.GetEnvInt("TEMP_PASSWORD_HOURS", 72),
		RecentSignInMinutes:             pkgconfig.GetEnvInt("RECENT_SIGN_IN_MINUTES", 15),
		DefaultReadEmail:                pkgconfig.GetEnv("DEFAULT_READ_EMAIL", "read"),
		DefaultReadPassword:             pkgconfig.GetEnv("DEFAULT_READ_PASSWORD", "read"),
		DefaultWriteEmail:               pkgconfig.GetEnv("DEFAULT_WRITE_EMAIL", "write"),
		DefaultWritePassword:            pkgconfig.GetEnv("DEFAULT_WRITE_PASSWORD", "write"),

		AuthCookieName: pkgconfig.GetEnv("AUTH_COOKIE_NAME", "kubeast.token"),
		CookieSecure:   pkgconfig.GetEnvBool("COOKIE_SECURE", !debug),

		AllowRegistration:  pkgconfig.GetEnvBool("ALLOW_REGISTRATION", false),
		BootstrapDemoUsers: pkgconfig.GetEnvBool("BOOTSTRAP_DEMO_USERS", false),
		PasswordMinLength:  pkgconfig.GetEnvInt("PASSWORD_MIN_LENGTH", 12),

		SetupNamespace:          pkgconfig.GetEnv("SETUP_NAMESPACE", "kubeast"),
		SetupKubeconfigSecret:   pkgconfig.GetEnv("SETUP_KUBECONFIG_SECRET", "k8s-kubeconfig"),
		SetupConfigMapName:      pkgconfig.GetEnv("SETUP_CONFIGMAP_NAME", "kubeast-config"),
		SetupRestartDeployments: pkgconfig.GetEnvList("SETUP_RESTART_DEPLOYMENTS", "k8s-service,tool-server-admin,tool-server-write,tool-server-read"),

		DeploymentMode:       pkgconfig.GetEnv("DEPLOYMENT_MODE", "k8s"),
		DockerKubeconfigPath: pkgconfig.GetEnv("DOCKER_KUBECONFIG_PATH", "/kubeconfig/kubeconfig.yaml"),
		K8sServiceHealthURL:  pkgconfig.GetEnv("K8S_SERVICE_HEALTH_URL", "http://k8s-service:8002/health"),
		K8sServiceURL:        pkgconfig.GetEnv("K8S_SERVICE_URL", "http://k8s-service:8002"),
		HealthChecksOff:      pkgconfig.GetEnvInt("MC_HEALTHCHECK_INTERVAL_SEC", 60) <= 0,
		TargetRBACDir:        pkgconfig.GetEnv("TARGET_RBAC_DIR", ""),
		InternalAPIToken:     pkgconfig.GetEnv(internalauth.Env, ""),
		// Credential plugins a registered kubeconfig may name (checked before
		// registration; k8s-service enforces the same list when it runs them).
		KubeconfigExecCommands: pkgconfig.GetEnvList("KUBECONFIG_EXEC_COMMANDS", cluster.DefaultExecCommands),
		ToolServerURL:          pkgconfig.GetEnv("TOOL_SERVER_URL", "http://tool-server:8086"),

		AlertInvestigationEnabled: pkgconfig.GetEnvBool("ALERT_INVESTIGATION_ENABLED", false),
		// the one switch rule (config.EnvSwitch), as ai-service reads the same variable
		AlertInvestigationNetworkPolicy: pkgconfig.EnvSwitch("ALERT_INVESTIGATION_NETWORK_POLICY"),
		InvestigatorTokenMinutes:        pkgconfig.GetEnvInt("INVESTIGATOR_TOKEN_MINUTES", 10),
		ImpersonationCustomRoles:        pkgconfig.GetEnvList("IMPERSONATION_CUSTOM_ROLES", ""),

		PodNamespace:  pkgconfig.GetEnv("POD_NAMESPACE", "kubeast"),
		KubeconfigDir: pkgconfig.GetEnv("KUBECONFIG_DIR", "/var/kubeast/kubeconfigs"),
	}
}

// AdminTurnedOff says whether DEFAULT_ADMIN_ENABLED is "false". Unset is on.
func (c Config) AdminTurnedOff() bool { return c.DefaultAdminEnabled == "false" }

// ChangeAtFirstSignIn says whether DEFAULT_ADMIN_CHANGE_AT_FIRST_SIGN_IN is not "false". Unset is on.
func (c Config) ChangeAtFirstSignIn() bool { return c.DefaultAdminChangeAtFirstSignIn != "false" }

// DatabaseURLForPgx converts SQLAlchemy-style URL to pgx-compatible URL.
func (c Config) DatabaseURLForPgx() string {
	url := c.DatabaseURL
	for _, prefix := range []string{"postgresql+asyncpg://", "postgresql+psycopg2://", "postgresql://"} {
		if len(url) > len(prefix) && url[:len(prefix)] == prefix {
			return "postgres://" + url[len(prefix):]
		}
	}
	return url
}
