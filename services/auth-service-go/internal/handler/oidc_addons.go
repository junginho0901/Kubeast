package handler

import (
	"log/slog"
	"net/http"
	"slices"
	"strings"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// Addons from sign-in groups (docs/oidc.md, "Addons from groups").

// addonGroupsSet: the chart names groups that give addons, so the groups are what a grant's addons are.
func addonGroupsSet(o config.OIDCConfig) bool {
	return o.ClusterAddonGroupPrefix != "" || len(o.ClusterAddonGroupMapping) > 0
}

// clusterAddonsOf: cluster → the addons the groups give there, sorted and without repeats, from the prefix groups and
// the addon group mapping. Only addons of this release are taken.
func (h *AuthHandler) clusterAddonsOf(groups []string) map[string][]string {
	o := h.cfg.OIDC
	out := map[string][]string{}
	give := func(grant string) {
		id, name, ok := strings.Cut(grant, ":")
		if !ok || id == "" || name == "" {
			return
		}
		if _, known := model.AddonKeys(name); !known {
			slog.Warn("oidc: cluster addon group names an unknown addon, skipped", "cluster", id, "addon", name)
			return
		}
		if !slices.Contains(out[id], name) {
			out[id] = append(out[id], name)
			slices.Sort(out[id])
		}
	}
	for _, g := range groups {
		if p := o.ClusterAddonGroupPrefix; p != "" && strings.HasPrefix(g, p) {
			give(strings.TrimPrefix(g, p))
		}
		for _, grant := range o.ClusterAddonGroupMapping[g] {
			give(grant)
		}
	}
	return out
}

// syncClusterAddons makes the addons of the user's grants what the groups give, after the roles are synced; each grant
// that changes is a user.cluster_addon.set row, and the user's tokens end with the change. Nothing is given on a cluster
// without a grant, nor added to one that is limited to namespaces or past its end.
func (h *AuthHandler) syncClusterAddons(r *http.Request, user *model.User, want map[string][]string) error {
	ctx := r.Context()
	grants, err := h.repo.SyncUserClusterAddonsEndingTokens(ctx, user.ID, want)
	if err != nil {
		return err
	}
	self := auth.TokenPayload{UserID: user.ID, Email: user.Email}
	held := map[string]bool{}
	for _, g := range grants {
		held[g.ClusterID] = true
		if len(g.Withheld) > 0 {
			slog.Warn("oidc: addon not added to a grant that is limited to namespaces or past its end, skipped",
				"cluster", g.ClusterID, "addons", g.Withheld)
		}
		if slices.Equal(g.Before, g.After) {
			continue
		}
		h.auditClusterAccess(r, clusterAddonAction, self, user.ID, user.Email, g.ClusterID,
			map[string]any{"addons": append([]string{}, g.Before...)},
			map[string]any{"addons": append([]string{}, g.After...), "via": "oidc"}, nil)
	}
	for clusterID, names := range want {
		if !held[clusterID] {
			slog.Warn("oidc: cluster addon group names a cluster without a grant, skipped", "cluster", clusterID, "addons", names)
		}
	}
	// Read again even when nothing changed: a sign-in that ran beside this one may have made the change and moved the
	// version, and a token from the old one would be refused at once.
	user.TokenVersion, err = h.repo.GetTokenVersion(ctx, user.ID)
	return err
}
