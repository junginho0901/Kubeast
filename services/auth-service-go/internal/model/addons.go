package model

import (
	"slices"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// An addon is a fixed set of permission keys given on top of a cluster grant's role: the role, and with it the group
// Kubeast acts as on the cluster, stays. Only keys Kubeast alone judges belong in one; a key a cluster's RBAC would have
// to allow too shows a button the cluster refuses.

// AddonDashboardWrite writes the cluster's dashboards.
const AddonDashboardWrite = "dashboard-write"

var addonKeys = map[string][]string{
	AddonDashboardWrite: {
		"resource.dashboard.write",
		"ai.tool.dashboards_assist",
		"ai.tool.dashboards_create",
		"ai.tool.dashboards_patch",
		"ai.tool.dashboards_import_grafana",
		"ai.tool.dashboards_restore",
	},
}

// AddonKeys is the keys of the addon name, and whether there is one.
func AddonKeys(name string) ([]string, bool) {
	keys, ok := addonKeys[name]
	return slices.Clone(keys), ok
}

// WithAddons is rolePerms and the keys of addons the role does not already give, sorted when a key was added. A name
// that is no addon of this release adds nothing.
func WithAddons(rolePerms, addons []string) []string {
	out := rolePerms
	for _, name := range addons {
		for _, key := range addonKeys[name] {
			if !auth.MatchAny(out, key) {
				out = append(slices.Clip(out), key)
			}
		}
	}
	if len(out) > len(rolePerms) {
		slices.Sort(out)
	}
	return out
}
