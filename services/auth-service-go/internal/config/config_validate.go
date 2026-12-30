package config

import (
	"fmt"
	"net/url"
	"sort"
	"strings"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/internalauth"
)

// Validate rejects settings the service would otherwise mishandle silently.
// Called once at startup; an error is fatal.
func (c Config) Validate() error {
	if !c.CookieSecure && auth.HasCookiePrefix(c.AuthCookieName) {
		return fmt.Errorf("AUTH_COOKIE_NAME=%s needs COOKIE_SECURE=true: a browser drops a __Host- or __Secure- cookie that is not Secure, so nobody could sign in", c.AuthCookieName)
	}
	switch c.PasswordLogin {
	case "on", "admin-only", "off":
	default:
		return fmt.Errorf("PASSWORD_LOGIN must be on, admin-only or off (got %q)", c.PasswordLogin)
	}
	switch c.DefaultAdminEnabled {
	case "", "true", "false":
	default:
		return fmt.Errorf("DEFAULT_ADMIN_ENABLED must be true or false (got %q)", c.DefaultAdminEnabled)
	}
	switch c.DefaultAdminChangeAtFirstSignIn {
	case "", "true", "false":
	default:
		return fmt.Errorf("DEFAULT_ADMIN_CHANGE_AT_FIRST_SIGN_IN must be true or false (got %q)", c.DefaultAdminChangeAtFirstSignIn)
	}
	if c.TempPasswordHours < 0 || c.TempPasswordHours > 720 {
		return fmt.Errorf("TEMP_PASSWORD_HOURS must be from 0 to 720 (got %d)", c.TempPasswordHours)
	}
	if c.RecentSignInMinutes < 0 || c.RecentSignInMinutes > 1440 {
		return fmt.Errorf("RECENT_SIGN_IN_MINUTES must be from 0 to 1440 (got %d)", c.RecentSignInMinutes)
	}
	if c.OIDC.Enabled {
		switch c.OIDC.ReauthPrompt {
		case "", "login", "select_account", ReauthPromptAuto:
		default:
			return fmt.Errorf("OIDC_REAUTH_PROMPT must be auto, login, select_account or empty (got %q)", c.OIDC.ReauthPrompt)
		}
	}
	if c.AdminTurnedOff() {
		if c.PasswordLogin == "admin-only" {
			return fmt.Errorf("DEFAULT_ADMIN_ENABLED=false with PASSWORD_LOGIN=admin-only leaves no one who can sign in with a password; turn the account on or choose on or off")
		}
		if c.PasswordLogin == "off" && !c.OIDC.Enabled {
			return fmt.Errorf("DEFAULT_ADMIN_ENABLED=false with PASSWORD_LOGIN=off and OIDC_ENABLED=false leaves no way to sign in")
		}
	}
	switch c.LogSearchBackend {
	case "", "loki", "victorialogs":
	default:
		return fmt.Errorf("LOG_SEARCH_BACKEND must be loki or victorialogs, in lower case (got %q)", c.LogSearchBackend)
	}
	if c.APIKeys.Enabled && c.APIKeys.MaxDays < 1 {
		return fmt.Errorf("API_KEYS_MAX_DAYS must be at least 1 (got %d)", c.APIKeys.MaxDays)
	}
	if c.OAuth.Enabled {
		u, err := url.Parse(c.OAuth.Issuer)
		if err != nil || u.Host == "" || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
			return fmt.Errorf("MCP_OAUTH_ISSUER must be the gateway's public origin, such as https://kubeast.example.com, with no path (got %q)", c.OAuth.Issuer)
		}
		// every endpoint of an authorization server is served over HTTPS (MCP authorization); a loopback address is
		// the one place plain http is taken, for a developer's own machine
		switch h := u.Hostname(); {
		case u.Scheme == "https":
		case u.Scheme == "http" && (h == "localhost" || h == "127.0.0.1" || h == "::1"):
		default:
			return fmt.Errorf("MCP_OAUTH_ISSUER must be an https address (http only for localhost, 127.0.0.1 or [::1]; got %q)", c.OAuth.Issuer)
		}
	}
	if c.AccessReview.Enabled && (c.AccessReview.DormantDays < 1 || c.AccessReview.IntervalDays < 1) {
		return fmt.Errorf("ACCESS_REVIEW_DORMANT_DAYS and ACCESS_REVIEW_INTERVAL_DAYS must be at least 1 (got %d, %d)", c.AccessReview.DormantDays, c.AccessReview.IntervalDays)
	}
	if c.DormantAccounts.Enabled && (c.DormantAccounts.Days < 1 || c.DormantAccounts.SweepHours < 1) {
		return fmt.Errorf("DORMANT_ACCOUNTS_DAYS and DORMANT_ACCOUNTS_SWEEP_HOURS must be at least 1 (got %d, %d)", c.DormantAccounts.Days, c.DormantAccounts.SweepHours)
	}
	if c.RetentionReviewDays < 0 {
		return fmt.Errorf("RETENTION_REVIEW_DAYS must be 0 or positive (got %d)", c.RetentionReviewDays)
	}
	if err := internalauth.CheckSecretLength(internalauth.Env, c.InternalAPIToken); err != nil {
		return err
	}
	if c.AccessRequests.Enabled {
		if c.AccessRequests.MaxHours < 1 {
			return fmt.Errorf("ACCESS_REQUESTS_MAX_HOURS must be at least 1 (got %d)", c.AccessRequests.MaxHours)
		}
		if len(c.AccessRequests.Roles) == 0 {
			return fmt.Errorf("ACCESS_REQUESTS_ROLES must name at least one role when ACCESS_REQUESTS_ENABLED=true")
		}
	}
	if !c.OIDC.Enabled {
		return nil
	}
	for _, f := range []struct{ name, value string }{
		{"OIDC_ISSUER_URL", c.OIDC.IssuerURL},
		{"OIDC_CLIENT_ID", c.OIDC.ClientID},
		{"OIDC_CLIENT_SECRET", c.OIDC.ClientSecret},
		{"OIDC_REDIRECT_URL", c.OIDC.RedirectURL},
	} {
		if f.value == "" {
			return fmt.Errorf("%s is required when OIDC_ENABLED=true", f.name)
		}
	}
	// Read and Write are per-cluster roles. As an account level they are
	// collapsed to Member at startup (repository schema migration), so a group
	// mapped to them would lose its effect on the next restart.
	for group, role := range c.OIDC.RoleMapping {
		if isClusterOnlyRole(role) {
			return fmt.Errorf("OIDC_ROLE_MAPPING %s=%s: Read/Write are per-cluster roles; map the group to Admin or Member and grant clusters with %s<cluster-id>:%s groups", group, role, c.OIDC.ClusterGroupPrefix, role)
		}
	}
	if isClusterOnlyRole(c.OIDC.DefaultRole) {
		return fmt.Errorf("OIDC_DEFAULT_ROLE %s: Read/Write are per-cluster roles; use Pending or Member", c.OIDC.DefaultRole)
	}
	for group, grant := range c.OIDC.ClusterGroupMapping {
		if id, role, ok := strings.Cut(grant, ":"); !ok || id == "" || role == "" {
			return fmt.Errorf("OIDC_CLUSTER_GROUP_MAPPING %s=%s: want <group>=<cluster-id>:<role>", group, grant)
		}
	}
	if err := c.validateClusterAddonGroups(); err != nil {
		return err
	}
	if c.OIDC.GoogleGroups.Enabled && c.OIDC.GoogleGroups.CredentialsFile == "" {
		return fmt.Errorf("OIDC_GOOGLE_GROUPS_CREDENTIALS is required when OIDC_GOOGLE_GROUPS_ENABLED=true")
	}
	// The sign-in's access token goes to this address.
	if eg := c.OIDC.EntraGroups; eg.Enabled {
		if u, err := url.Parse(strings.TrimSpace(eg.GraphURL)); err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" {
			return fmt.Errorf("OIDC_ENTRA_GRAPH_URL %q: the https address of Microsoft Graph, such as https://graph.microsoft.com", eg.GraphURL)
		}
	}
	return nil
}

// validateClusterAddonGroups refuses what cannot work: turned off instead, the addon of a person taken out of a group
// would stay with only a log line to say so. A cluster is not checked here (clusters are registered while the service
// runs); a start warns about one that is not.
func (c Config) validateClusterAddonGroups() error {
	o := c.OIDC
	if len(o.BadAddonMapping) > 0 {
		return fmt.Errorf("OIDC_CLUSTER_ADDON_GROUP_MAPPING %q: want <group>=<cluster-id>:<addon>", strings.Join(o.BadAddonMapping, ","))
	}
	groups := make([]string, 0, len(o.ClusterAddonGroupMapping))
	for group := range o.ClusterAddonGroupMapping {
		groups = append(groups, group)
	}
	sort.Strings(groups)
	for _, group := range groups {
		for _, grant := range o.ClusterAddonGroupMapping[group] {
			id, name, ok := strings.Cut(grant, ":")
			if !ok || id == "" || name == "" {
				return fmt.Errorf("OIDC_CLUSTER_ADDON_GROUP_MAPPING %s=%s: want <group>=<cluster-id>:<addon>", group, grant)
			}
			if _, known := model.AddonKeys(name); !known {
				return fmt.Errorf("OIDC_CLUSTER_ADDON_GROUP_MAPPING %s=%s: unknown addon %q", group, grant, name)
			}
		}
	}
	p := o.ClusterAddonGroupPrefix
	if p == "" {
		return nil
	}
	overlaps := func(other string) bool {
		return other != "" && (strings.HasPrefix(p, other) || strings.HasPrefix(other, p))
	}
	if overlaps(o.ClusterGroupPrefix) {
		return fmt.Errorf("OIDC_CLUSTER_ADDON_GROUP_PREFIX %q overlaps OIDC_CLUSTER_GROUP_PREFIX %q", p, o.ClusterGroupPrefix)
	}
	if !o.TeamSync.Enabled {
		return nil
	}
	if overlaps(o.TeamSync.Prefix) {
		return fmt.Errorf("OIDC_CLUSTER_ADDON_GROUP_PREFIX %q overlaps OIDC_TEAM_GROUP_PREFIX %q", p, o.TeamSync.Prefix)
	}
	for group := range o.TeamSync.Mapping {
		if strings.HasPrefix(group, p) {
			return fmt.Errorf("OIDC_TEAM_GROUP_MAPPING group %q starts with OIDC_CLUSTER_ADDON_GROUP_PREFIX %q", group, p)
		}
	}
	return nil
}

func isClusterOnlyRole(name string) bool {
	return name == "Read" || name == "Write"
}

// DisableUnusableTeamSync turns the team sync off and says why when its settings cannot work: a bad value here must
// not stop a sign-in, so the service starts without the sync (the chart refuses the same settings at render). It
// returns "" when the sync is off or its settings are usable.
func (c *Config) DisableUnusableTeamSync() string {
	t := c.OIDC.TeamSync
	if !c.OIDC.Enabled || !t.Enabled {
		return ""
	}
	problem := ""
	cg := c.OIDC.ClusterGroupPrefix
	switch {
	case t.MaxGroups < 1:
		problem = fmt.Sprintf("OIDC_TEAM_MAX_GROUPS must be at least 1 (got %d)", t.MaxGroups)
	case cg != "" && t.Prefix != "" && (strings.HasPrefix(t.Prefix, cg) || strings.HasPrefix(cg, t.Prefix)):
		problem = fmt.Sprintf("OIDC_TEAM_GROUP_PREFIX %q overlaps OIDC_CLUSTER_GROUP_PREFIX %q: a cluster group would be a team", t.Prefix, cg)
	case c.OIDC.GroupsClaim == "" && !c.OIDC.GoogleGroups.Enabled:
		problem = "no source of groups: set OIDC_GROUPS_CLAIM, or OIDC_GOOGLE_GROUPS_ENABLED for Google"
	case len(t.BadMapping) > 0:
		// dropped, the entry would leave a mapping meant to narrow the sync empty, and every group would be a team
		problem = fmt.Sprintf("OIDC_TEAM_GROUP_MAPPING %q: want <group>=<team name>", strings.Join(t.BadMapping, ","))
	}
	// two groups of one team name would leave out the people of one of them (a team has one group)
	groups := make([]string, 0, len(t.Mapping))
	for group := range t.Mapping {
		groups = append(groups, group)
	}
	sort.Strings(groups)
	byName := map[string]string{}
	for _, group := range groups {
		if problem == "" && cg != "" && strings.HasPrefix(group, cg) {
			problem = fmt.Sprintf("OIDC_TEAM_GROUP_MAPPING group %q starts with OIDC_CLUSTER_GROUP_PREFIX %q", group, cg)
		}
		name := strings.TrimSpace(t.Mapping[group])
		if first, dup := byName[name]; dup && problem == "" {
			problem = fmt.Sprintf("OIDC_TEAM_GROUP_MAPPING groups %q and %q are both the team %q; a team has one group", first, group, name)
		}
		byName[name] = group
	}
	if problem != "" {
		c.OIDC.TeamSync.Enabled = false
	}
	return problem
}
