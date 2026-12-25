package connectioncheck

import (
	"fmt"
	"slices"
	"strings"

	rbacv1 "k8s.io/api/rbac/v1"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// ViewerProxyRoleName is the Role and RoleBinding the chart's impersonation-viewer-proxy.yaml makes in each namespace.
const ViewerProxyRoleName = "kubeast:viewer-proxy"

// ProxyName is a Service as services/proxy names it in a rule's resourceNames.
func ProxyName(service string, port int32, https bool) string {
	name := fmt.Sprintf("%s:%d", service, port)
	if https {
		return "https:" + name
	}
	return name
}

// ExistingProxyNames are the services/proxy names an existing Role of that kind already lists.
func ExistingProxyNames(role *rbacv1.Role) []string {
	if role == nil {
		return nil
	}
	var names []string
	for _, r := range role.Rules {
		if slices.Contains(r.Resources, "services/proxy") {
			names = append(names, r.ResourceNames...)
		}
	}
	return names
}

// ViewerProxyFix is the Role and RoleBinding that let the Read group get the Service: the union of the names the Role
// already has and the wanted ones (replacing the Role would drop the other Services the install lists), in the form the
// chart renders (TestViewerProxyFixMeansWhatTheChartRenders). investigator adds the alert investigator to the subjects.
func ViewerProxyFix(namespace string, existing, wants []string, investigator bool) string {
	names := append(slices.Clone(existing), wants...)
	slices.Sort(names)
	names = slices.Compact(names)
	var b strings.Builder
	fmt.Fprintf(&b, "apiVersion: rbac.authorization.k8s.io/v1\nkind: Role\nmetadata:\n  name: %s\n  namespace: %s\nrules:\n", ViewerProxyRoleName, namespace)
	b.WriteString("  - apiGroups: [\"\"]\n    resources: [\"services/proxy\"]\n    verbs: [\"get\"]\n    resourceNames:\n")
	for _, n := range names {
		fmt.Fprintf(&b, "      - %q\n", n)
	}
	fmt.Fprintf(&b, "---\napiVersion: rbac.authorization.k8s.io/v1\nkind: RoleBinding\nmetadata:\n  name: %s\n  namespace: %s\n", ViewerProxyRoleName, namespace)
	fmt.Fprintf(&b, "roleRef:\n  apiGroup: rbac.authorization.k8s.io\n  kind: Role\n  name: %s\nsubjects:\n", ViewerProxyRoleName)
	b.WriteString("  - apiGroup: rbac.authorization.k8s.io\n    kind: Group\n    name: kubeast:viewer\n")
	if investigator {
		b.WriteString("  - apiGroup: rbac.authorization.k8s.io\n    kind: Group\n    name: kubeast:investigator\n")
	}
	return b.String()
}

// ViewerProxyRow is the row of one store Service: ok when the Read group may get it through the proxy.
// fix is the YAML ViewerProxyFix made for the Service's namespace (all the Services the search found there).
func ViewerProxyRow(store, namespace, want, fix string, allowed bool, askErr string) Row {
	id := "viewer_proxy_" + store
	verify := ViewerProxyCanI(namespace, want)
	switch {
	case askErr != "":
		return Row{ID: id, Store: store, State: Unchecked, Detail: "could not ask the cluster: " + askErr, Verify: verify}
	case allowed:
		return Row{ID: id, Store: store, State: Ok, Detail: "the Read group may get " + namespace + "/" + want + " through the API server proxy"}
	}
	return Row{ID: id, Store: store, State: Missing, Verify: verify,
		Detail: "the Read group may not get " + namespace + "/" + want + " through the API server proxy, so Read people see no " + store + " data",
		Fix:    &Fix{Kind: "yaml", Text: fix, Doc: DocRBAC}}
}

// ViewerProxyCanI asks the proxy subresource of the one Service, which `view` does not hold: a name like
// services/<name>:<port> with --subresource=proxy (kubectl reads "services/proxy/<name>" as a Service of that name).
func ViewerProxyCanI(namespace, want string) string {
	return fmt.Sprintf("kubectl --context <cluster> auth can-i get services/%s --subresource=proxy -n %s --as=check --as-group=kubeast:viewer --as-group=system:authenticated", want, namespace)
}

// AlertEngineProxyRow is the row of a metrics Service the alert engine would read through the proxy.
func AlertEngineProxyRow(namespace, want string, allowed bool, askErr string) Row {
	const id = "alert_engine_proxy"
	verify := fmt.Sprintf("kubectl --context <cluster> auth can-i get services/%s --subresource=proxy -n %s --as=%s --as-group=%s", want, namespace, auth.UserAlertEngine, auth.GroupAlertEngine)
	switch {
	case askErr != "":
		return Row{ID: id, State: Unchecked, Detail: "could not ask the cluster: " + askErr, Verify: verify}
	case allowed:
		return Row{ID: id, State: Ok, Detail: "the alert engine may get " + namespace + "/" + want + " through the API server proxy"}
	}
	return Row{ID: id, State: Missing, Verify: verify,
		Detail: "the alert engine may not get " + namespace + "/" + want + " through the API server proxy, so metric rules on it fail: mark the Service alertEngine: true in auth.impersonation.viewerProxyServices",
		Fix:    &Fix{Kind: "command", Text: "scripts/render-target-rbac.sh -f values.yaml | kubectl --context <cluster> apply -f -", Doc: DocRBAC}}
}
