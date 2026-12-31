package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

type RoleHandler struct {
	repo       *repository.Repository
	auditStore audit.Store
	boundSlugs map[string]struct{}
	// cfg is read for the built-in admin's switch and the role names single sign-on gives (SetSignInSettings).
	cfg config.Config
}

// SetSignInSettings gives the handler the sign-in settings its checks read while the built-in admin is off.
func (h *RoleHandler) SetSignInSettings(cfg config.Config) { h.cfg = cfg }

// ssoRoleSetting is the setting through which single sign-on gives the role of this name, "" when none does or while
// the built-in admin is on: taking the name away would fail those sign-ins (oidc_role_missing).
func (h *RoleHandler) ssoRoleSetting(name string) string {
	if !h.cfg.AdminTurnedOff() || !h.cfg.OIDC.Enabled {
		return ""
	}
	for _, role := range h.cfg.OIDC.RoleMapping {
		if role == name {
			return "auth.oidc.roleMapping"
		}
	}
	if h.cfg.OIDC.DefaultRole == name {
		return "auth.oidc.defaultRole"
	}
	return ""
}

// refuseSSORoleName answers a rename or deletion of a role single sign-on gives by name.
func refuseSSORoleName(w http.ResponseWriter, name, setting string) {
	response.JSON(w, http.StatusConflict, map[string]string{
		"detail":  fmt.Sprintf("Single sign-on gives the role %q by name (%s) and the built-in admin account is off. Change the chart value first, then rename or delete the role.", name, setting),
		"code":    "sso_role_name",
		"setting": setting,
	})
}

// NewRoleHandler takes the role names the chart binds on the clusters
// (auth.impersonation.customRoles).
func NewRoleHandler(repo *repository.Repository, auditStore audit.Store, boundRoles []string) *RoleHandler {
	boundSlugs := make(map[string]struct{}, len(boundRoles))
	for _, name := range boundRoles {
		boundSlugs[auth.RoleGroupSlug(name)] = struct{}{}
	}
	return &RoleHandler{repo: repo, auditStore: auditStore, boundSlugs: boundSlugs}
}

// samePermissions compares two permission lists as sets.
func samePermissions(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	seen := make(map[string]struct{}, len(a))
	for _, p := range a {
		seen[p] = struct{}{}
	}
	for _, p := range b {
		if _, ok := seen[p]; !ok {
			return false
		}
	}
	return true
}

// roleState is the audited shape of a role: what changes when permissions
// are granted or taken away.
func roleState(name, description string, permissions []string) map[string]any {
	if permissions == nil {
		permissions = []string{}
	}
	return map[string]any{"name": name, "description": description, "permissions": permissions}
}

// nameTaken is why a role may not take a name: other is the role holding it or
// its group ("" when the database refused the name and no role reads as its
// holder any more).
type nameTaken struct {
	name, other string
	builtin     bool
}

func (t *nameTaken) Error() string {
	switch {
	case t.other == "":
		return fmt.Sprintf("Role name %q makes the same group as another role. Choose another name", t.name)
	case t.other == t.name && t.builtin:
		return fmt.Sprintf("Role %q already exists: it is a built-in role", t.name)
	case t.other == t.name:
		return fmt.Sprintf("Role %q already exists. Choose another name", t.name)
	case t.builtin:
		return fmt.Sprintf("Role name %q is taken: it is the built-in role %s apart from letter case or spaces", t.name, t.other)
	}
	return fmt.Sprintf("Role name %q acts as the same Kubernetes group as role %q (kubeast:role:%s). Choose another name", t.name, t.other, auth.RoleGroupSlug(t.name))
}

// refuseTakenName answers 400 with the English sentence as detail and, for the
// role form's own sentence under the name field, the role holding the name.
func refuseTakenName(w http.ResponseWriter, t *nameTaken) {
	response.JSON(w, http.StatusBadRequest, map[string]any{
		"detail":    t.Error(),
		"code":      "role_name_taken",
		"role":      t.other,
		"builtin":   t.builtin,
		"same_name": t.other == t.name,
	})
}

// roleNameConflict says why a role may not take this name: the group it acts as
// on a cluster comes from the name alone (auth.RoleGroupSlug), so another role
// with the same slug shares that group and its bindings, and a built-in's name
// in other capitals acts as the built-in. id is the role being renamed, 0 for a
// new one. nil means the name is free. Migration 25 renamed the stored roles
// that shared a group, and the database refuses such a name too
// (roles_name_group_key).
func (h *RoleHandler) roleNameConflict(ctx context.Context, name string, id int) (*nameTaken, error) {
	roles, err := h.repo.ListRoleNames(ctx)
	if err != nil {
		return nil, err
	}
	slug := auth.RoleGroupSlug(name)
	for _, other := range roles {
		if other.ID == id || auth.RoleGroupSlug(other.Name) != slug {
			continue
		}
		return &nameTaken{name: name, other: other.Name, builtin: other.IsSystem}, nil
	}
	return nil, nil
}

// takenOnSave reads a save the database refused for the name (two saves at one
// moment) as the refusal the check gives; any other error is returned as it is.
func (h *RoleHandler) takenOnSave(ctx context.Context, name string, id int, err error) error {
	if !repository.IsRoleNameTaken(err) {
		return err
	}
	if t, cerr := h.roleNameConflict(ctx, name, id); cerr == nil && t != nil {
		return t
	}
	return &nameTaken{name: name}
}

// chartBoundCeiling keeps a name out of reach when the chart already binds its
// group: its holders get ClusterRoles no permission key describes, which this
// service cannot read to compare with what the actor holds. Only "*", which acts
// as cluster-admin on every cluster, is known to hold them all. A refusal wraps
// errCeiling.
func (h *RoleHandler) chartBoundCeiling(actor auth.TokenPayload, name string) error {
	slug := auth.RoleGroupSlug(name)
	if _, bound := h.boundSlugs[slug]; !bound || auth.MatchAny(actor.Perms["*"], "*") {
		return nil
	}
	return fmt.Errorf("%w: the chart binds kubeast:role:%s on the clusters (auth.impersonation.customRoles). Only a global admin can give a role this name", errCeiling, slug)
}

// grantedRoleCeiling keeps an edit within what the editor holds where the role
// is in use: its holders get a new key at once, with no grant left to check it,
// so a key the role does not cover yet must be held on every cluster it is
// granted on, as far as it is granted there. A refusal wraps errCeiling.
func (h *RoleHandler) grantedRoleCeiling(ctx context.Context, actor auth.TokenPayload, roleID int, covered, perms []string) error {
	var added []string
	for _, p := range perms {
		if !auth.MatchAny(covered, p) {
			added = append(added, p)
		}
	}
	if len(added) == 0 {
		return nil
	}
	grants, err := h.repo.ListRoleGrants(ctx, roleID)
	if err != nil {
		return err
	}
	var missing []string
	for _, g := range grants {
		missing = append(missing, missingOnCluster(actor, added, g.ClusterID, g.Namespaces)...)
	}
	if len(missing) == 0 {
		return nil
	}
	sort.Strings(missing)
	return fmt.Errorf("%w: this role is granted where you do not hold what it would add: %s", errCeiling, strings.Join(slices.Compact(missing), ", "))
}

// tokensEndedBy says whose issued tokens a role edit makes wrong. A token carries
// a grant's whole permission list and its role's name, from which the cluster
// group comes, and of a global role only "*" and admin.* (permissionMatrixOf).
// Only what was taken away ends a session: an added key reaches holders at their
// next refresh, and a description changes nothing a token holds.
func tokensEndedBy(existing *model.RoleWithPermissions, name string, perms []string) repository.RoleTokens {
	tokens := repository.RoleTokensKept
	if auth.RoleGroupSlug(name) != auth.RoleGroupSlug(existing.Name) {
		tokens = repository.RoleTokensOfGrants
	}
	for _, p := range existing.Permissions {
		if auth.MatchAny(perms, p) {
			continue
		}
		if isGlobalPermission(p) {
			return repository.RoleTokensOfAllHolders
		}
		tokens = repository.RoleTokensOfGrants
	}
	return tokens
}

// ListRoles handles GET /auth/roles (any signed-in caller, for the admin screens' dropdowns)
func (h *RoleHandler) ListRoles(w http.ResponseWriter, r *http.Request) {
	roles, err := h.repo.ListRoles(r.Context())
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	type listedRole struct {
		model.RoleWithPermissions
		// ChartBound: a grant of this role takes a global admin or an Admin of the cluster (chartBoundGrantCeiling).
		ChartBound bool `json:"chart_bound,omitempty"`
		// SameGroupAs: another role this custom role acts as on a cluster, its name differing only in letter case,
		// spaces or punctuation, for the pickers to say so. Migration 25 renamed such roles and the database refuses
		// new ones, so it reads none; the refusals that read it stay as a second check.
		SameGroupAs string `json:"same_group_as,omitempty"`
	}
	names := make([]model.Role, 0, len(roles))
	for _, role := range roles {
		names = append(names, role.Role)
	}
	out := make([]listedRole, 0, len(roles))
	for _, role := range roles {
		slug := auth.RoleGroupSlug(role.Name)
		_, bound := h.boundSlugs[slug]
		out = append(out, listedRole{RoleWithPermissions: role, ChartBound: bound && !builtinSlug(slug), SameGroupAs: sameGroupAs(names, role.Role)})
	}
	response.JSON(w, http.StatusOK, out)
}

// sameGroupAs names the role a custom role shares its group with: a built-in
// first, else the oldest other role of that group. "" for a built-in or a role
// alone in its group. A custom role named as a built-in acts as no role group
// (auth.TakesBuiltinSlug) and one sharing a custom role's group shares its
// bindings, so neither is given on a cluster any more (refuseSharedGroupRole).
func sameGroupAs(roles []model.Role, role model.Role) string {
	if role.IsSystem {
		return ""
	}
	slug := auth.RoleGroupSlug(role.Name)
	other := ""
	for _, r := range roles {
		if r.ID == role.ID || auth.RoleGroupSlug(r.Name) != slug {
			continue
		}
		if r.IsSystem {
			return r.Name
		}
		if other == "" {
			other = r.Name
		}
	}
	return other
}

// sharedGroupRefusal is why a role is not given on a cluster: its name differs
// from another role's only in letter case, spaces or punctuation.
type sharedGroupRefusal struct{ role, other string }

func (e *sharedGroupRefusal) Error() string {
	return fmt.Sprintf("Role %q cannot be given on a cluster: its name differs from role %q only in letter case, spaces or punctuation. Rename it first", e.role, e.other)
}

// sharedGroupOf reads whether the role (by id) shares its group with another
// role; nil when it does not or the role is not there.
func sharedGroupOf(ctx context.Context, repo *repository.Repository, roleID int) (*sharedGroupRefusal, error) {
	roles, err := repo.ListRoleNames(ctx)
	if err != nil {
		return nil, err
	}
	for _, role := range roles {
		if role.ID != roleID {
			continue
		}
		if other := sameGroupAs(roles, role); other != "" {
			return &sharedGroupRefusal{role: role.Name, other: other}, nil
		}
		return nil, nil
	}
	return nil, nil
}

// refuseSharedGroupRole answers 400 with the English sentence as detail and
// code role_same_group with the two names, which the Cluster access pickers and
// the Approve button say in the viewer's language.
func refuseSharedGroupRole(w http.ResponseWriter, e *sharedGroupRefusal) {
	response.JSON(w, http.StatusBadRequest, map[string]any{
		"detail":        e.Error(),
		"code":          "role_same_group",
		"role":          e.role,
		"same_group_as": e.other,
	})
}

// builtinSlug: Read, Write and Admin, which the chart binds only for their grants limited to namespaces.
func builtinSlug(slug string) bool { return slug == "read" || slug == "write" || slug == "admin" }

// ListPermissions handles GET /auth/permissions (UI checkbox grid)
func (h *RoleHandler) ListPermissions(w http.ResponseWriter, r *http.Request) {
	permissions := allPermissions()
	response.JSON(w, http.StatusOK, permissions)
}

// CreateRole handles POST /auth/admin/roles
func (h *RoleHandler) CreateRole(w http.ResponseWriter, r *http.Request) {
	payload, ok := requirePerm(h.auditStore, w, r, "admin.roles.create")
	if !ok {
		return
	}

	var req model.CreateRoleRequest
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
		return
	}
	if strings.TrimSpace(req.Name) == "" {
		response.Error(w, http.StatusBadRequest, "Name required")
		return
	}
	if msg := nameTooLong("name", req.Name, nameMax); msg != "" {
		response.Error(w, http.StatusBadRequest, msg)
		return
	}
	if unknown := unknownPermissions(req.Permissions); len(unknown) > 0 {
		response.Error(w, http.StatusBadRequest, "Unknown permissions: "+strings.Join(unknown, ", "))
		return
	}
	// Ceiling: a role may only carry permissions its creator holds.
	if missing := missingPermissions(payload, req.Permissions, ""); len(missing) > 0 {
		err := ceilingError(missing)
		writeAudit(h.auditStore, r, payload, auditEvent{action: "admin.roles.create", targetType: "role", after: roleState(req.Name, req.Description, req.Permissions), err: err})
		response.Error(w, http.StatusForbidden, err.Error())
		return
	}
	conflict, err := h.roleNameConflict(r.Context(), req.Name, 0)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if conflict != nil {
		writeAudit(h.auditStore, r, payload, auditEvent{action: "admin.roles.create", targetType: "role", after: roleState(req.Name, req.Description, req.Permissions), err: conflict})
		refuseTakenName(w, conflict)
		return
	}
	if err := h.chartBoundCeiling(payload, req.Name); err != nil {
		writeAudit(h.auditStore, r, payload, auditEvent{action: "admin.roles.create", targetType: "role", after: roleState(req.Name, req.Description, req.Permissions), err: err})
		response.Error(w, http.StatusForbidden, err.Error())
		return
	}

	asked := holdsAdminPermission(req.Permissions)
	if asked && askAdminRecentSignIn(w, r, h.cfg, h.repo, h.auditStore, payload, auditEvent{action: "admin.roles.create", targetType: "role",
		after: roleState(req.Name, req.Description, req.Permissions)}) {
		return
	}

	role, err := h.repo.CreateRole(r.Context(), req.Name, req.Description, req.Permissions)
	err = h.takenOnSave(r.Context(), req.Name, 0, err)
	ev := auditEvent{action: "admin.roles.create", targetType: "role", after: provedIf(asked, payload, roleState(req.Name, req.Description, req.Permissions)), err: err}
	if role != nil {
		ev.targetID = strconv.Itoa(role.ID)
	}
	writeAudit(h.auditStore, r, payload, ev)
	var taken *nameTaken
	if errors.As(err, &taken) {
		refuseTakenName(w, taken)
		return
	}
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	response.JSON(w, http.StatusCreated, role)
}

// UpdateRole handles PUT /auth/admin/roles/{id}
func (h *RoleHandler) UpdateRole(w http.ResponseWriter, r *http.Request) {
	payload, ok := requirePerm(h.auditStore, w, r, "admin.roles.update")
	if !ok {
		return
	}

	id, err := strconv.Atoi(chi.URLParam(r, "id"))
	if err != nil {
		response.Error(w, http.StatusBadRequest, "Invalid ID")
		return
	}

	existing, err := h.repo.GetRoleByID(r.Context(), id)
	if err != nil || existing == nil {
		response.Error(w, http.StatusNotFound, "Role not found")
		return
	}

	var req model.UpdateRolePermissionsRequest
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
		return
	}
	if msg := changedNameTooLong("name", req.Name, existing.Name, nameMax); msg != "" {
		response.Error(w, http.StatusBadRequest, msg)
		return
	}

	// System roles: the seed (repository.SeedSystemRoles) is the source of
	// truth for their name and permissions; only the description may change.
	name := req.Name
	if existing.IsSystem && name != existing.Name {
		response.Error(w, http.StatusBadRequest, "Cannot rename system role")
		return
	}
	if existing.IsSystem && !samePermissions(existing.Permissions, req.Permissions) {
		err := errors.New("system role permissions are fixed")
		writeAudit(h.auditStore, r, payload, auditEvent{action: "admin.roles.update", targetType: "role", targetID: strconv.Itoa(id),
			before: roleState(existing.Name, existing.Description, existing.Permissions), after: roleState(name, req.Description, req.Permissions), err: err})
		response.Error(w, http.StatusForbidden, "System role permissions are fixed")
		return
	}
	if unknown := unknownPermissions(req.Permissions); len(unknown) > 0 {
		response.Error(w, http.StatusBadRequest, "Unknown permissions: "+strings.Join(unknown, ", "))
		return
	}
	// Ceiling: the role may only carry permissions the editor holds.
	if missing := missingPermissions(payload, req.Permissions, ""); len(missing) > 0 {
		err := ceilingError(missing)
		writeAudit(h.auditStore, r, payload, auditEvent{action: "admin.roles.update", targetType: "role", targetID: strconv.Itoa(id),
			before: roleState(existing.Name, existing.Description, existing.Permissions), after: roleState(name, req.Description, req.Permissions), err: err})
		response.Error(w, http.StatusForbidden, err.Error())
		return
	}
	if err := h.grantedRoleCeiling(r.Context(), payload, id, existing.Permissions, req.Permissions); err != nil {
		if !errors.Is(err, errCeiling) {
			response.InternalError(w, r, err)
			return
		}
		writeAudit(h.auditStore, r, payload, auditEvent{action: "admin.roles.update", targetType: "role", targetID: strconv.Itoa(id),
			before: roleState(existing.Name, existing.Description, existing.Permissions), after: roleState(name, req.Description, req.Permissions), err: err})
		response.Error(w, http.StatusForbidden, err.Error())
		return
	}
	// A rename only: a stored name stays usable whatever it is, also through the
	// screen, which sends it trimmed.
	sameName := strings.TrimSpace(name) == strings.TrimSpace(existing.Name)
	if !sameName {
		if strings.TrimSpace(name) == "" {
			response.Error(w, http.StatusBadRequest, "Name required")
			return
		}
		conflict, err := h.roleNameConflict(r.Context(), name, id)
		if err != nil {
			response.InternalError(w, r, err)
			return
		}
		if conflict != nil {
			writeAudit(h.auditStore, r, payload, auditEvent{action: "admin.roles.update", targetType: "role", targetID: strconv.Itoa(id),
				before: roleState(existing.Name, existing.Description, existing.Permissions), after: roleState(name, req.Description, req.Permissions), err: conflict})
			refuseTakenName(w, conflict)
			return
		}
		if auth.RoleGroupSlug(name) != auth.RoleGroupSlug(existing.Name) {
			if err := h.chartBoundCeiling(payload, name); err != nil {
				writeAudit(h.auditStore, r, payload, auditEvent{action: "admin.roles.update", targetType: "role", targetID: strconv.Itoa(id),
					before: roleState(existing.Name, existing.Description, existing.Permissions), after: roleState(name, req.Description, req.Permissions), err: err})
				response.Error(w, http.StatusForbidden, err.Error())
				return
			}
		}
	}

	if name != existing.Name {
		if setting := h.ssoRoleSetting(existing.Name); setting != "" {
			writeAudit(h.auditStore, r, payload, auditEvent{action: "admin.roles.update", targetType: "role", targetID: strconv.Itoa(id),
				before: roleState(existing.Name, existing.Description, existing.Permissions), after: roleState(name, req.Description, req.Permissions), err: errors.New("sso_role_name")})
			refuseSSORoleName(w, existing.Name, setting)
			return
		}
	}

	// Admin permissions reach everyone who holds the role, and single sign-on finds a role by its name: adding one, or
	// renaming a role that has one, asks for a recent proof. Taking away does not.
	renamesAdmin := name != existing.Name && (holdsAdminPermission(existing.Permissions) || holdsAdminPermission(req.Permissions))
	asked := renamesAdmin || addsAdminPermission(existing.Permissions, req.Permissions)
	if asked && askAdminRecentSignIn(w, r, h.cfg, h.repo, h.auditStore, payload, auditEvent{action: "admin.roles.update", targetType: "role", targetID: strconv.Itoa(id),
		before: roleState(existing.Name, existing.Description, existing.Permissions), after: roleState(name, req.Description, req.Permissions)}) {
		return
	}

	rule := AdminRule(h.cfg)
	role, err := h.repo.UpdateRoleKeepingAdmin(r.Context(), rule, id, name, req.Description, req.Permissions, tokensEndedBy(existing, name, req.Permissions))
	err = h.takenOnSave(r.Context(), name, id, err)
	writeAudit(h.auditStore, r, payload, auditEvent{
		action: "admin.roles.update", targetType: "role", targetID: strconv.Itoa(id),
		before: roleState(existing.Name, existing.Description, existing.Permissions),
		after:  provedIf(asked, payload, roleState(name, req.Description, req.Permissions)), err: err,
	})
	var taken *nameTaken
	if errors.As(err, &taken) {
		refuseTakenName(w, taken)
		return
	}
	if errors.Is(err, repository.ErrLastAdmin) {
		refuseLastAdmin(w)
		return
	}
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, h.updatedRole(r.Context(), payload, rule, role))
}

// updatedRole is the answer of a role edit: to the editor of their own role, while the built-in admin is off, it adds
// the admins who can still get in.
func (h *RoleHandler) updatedRole(ctx context.Context, payload auth.TokenPayload, rule *repository.AdminRule, role *model.RoleWithPermissions) any {
	answer := struct {
		*model.RoleWithPermissions
		*model.AdminsLeft
	}{RoleWithPermissions: role}
	if rule != nil {
		if actor, err := h.repo.GetUserByID(ctx, payload.UserID); err == nil && actor != nil && actor.RoleID == role.ID {
			answer.AdminsLeft = adminsLeft(ctx, h.repo, rule)
		}
	}
	return answer
}

// DeleteRole handles DELETE /auth/admin/roles/{id}
func (h *RoleHandler) DeleteRole(w http.ResponseWriter, r *http.Request) {
	payload, ok := requirePerm(h.auditStore, w, r, "admin.roles.delete")
	if !ok {
		return
	}

	id, err := strconv.Atoi(chi.URLParam(r, "id"))
	if err != nil {
		response.Error(w, http.StatusBadRequest, "Invalid ID")
		return
	}

	existing, err := h.repo.GetRoleByID(r.Context(), id)
	if err != nil || existing == nil {
		response.Error(w, http.StatusNotFound, "Role not found")
		return
	}
	if existing.IsSystem {
		response.Error(w, http.StatusBadRequest, "Cannot delete system role")
		return
	}
	// A role still held or asked for stays: deleting it would fail on the foreign keys.
	users, grants, requests, err := h.repo.RoleUsage(r.Context(), id)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if users+grants+requests > 0 {
		inUse := fmt.Errorf("role %s is in use: %d accounts, %d cluster grants, %d access requests", existing.Name, users, grants, requests)
		writeAudit(h.auditStore, r, payload, auditEvent{
			action: "admin.roles.delete", targetType: "role", targetID: strconv.Itoa(id),
			before: roleState(existing.Name, existing.Description, existing.Permissions), err: inUse,
		})
		// code and counts for the screen's own sentence (Role Management), detail for API callers
		response.JSON(w, http.StatusConflict, map[string]any{
			"detail":          fmt.Sprintf("Role %q is still in use (accounts %d, cluster grants %d, access requests %d). Give them another role first.", existing.Name, users, grants, requests),
			"code":            "role_in_use",
			"accounts":        users,
			"cluster_grants":  grants,
			"access_requests": requests,
		})
		return
	}

	if setting := h.ssoRoleSetting(existing.Name); setting != "" {
		writeAudit(h.auditStore, r, payload, auditEvent{action: "admin.roles.delete", targetType: "role", targetID: strconv.Itoa(id),
			before: roleState(existing.Name, existing.Description, existing.Permissions), err: errors.New("sso_role_name")})
		refuseSSORoleName(w, existing.Name, setting)
		return
	}
	err = h.repo.DeleteRole(r.Context(), id)
	writeAudit(h.auditStore, r, payload, auditEvent{
		action: "admin.roles.delete", targetType: "role", targetID: strconv.Itoa(id),
		before: roleState(existing.Name, existing.Description, existing.Permissions), err: err,
	})
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// allPermissions returns the full permission catalog for the UI: the categories the core and each module declare
// (permissionDeclarations), in their order. Source language is English; the frontend translates by category name /
// permission key (adminRoles.catalog.* in its locale files).
func allPermissions() []map[string]interface{} {
	var categories []permissionCategory
	for _, declared := range permissionDeclarations {
		categories = append(categories, declared()...)
	}
	sort.SliceStable(categories, func(i, j int) bool { return categories[i].order < categories[j].order })
	catalog := make([]map[string]interface{}, 0, len(categories))
	for _, c := range categories {
		catalog = append(catalog, map[string]interface{}{"category": c.name, "permissions": c.keys})
	}
	return catalog
}

// perm is a key of the catalog and what it lets one do.
type perm struct {
	Key         string `json:"key"`
	Description string `json:"description"`
}

// permissionCategory is a category of the catalog: its place among the categories, its name and its keys.
type permissionCategory struct {
	order int
	name  string
	keys  []perm
}

// permissionDeclarations are the functions that declare the catalog's categories: the core's and each module's. A
// module adds its own, with places of its own among the categories.
var permissionDeclarations = []func() []permissionCategory{corePermissions, consolePermissions, dashboardsPermissions, coreAdminPermissions}

// corePermissions: every key at once and the menus.
func corePermissions() []permissionCategory {
	return []permissionCategory{
		{10, "All", []perm{
			{"*", "All permissions"},
		}},
		{20, "Menu", []perm{
			{"menu.*", "All menus"},
			{"menu.dashboard", "Dashboard"},
			{"menu.workloads", "Workloads"},
			{"menu.network", "Network"},
			{"menu.storage", "Storage"},
			{"menu.security", "Security"},
			{"menu.cluster", "Cluster"},
			{"menu.gateway", "Gateway"},
			{"menu.gpu", "GPU"},
			{"menu.helm", "Helm"},
			{"menu.configuration", "Configuration"},
			{"menu.admin", "Admin"},
		}},
	}
}

// consolePermissions: the keys of the console module's features, the resources of the clusters and the AI tools.
func consolePermissions() []permissionCategory {
	return []permissionCategory{
		{30, "Resources", []perm{
			{"resource.*.*", "All resources, every action"},
			{"resource.*.read", "Opens the lists and details of every kind, and Pod logs, log search, Alerts, Helm, Cost, Policy Reports and network reads. The cluster's RBAC still decides what the role's group sees."},
			{"resource.objects.read", "Lists and details of every kind, without Pod logs, log search, Alerts, Helm, Cost, Policy Reports or network reads. Without this or All resources: read a role's screens read nothing."},
			{"resource.*.create", "All resources: create"},
			{"resource.*.edit", "All resources: edit"},
			{"resource.*.delete", "All resources: delete"},
		}},
		{40, "Node", []perm{
			{"resource.node.cordon", "Cordon / uncordon"},
			{"resource.node.drain", "Drain"},
			{"resource.node.shell", "Node shell"},
		}},
		{50, "Cluster", []perm{
			{"resource.hygiene.scan", "View this cluster's hygiene report (not in Read or Write; Admin holds it)"},
		}},
		{60, "Pod", []perm{
			{"resource.pod.exec", "Pod exec"},
			{"resource.pod.debug", "Debug containers (adds a container to a pod that runs as the target program's user, so it can read that program's environment and files, Secrets included, and stop it; not in Read or Write; Admin holds it)"},
			{"resource.pod.logfile", "Read log files inside containers"},
		}},
		{70, "Workload", []perm{
			{"resource.workload.restart", "Restart"},
			{"resource.workload.rollback", "Rollback"},
			{"resource.cronjob.suspend", "Suspend CronJob"},
			{"resource.cronjob.trigger", "Run CronJob now"},
		}},
		{80, "Secret", []perm{
			{"resource.secret.reveal", "Reveal Secret values"},
		}},
		{90, "Alerts", []perm{
			{"resource.alert.silence", "Create and expire alert silences"},
			{"resource.alert.investigate", "Start an AI investigation of an alert now (Alerts inbox)"},
			{"resource.alertrule.write", "Change alert rules (needs a grant of the whole cluster)"},
			{"resource.alertreceiver.write", "Change where alerts are sent in alerting.mode b (not in Read or Write; Admin holds it)"},
		}},
		{100, "Network", []perm{
			{"resource.networkflow.read", "Read network flows and drop counts (Hubble)"},
		}},
		{110, "Helm", []perm{
			{"resource.helm.*", "All Helm actions"},
			{"resource.helm.read", "View releases"},
			{"resource.helm.rollback", "Roll back releases"},
			{"resource.helm.upgrade", "Upgrade releases (edit values)"},
			{"resource.helm.uninstall", "Uninstall releases"},
			{"resource.helm.test", "Run release tests"},
		}},
		{120, "AI tools", []perm{
			{"ai.tool.*", "All AI tools (each call also needs the permission its screen asks for)"},
			{"ai.tool.get_cluster_overview", "Read tool: cluster overview"},
			{"ai.tool.get_pod_metrics", "Read tool: pod metrics"},
			{"ai.tool.get_node_metrics", "Read tool: node metrics"},
			{"ai.tool.k8s_get_resources", "Read tool: list resources"},
			{"ai.tool.k8s_get_resource_yaml", "Read tool: resource YAML"},
			{"ai.tool.k8s_describe_resource", "Read tool: describe a resource"},
			{"ai.tool.k8s_get_pod_logs", "Read tool: pod logs"},
			{"ai.tool.k8s_get_events", "Read tool: events"},
			{"ai.tool.k8s_get_available_api_resources", "Read tool: API resources"},
			{"ai.tool.k8s_get_cluster_configuration", "Read tool: cluster configuration"},
			{"ai.tool.k8s_check_service_connectivity", "Read tool: service connectivity"},
			{"ai.tool.k8s_find_resource", "Read tool: find resources by name or label"},
			{"ai.tool.k8s_explain", "Read tool: explain a resource type or field"},
			{"ai.tool.issues", "Read tool: the cluster issue check"},
			{"ai.tool.metrics_query", "Read tool: PromQL through the cluster's Prometheus"},
			{"ai.tool.metrics_names", "Read tool: find metric names in the cluster's Prometheus"},
			{"ai.tool.metrics_labels", "Read tool: label names and values in the cluster's Prometheus"},
			{"ai.tool.metrics_rules", "Read tool: alerting and recording rules of the cluster's Prometheus"},
			{"ai.tool.metrics_targets", "Read tool: scrape targets of the cluster's Prometheus"},
			{"ai.tool.logsearch", "Read tool: search the log store"},
			{"ai.tool.logs_query", "Read tool: LogQL on the log store (lines, or series for counts over time)"},
			{"ai.tool.logs_labels", "Read tool: label names and values on the log store"},
			{"ai.tool.logs_patterns", "Read tool: log patterns from the log store"},
			{"ai.tool.traces_search", "Read tool: TraceQL search on the trace store"},
			{"ai.tool.traces_get", "Read tool: one trace's spans by ID"},
			{"ai.tool.traces_tags", "Read tool: span attribute names and values on the trace store"},
			{"ai.tool.traces_metrics", "Read tool: TraceQL metrics (rate, error rate, latency) over time"},
			{"ai.tool.traces_compare", "Read tool: fastest, typical and slowest traces"},
			{"ai.tool.alerts_list", "Read tool: the cluster's alerts and silences in the alert store"},
			{"ai.tool.policy_reports", "Read tool: policy report summary and results"},
			{"ai.tool.helm_read", "Read tool: Helm releases read-only (values, history, diff)"},
			{"ai.tool.cost", "Read tool: OpenCost allocation"},
			{"ai.tool.optimization", "Read tool: requests vs usage with recommendations"},
			{"ai.tool.can_i", "Read tool: whether the user may do an action (can-i)"},
			{"ai.tool.network_policy_check", "Read tool: whether NetworkPolicy allows a connection"},
			{"ai.tool.network_flows", "Read tool: recent network flows (Hubble)"},
			{"ai.tool.network_drops", "Read tool: network drops by reason and peer (Hubble metrics)"},
			{"ai.tool.network_top_flows", "Read tool: top talkers from AWS Network Flow Monitor"},
			{"ai.tool.resource_graph", "Read tool: a namespace's resource graph"},
			{"ai.tool.applications", "Read tool: applications and their status"},
			{"ai.tool.timeline", "Read tool: change history (events and rollouts)"},
			{"ai.tool.gpu", "Read tool: GPU and DRA summary"},
			{"ai.tool.anomaly_rank", "Read tool: what differs from the window before, ranked"},
			{"ai.tool.hygiene", "Admin tool: the cluster hygiene report"},
			{"ai.tool.k8s_jq_query", "Read tool: a resource list filtered by jq"},
			{"ai.tool.k8s_tabular_query", "Read tool: a resource list as chosen columns"},
			{"ai.tool.k8s_count", "Read tool: count objects, grouped by a field"},
			{"ai.tool.k8s_diff", "Write tool: preview a manifest's changes (server dry run, nothing applied)"},
			{"ai.tool.gitops_status", "Read tool: Argo CD Application status (sync, health, operation, conditions)"},
			{"ai.tool.clusters_list", "Read tool: the clusters the user can see and their connection status"},
			{"ai.tool.pod_rbac", "Read tool: a pod's service account and the roles bound to it"},
			{"ai.tool.logfiles", "Read tool: log files inside a container (also needs Read log files inside containers)"},
			{"ai.tool.storage_summary", "Read tool: claims and volumes by status, their usage and topology"},
			{"ai.tool.network_policy_effective", "Read tool: the NetworkPolicies that select a pod or workload"},
			{"ai.tool.limit_range_violations", "Read tool: the containers outside a LimitRange's bounds"},
			{"ai.tool.alerts_inbox", "Read tool: the Alerts inbox with its marks and notes"},
			{"ai.tool.alert_investigate", "Start an AI investigation of an alert from the chat (also needs Investigate now and reading its pods)"},
			{"ai.tool.audit_search", "Admin tool: search the Kubeast audit log"},
			{"ai.tool.nodes_stats_summary", "Admin tool: a node's kubelet stats summary (cpu, memory, fs, PSI, top pods)"},
			{"ai.tool.nodes_log", "Admin tool: a node's kubelet and system logs"},
			{"ai.tool.access_review", "Admin tool: who has what (access review report and past sign-offs)"},
			{"ai.tool.ai_usage", "Admin tool: AI use by user, model or cluster"},
			{"ai.tool.access_requests", "Admin tool: read access requests (deciding stays on the screen)"},
			{"ai.tool.audit_integrity", "Admin tool: how far the audit log's chain is sealed"},
			{"ai.tool.hygiene_history", "Admin tool: a cluster's hygiene sign-offs"},
			{"ai.tool.investigations", "Admin tool: alert investigation reports (opening one is recorded)"},
			{"ai.tool.ai_models", "Admin tool: AI models, without keys or addresses"},
			{"ai.tool.session_recordings", "Admin tool: terminal session recordings' details, never what the terminal showed"},
			{"ai.tool.k8s_execute_command", "Run a command in a pod (also needs Pod exec)"},
			{"ai.tool.k8s_cordon_node", "Cordon or uncordon a node (also needs Cordon / uncordon)"},
			{"ai.tool.k8s_cronjob_suspend", "Suspend a CronJob or let it run again (also needs Suspend CronJob)"},
			{"ai.tool.k8s_cronjob_trigger", "Run a CronJob now (also needs Run CronJob now)"},
			{"ai.mcp.use", "Connect an external AI agent (MCP) to this cluster"},
		}},
	}
}

// dashboardsPermissions: the dashboards module's keys, which dashboards-service asks on a dashboard's cluster, and its
// AI tools' (the aiTools of helm/kubeast/files/modules/dashboards.yaml), which ai-service asks in the chat's cluster.
func dashboardsPermissions() []permissionCategory {
	return []permissionCategory{
		{115, "Dashboards", []perm{
			{"resource.dashboard.read", "View the dashboards of the cluster (the dashboards module)"},
			{"resource.dashboard.write", "Create, change, delete and restore the dashboards of the cluster (the dashboards module)"},
			{"resource.dashboard.manage", "Change the view-only dashboards of the cluster, see its view-only team dashboards, and choose who else may edit (the dashboards module)"},
			{"ai.tool.dashboards_search", "Read tool: find dashboards (also needs viewing the dashboards)"},
			{"ai.tool.dashboards_get", "Read tool: one dashboard's panels, queries and variables (also needs viewing the dashboards)"},
			{"ai.tool.dashboards_signal_links", "Read tool: a span's logs, metrics and pod, and a pod's traces, as the trace view links them (also needs viewing pods)"},
			{"ai.tool.dashboards_versions", "Read tool: a dashboard's kept versions and one version's document (also needs viewing the dashboards)"},
			{"ai.tool.dashboards_version_get", "Read tool: one kept version of a dashboard as it was saved (also needs viewing the dashboards)"},
			{"ai.tool.dashboards_panel_query", "Read tool: run one panel's Prometheus queries as you and read a summary of the series (also needs viewing the dashboards)"},
			{"ai.tool.dashboards_profiles", "Read tool: a profile's top functions over a range for a service or pod, worked out by code (also needs viewing pods)"},
			{"ai.tool.dashboards_panel_state", "Read tool: each panel's state on a dashboard (over a threshold, no data, or why it is not drawn), worked out by code (also needs viewing the dashboards)"},
			{"ai.tool.dashboards_create", "Save a new dashboard from the chat once approved (also needs changing the dashboards)"},
			{"ai.tool.dashboards_patch", "Change a dashboard from the chat once approved (also needs changing the dashboards)"},
			{"ai.tool.dashboards_import_grafana", "Import a Grafana dashboard from the chat once approved (also needs changing the dashboards)"},
			{"ai.tool.dashboards_restore", "Bring back a kept version of a dashboard from the chat once approved (also needs changing the dashboards)"},
			{"ai.tool.dashboards_assist", "The panel editor's AI help: fix or write a query, change a unit or threshold, explain a panel; it fills the draft and saves nothing (also needs viewing the dashboards, and changing them for the actions)"},
			{"ai.tool.dashboards_analysis", "Read tool: a panel's chosen range against the range before it, worked out by code with no model call (also needs viewing the dashboards)"},
			{"ai.tool.dashboards_guided", "Guided checks: a symptom's steps pressed one at a time from the alert window, each reading at most four queries and asking the model once (also needs viewing the dashboards)"},
		}},
	}
}

// coreAdminPermissions: the keys of the admin pages, last in the catalog.
func coreAdminPermissions() []permissionCategory {
	return []permissionCategory{
		{130, "Admin", []perm{
			{"admin.*", "All admin features"},
			{"admin.users.*", "User management"},
			{"admin.users.create", "Create users"},
			{"admin.users.read", "View users"},
			{"admin.users.update", "Update users"},
			{"admin.users.delete", "Delete users"},
			{"admin.clusters.*", "Cluster management"},
			{"admin.clusters.list", "List every registered cluster"},
			{"admin.clusters.create", "Register clusters"},
			{"admin.clusters.update", "Update cluster settings"},
			{"admin.clusters.delete", "Remove clusters"},
			{"admin.alerting.manage", "Alerting settings of the install"},
			{"admin.roles.*", "Role management"},
			{"admin.roles.create", "Create roles"},
			{"admin.roles.update", "Update roles"},
			{"admin.roles.delete", "Delete roles"},
			{"admin.organizations.*", "Team management"},
			{"admin.organizations.create", "Create teams"},
			{"admin.organizations.delete", "Delete teams"},
			{"admin.ai_models.*", "AI model settings"},
			{"admin.audit.read", "View audit log"},
			{"admin.audit.export", "Export audit log (CSV)"},
			{"admin.sessions.read", "View terminal session recordings"},
			{"admin.review.read", "View the access review report"},
			{"admin.review.export", "Export the access review (CSV)"},
			{"admin.review.signoff", "Sign off an access review"},
			{"admin.hygiene.read", "View the hygiene report of every cluster"},
			{"admin.hygiene.export", "Export the cluster hygiene report (CSV/JSON)"},
			{"admin.hygiene.signoff", "Sign off a cluster hygiene report"},
			{"admin.investigations.read", "View alert investigation reports"},
			{"admin.nodes.read", "Read node internals through the API server proxy: kubelet stats summary and node logs"},
			{"admin.dashboards.provisioning", "See and re-read the dashboard files, and delete a team dashboard whose file is gone, also outside its teams (the dashboards module)"},
		}},
	}
}
