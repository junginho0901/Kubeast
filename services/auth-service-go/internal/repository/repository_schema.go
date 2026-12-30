package repository

import (
	"context"
	"fmt"
	"slices"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The schema (tables, columns, indexes) is defined by the versioned migrations
// in services/pkg/dbmigrate and applied before this repository is used.

// ReadAIToolPermissions are the ai.tool.* permissions of the read-only AI
// tools (ai-service READONLY_TOOL_NAMES — its tests/test_read_tool_lists.py
// holds the two lists the same): the Read role gets exactly these, never a
// write tool.
var ReadAIToolPermissions = []string{
	"ai.tool.get_cluster_overview",
	"ai.tool.get_pod_metrics",
	"ai.tool.get_node_metrics",
	"ai.tool.k8s_get_resources",
	"ai.tool.k8s_get_resource_yaml",
	"ai.tool.k8s_describe_resource",
	"ai.tool.k8s_get_pod_logs",
	"ai.tool.k8s_get_events",
	"ai.tool.k8s_get_available_api_resources",
	"ai.tool.k8s_get_cluster_configuration",
	"ai.tool.k8s_check_service_connectivity",
	"ai.tool.k8s_find_resource",
	"ai.tool.k8s_explain",
	"ai.tool.issues",
	"ai.tool.metrics_query",
	"ai.tool.metrics_names",
	"ai.tool.metrics_labels",
	"ai.tool.metrics_rules",
	"ai.tool.metrics_targets",
	"ai.tool.logsearch",
	"ai.tool.logs_query",
	"ai.tool.logs_labels",
	"ai.tool.logs_patterns",
	"ai.tool.traces_search",
	"ai.tool.traces_get",
	"ai.tool.traces_tags",
	"ai.tool.traces_metrics",
	"ai.tool.traces_compare",
	"ai.tool.alerts_list",
	"ai.tool.policy_reports",
	"ai.tool.helm_read",
	"ai.tool.cost",
	"ai.tool.optimization",
	"ai.tool.can_i",
	"ai.tool.network_policy_check",
	"ai.tool.network_flows",
	"ai.tool.network_drops",
	"ai.tool.network_top_flows",
	"ai.tool.resource_graph",
	"ai.tool.applications",
	"ai.tool.timeline",
	"ai.tool.gpu",
	"ai.tool.anomaly_rank",
	"ai.tool.k8s_jq_query",
	"ai.tool.k8s_tabular_query",
	"ai.tool.k8s_count",
	"ai.tool.gitops_status",
	"ai.tool.clusters_list",
	"ai.tool.pod_rbac",
	"ai.tool.logfiles",
	"ai.tool.storage_summary",
	"ai.tool.network_policy_effective",
	"ai.tool.limit_range_violations",
	"ai.tool.alerts_inbox",
}

// ModuleReadAIToolPermissions are the ai.tool.* keys of the modules' read tools (the aiTools of
// helm/kubeast/files/modules/*.yaml that do not write, which ai-service offers in the chat while their module is on —
// its tests/test_read_tool_lists.py holds the two lists the same). The Read role has them; the investigator does not
// (no module tool in an investigation yet).
var ModuleReadAIToolPermissions = []string{
	"ai.tool.dashboards_search",
	"ai.tool.dashboards_get",
	"ai.tool.dashboards_signal_links",
	"ai.tool.dashboards_versions",
	"ai.tool.dashboards_version_get",
	"ai.tool.dashboards_panel_query",
	"ai.tool.dashboards_profiles",
	"ai.tool.dashboards_panel_state",
	"ai.tool.dashboards_analysis",
}

// InvestigatorPermissions is what the alert investigator's token carries: the
// read tools, what k8s-service asks for a list or detail, and resource.pod.read,
// which it asks before it searches the log store (the cluster itself still
// decides through the investigator's RBAC). Not resource.*.read, which would add
// Helm, Cost and the network reads.
var InvestigatorPermissions = append(append([]string{}, ReadAIToolPermissions...), auth.PermObjectsRead, "resource.pod.read")

// InvestigatorNetworkPolicyRead is what network_policy_check and network_policy_effective ask beside their ai.tool.*
// keys (the NetworkPolicy check's screen); the investigator's ClusterRole already reads NetworkPolicies.
const InvestigatorNetworkPolicyRead = "resource.networkpolicy.read"

// InvestigatorPermissionsWith is InvestigatorPermissions, and InvestigatorNetworkPolicyRead after them with
// features.alertInvestigation.networkPolicy on, so an investigation is offered the two NetworkPolicy tools.
func InvestigatorPermissionsWith(networkPolicy bool) []string {
	if !networkPolicy {
		return InvestigatorPermissions
	}
	return append(slices.Clone(InvestigatorPermissions), InvestigatorNetworkPolicyRead)
}

// renamedToolPermissions are the keys of the metrics and log tools before they were renamed.
var renamedToolPermissions = []string{
	"ai.tool.prometheus_query", "ai.tool.prometheus_metrics", "ai.tool.prometheus_labels", "ai.tool.prometheus_rules",
	"ai.tool.prometheus_targets", "ai.tool.loki_query", "ai.tool.loki_labels", "ai.tool.loki_patterns",
}

// RemoveRenamedToolPermissions takes the old keys out of every role and says which each role held. It runs at every
// boot, so a key that a Pod of the version before stores during a roll-out goes at the next one. A role that held
// nothing else is left with no permission.
func (r *Repository) RemoveRenamedToolPermissions(ctx context.Context) (map[string][]string, error) {
	rows, err := r.pool.Query(ctx,
		`WITH removed AS (
		    DELETE FROM role_permissions p USING roles r
		     WHERE r.id = p.role_id AND p.permission = ANY($1)
		 RETURNING r.name, p.permission)
		 SELECT name, array_agg(permission ORDER BY permission) FROM removed GROUP BY name`, renamedToolPermissions)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := map[string][]string{}
	for rows.Next() {
		var name string
		var keys []string
		if err := rows.Scan(&name, &keys); err != nil {
			return nil, err
		}
		out[name] = keys
	}
	return out, rows.Err()
}

// SeedSystemRoles ensures the four system roles exist and migrates auth_users.role → role_id.
func (r *Repository) SeedSystemRoles(ctx context.Context) error {
	type seedRole struct {
		Name        string
		Description string
		Permissions []string
	}
	seeds := []seedRole{
		{"Pending", "승인 대기", nil},
		// Member is the approved-but-no-global-access account level: cluster access
		// comes entirely from per-cluster grants. (Read/Write/Admin below are the
		// roles assignable per-cluster; only Admin is meaningful as a GLOBAL role.)
		{"Member", "일반 사용자 (클러스터별 권한으로 접근)", nil},
		{"Read", "읽기 전용", append(append([]string{
			"menu.workloads", "menu.network", "menu.storage", "menu.security",
			"menu.cluster", "menu.gateway", "menu.gpu", "menu.helm",
			"menu.configuration", "menu.dashboard",
			"resource.*.read",
			"resource.helm.read",
			"resource.pod.logfile",
			// The AI chat's read-only tools and the MCP server, as the user: a read
			// tool shows what the user may already see, under the cluster's viewer
			// RBAC; every write tool stays with Write.
			"ai.mcp.use",
		}, ReadAIToolPermissions...), ModuleReadAIToolPermissions...)},
		{"Write", "읽기/쓰기", []string{
			"menu.*",
			"resource.*.read", "resource.*.create", "resource.*.edit", "resource.*.delete",
			"resource.cronjob.suspend", "resource.cronjob.trigger",
			"resource.secret.reveal",
			// Silences on the cluster's alerts in the alert store (features.alertStore.silences).
			"resource.alert.silence",
			// Alert rules (alerting.mode); where alerts are sent stays with Admin.
			"resource.alertrule.write",
			"resource.pod.logfile",
			// Helm: write role gets read + rollback + upgrade (values) + test.
			// Uninstall stays out by default — per docs/helm-plan.md §6-2
			// it requires Admin to reduce blast radius from accidental
			// production deletion.
			"resource.helm.read", "resource.helm.rollback",
			"resource.helm.upgrade", "resource.helm.test",
			// The dashboards module's writes (Read reads them through resource.*.read).
			"resource.dashboard.write",
			"ai.tool.*",
			// External AI agents (the MCP server) may act in this cluster as the user.
			"ai.mcp.use",
		}},
		{"Admin", "전체 관리자", []string{"*"}},
	}

	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("seed roles begin tx: %w", err)
	}
	defer tx.Rollback(ctx)

	for _, s := range seeds {
		// No custom role makes a built-in's group: migration 25 renamed those and the
		// database refuses new ones (roles_name_group_key). A new built-in name needs a
		// migration that does the same for it before this seed writes it.
		var roleID int
		err := tx.QueryRow(ctx,
			`INSERT INTO roles (name, description, is_system)
			 VALUES ($1, $2, true)
			 ON CONFLICT (name) DO UPDATE SET description = EXCLUDED.description
			 RETURNING id`, s.Name, s.Description,
		).Scan(&roleID)
		if err != nil {
			return fmt.Errorf("seed role %s: %w", s.Name, err)
		}
		// Reset permissions for system roles
		if _, err := tx.Exec(ctx, `DELETE FROM role_permissions WHERE role_id = $1`, roleID); err != nil {
			return fmt.Errorf("clear perms %s: %w", s.Name, err)
		}
		for _, p := range s.Permissions {
			if _, err := tx.Exec(ctx,
				`INSERT INTO role_permissions (role_id, permission) VALUES ($1, $2)`,
				roleID, p,
			); err != nil {
				return fmt.Errorf("insert perm %s/%s: %w", s.Name, p, err)
			}
		}
	}

	// The legacy auth_users.role → role_id conversion lives in migration 00002.

	// Collapse the global org model to account levels: a global Read/Write role is
	// meaningless (only admin.*/"*" reaches the JWT matrix), so move any user still
	// on global Read/Write to Member (approved; access comes from per-cluster
	// grants, which are untouched). Idempotent — a no-op once migrated.
	if _, err := tx.Exec(ctx,
		`UPDATE auth_users SET role_id = (SELECT id FROM roles WHERE name = 'Member')
		  WHERE role_id IN (SELECT id FROM roles WHERE name IN ('Read', 'Write'))`,
	); err != nil {
		return fmt.Errorf("collapse global read/write to member: %w", err)
	}

	return tx.Commit(ctx)
}
