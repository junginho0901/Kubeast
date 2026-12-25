package handler

import (
	"time"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/protectedns"
)

// NewAlertEngineHandler is a handler with the alert engine's API over stand-ins, for the permission tests outside this
// package, which drive the registered routes.
func NewAlertEngineHandler(store ruleStore, clusters ruleClusters, rows audit.Writer) *Handler {
	return &Handler{engineStore: store, engineClusters: clusters, auditStore: rows}
}

// SetAlertNotify gives the handler the notification settings' stand-in and the Secrets' names.
func SetAlertNotify(h *Handler, store notifyStore, secrets []string) {
	h.engineNotify, h.alertContactSecrets = store, secrets
}

// AlertCheckLimit is one cluster's time in a save of so many clusters.
func AlertCheckLimit(clusters int) time.Duration { return alertCheckLimit(clusters) }

// SetAlertCheckLimits shortens the checks' times for a test; the returned function puts them back.
func SetAlertCheckLimits(most, budget time.Duration) func() {
	wasMost, wasBudget := alertCheckMost, alertCheckBudget
	alertCheckMost, alertCheckBudget = most, budget
	return func() { alertCheckMost, alertCheckBudget = wasMost, wasBudget }
}

// NamespaceRuleName is the rule a route falls under, for the route table test outside this package.
func NamespaceRuleName(method, pattern string) string { return namespaceRuleFor(method, pattern).name }

// NamespaceRouteKeys lists the routes the table names, for the same test.
func NamespaceRouteKeys() []string {
	out := make([]string, 0, len(namespaceRoutes))
	for key := range namespaceRoutes {
		out = append(out, key)
	}
	return out
}

// RouteAct is what a route does in the namespace it names, for the route walk outside this package.
func RouteAct(method, pattern string) protectedns.Act { return routeAct(method, pattern) }
