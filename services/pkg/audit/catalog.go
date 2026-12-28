package audit

// ActionDeclaration is the audit actions one part of Kubeast writes (docs/core-and-modules.md): the core's, and each
// module's, the auditActions of its contract. The catalog is docs/audit-log-plan.md §5-2, written there before the
// code; a test holds the declarations to it.
type ActionDeclaration struct {
	Part    string
	Actions []string
}

// actionDeclarations are the functions that declare the catalog's actions, in the catalog's order. A module adds its
// own.
var actionDeclarations = []func() ActionDeclaration{coreActions, consoleActions, dashboardsActions}

// Catalog is every declared action once, in the order of the declarations: the actions of every part.
func Catalog() []string {
	seen := map[string]bool{}
	var catalog []string
	for _, declared := range actionDeclarations {
		for _, action := range declared().Actions {
			if !seen[action] {
				seen[action] = true
				catalog = append(catalog, action)
			}
		}
	}
	return catalog
}

// coreActions: auth-service's.
func coreActions() ActionDeclaration {
	return ActionDeclaration{Part: "core", Actions: []string{
		"user.login.success",
		"user.login.failed",
		"user.login.locked",
		"user.logout",
		"user.session.end",
		"user.token.refresh",
		"user.password.change",
		"user.password.reset",
		"user.password.confirm_closed",
		"admin.access.denied",
		"user.account.provision",
		"user.account.link",
		"user.register",
		"user.role.update",
		"user.role.sync",
		"user.team.sync",
		"user.create",
		"user.update",
		"user.delete",
		"user.cluster_role.set",
		"user.cluster_role.unset",
		"access.request.create",
		"access.request.cancel",
		"access.request.approve",
		"access.request.reject",
		"access.request.expire",
		"access.grant.expire",
		"user.apikey.create",
		"user.apikey.delete",
		"user.apikey.exchange",
		"admin.apikey.delete",
		"user.oauth.register",
		"user.oauth.consent",
		"user.oauth.deny",
		"user.oauth.token",
		"user.oauth.refresh",
		"user.oauth.revoke",
		"admin.oauth.client.delete",
		"admin.oidc.groups.read",
		"admin.roles.create",
		"admin.roles.update",
		"admin.roles.delete",
		"admin.organizations.create",
		"admin.organizations.delete",
		"admin.cluster.register",
		"admin.cluster.update",
		"admin.cluster.delete",
		"admin.cluster.test",
		"admin.cluster.store.add",
		"admin.cluster.store.update",
		"admin.cluster.store.delete",
		"admin.cluster.code.create",
		"admin.cluster.code.use",
		"alert.target.update",
		"user.cluster.switch",
		"admin.audit.read",
		"admin.audit.export",
		"user.account.dormant_lock",
		"user.account.recover",
		"admin.dormant.sweep",
		"admin.users.unlock",
		"admin.review.read",
		"admin.review.export",
		"admin.review.signoff",
		"admin.retention.purge",
		"audit.chain.anchor",
		"admin.audit.verify",
		"admin.audit.anchor",
	}}
}

// consoleActions: k8s-service's, tool-server's, ai-service's, session-service's and the ModelConfig controller's. The
// chat retention purge of session-service writes admin.retention.purge, as auth-service's purge does.
func consoleActions() ActionDeclaration {
	return ActionDeclaration{Part: "console", Actions: []string{
		"k8s.<kind>.delete",
		"k8s.namespace.create",
		"k8s.namespace.apply",
		"k8s.yaml.create",
		"k8s.yaml.apply",
		"k8s.<kind>.rollback",
		"k8s.<kind>.restart",
		"k8s.<kind>.scale",
		"k8s.<kind>.set_image",
		"k8s.node.cordon",
		"k8s.node.uncordon",
		"k8s.node.drain",
		"k8s.node.edit",
		"k8s.node.delete",
		"k8s.pod.exec",
		"k8s.node.shell",
		"k8s.pod.logs.read",
		"k8s.pod.logfile.read",
		"k8s.pod.evict",
		"k8s.pod.attach",
		"k8s.pod.debug",
		"k8s.session.end",
		"k8s.livelist.share_join",
		"k8s.livelist.share_cut",
		"k8s.livelist.share_handover",
		"k8s.livelist.share_switch",
		"k8s.access.denied",
		"k8s.gitops.refuse",
		"k8s.pod.logs.search",
		"k8s.pod.logs.logql",
		"k8s.traces.query",
		"k8s.profiles.query",
		"k8s.networkflows.query",
		"admin.session.read",
		"k8s.secret.reveal",
		"k8s.hygiene.scan",
		"admin.hygiene.export",
		"admin.hygiene.signoff",
		"admin.hygiene.read",
		"k8s.cronjob.trigger",
		"k8s.cronjob.suspend",
		"k8s.cronjob.resume",
		"k8s.pod.resize",
		"k8s.cluster.kubeconfig.read",
		"helm.release.reveal",
		"helm.release.upgrade",
		"helm.release.rollback",
		"helm.release.uninstall",
		"helm.release.test",
		"ai.chat.send",
		"ai.chat.complete",
		"ai.dashboard.material",
		"ai.chat.budget_exceeded",
		"ai.chat.summarize",
		"ai.chat.feedback",
		"ai.session.rename",
		"ai.session.delete",
		"ai.tool.call",
		"ai.tool.execute",
		"ai.tool.approval_requested",
		"ai.tool.approve",
		"ai.tool.reject",
		"ai.tool.interrupt",
		"ai.screen_action",
		"ai.mcp.call",
		"ai.investigation.run",
		"ai.investigation.request",
		"alert.webhook.refuse",
		"ai.investigation.view",
		"alert.silence.create",
		"alert.silence.expire",
		"alert.inbox.update",
		"alert.incident.update",
		"alert.rule.suspend",
		"alert.rule.apply",
		"alert.receiver.apply",
		"alert.rule.create",
		"alert.rule.update",
		"alert.rule.delete",
		"alert.contactpoint.create",
		"alert.contactpoint.update",
		"alert.contactpoint.delete",
		"alert.contactpoint.test",
		"alert.policy.update",
		"alert.notify",
		"ai.model_config.create",
		"ai.model_config.update",
		"ai.model_config.delete",
		"ai.model_config.test",
		"ai.model_config.models",
		"ai.model_config.use",
		"ai.model_config.fallbacks",
		"ai.model.fallback",
		"ai.model_config.sync",
		"admin.retention.purge",
	}}
}

// dashboardsActions: dashboards-service's (the dashboards module).
func dashboardsActions() ActionDeclaration {
	return ActionDeclaration{Part: "dashboards", Actions: []string{
		"dashboard.dashboard.create",
		"dashboard.dashboard.update",
		"dashboard.dashboard.delete",
		"dashboard.dashboard.undelete",
		"dashboard.dashboard.purge",
		"dashboard.dashboard.restore",
		"dashboard.dashboard.import",
		"dashboard.dashboard.expire",
		"dashboard.dashboard.provision",
		"dashboard.dashboard.provision_missing",
		"dashboard.library_panel.create",
		"dashboard.library_panel.update",
		"dashboard.library_panel.delete",
		"dashboard.library_panel.connect",
		"dashboard.library_panel.disconnect",
		"dashboard.library_variable.connect",
		"dashboard.library_variable.disconnect",
		"dashboard.library_variable.create",
		"dashboard.library_variable.update",
		"dashboard.library_variable.delete",
		"dashboard.annotation.create",
		"dashboard.annotation.delete",
		"dashboard.saved_view.create",
		"dashboard.saved_view.update",
		"dashboard.saved_view.delete",
		"dashboard.playlist.create",
		"dashboard.playlist.update",
		"dashboard.playlist.delete",
		"dashboard.ai_feedback.create",
	}}
}
