// The namespace of a write. kubectl given no -n writes the kubeconfig's namespace, which here is always "default", so a
// call that left the namespace out would change default's object of that name. No namespace is picked for the caller: a
// kind that lives in one is refused until the call names it.
package main

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

type kindScope int

// The order is how a comma-separated list combines: the highest wins.
const (
	scopeCluster kindScope = iota
	scopeUnknown           // a custom kind: its scope would take a read of the cluster to know
	scopeNamespaced
)

// noNamespace can be no namespace's name (no DNS label holds "_"). Given as -n for a kind of unknown scope, kubectl
// ignores it when the kind is cluster-wide and otherwise finds, changes and creates nothing.
const noNamespace = "_no_namespace_given_"

type builtinKind struct {
	group string
	scope kindScope
}

// builtinKinds maps every word kubectl takes for a built-in kind: plural, singular, short name.
// A cluster-wide kind that some clusters do not serve built in (IPAddress, ServiceCIDR, DeviceClass, the admission
// policies, ...) is not listed: there a custom kind of the same word, in a namespace, would take its place.
// ai-service keeps the same table (write_namespace.py); both are held to the cases of write_namespace_cases.json.
var builtinKinds = func() map[string]builtinKind {
	out := map[string]builtinKind{}
	add := func(scope kindScope, group string, words ...string) {
		for _, w := range words {
			out[w] = builtinKind{group, scope}
		}
	}
	const ns, cl = scopeNamespaced, scopeCluster
	add(ns, "", "pods", "pod", "po", "services", "service", "svc", "configmaps", "configmap", "cm", "secrets", "secret",
		"serviceaccounts", "serviceaccount", "sa", "endpoints", "ep", "events", "event", "ev", "podtemplates", "podtemplate",
		"persistentvolumeclaims", "persistentvolumeclaim", "pvc", "replicationcontrollers", "replicationcontroller", "rc",
		"limitranges", "limitrange", "limits", "resourcequotas", "resourcequota", "quota", "all")
	add(ns, "apps", "deployments", "deployment", "deploy", "statefulsets", "statefulset", "sts", "daemonsets", "daemonset", "ds",
		"replicasets", "replicaset", "rs", "controllerrevisions", "controllerrevision")
	add(ns, "batch", "jobs", "job", "cronjobs", "cronjob", "cj")
	add(ns, "autoscaling", "horizontalpodautoscalers", "horizontalpodautoscaler", "hpa")
	add(ns, "networking.k8s.io", "ingresses", "ingress", "ing", "networkpolicies", "networkpolicy", "netpol")
	add(ns, "policy", "poddisruptionbudgets", "poddisruptionbudget", "pdb")
	add(ns, "rbac.authorization.k8s.io", "roles", "role", "rolebindings", "rolebinding")
	add(ns, "discovery.k8s.io", "endpointslices", "endpointslice")
	add(ns, "coordination.k8s.io", "leases", "lease")
	add(ns, "storage.k8s.io", "csistoragecapacities", "csistoragecapacity")
	add(ns, "resource.k8s.io", "resourceclaims", "resourceclaim", "resourceclaimtemplates", "resourceclaimtemplate")

	add(cl, "", "nodes", "node", "no", "namespaces", "namespace", "ns", "persistentvolumes", "persistentvolume", "pv",
		"componentstatuses", "componentstatus", "cs")
	add(cl, "rbac.authorization.k8s.io", "clusterroles", "clusterrole", "clusterrolebindings", "clusterrolebinding")
	add(cl, "storage.k8s.io", "storageclasses", "storageclass", "sc", "csidrivers", "csidriver", "csinodes", "csinode",
		"volumeattachments", "volumeattachment")
	add(cl, "apiextensions.k8s.io", "customresourcedefinitions", "customresourcedefinition", "crds", "crd", "api-extensions")
	add(cl, "apiregistration.k8s.io", "apiservices", "apiservice")
	add(cl, "scheduling.k8s.io", "priorityclasses", "priorityclass", "pc")
	add(cl, "node.k8s.io", "runtimeclasses", "runtimeclass")
	add(cl, "networking.k8s.io", "ingressclasses", "ingressclass")
	add(cl, "admissionregistration.k8s.io", "mutatingwebhookconfigurations", "mutatingwebhookconfiguration",
		"validatingwebhookconfigurations", "validatingwebhookconfiguration")
	add(cl, "certificates.k8s.io", "certificatesigningrequests", "certificatesigningrequest", "csr")
	add(cl, "flowcontrol.apiserver.k8s.io", "flowschemas", "flowschema", "prioritylevelconfigurations", "prioritylevelconfiguration")
	return out
}()

// typeScope is the scope of a resource_type argument: kind, kind.group, kind.version.group, or several with commas.
func typeScope(resourceType string) kindScope {
	scope := scopeCluster
	for _, one := range strings.Split(strings.ToLower(resourceType), ",") {
		word, group, _ := strings.Cut(strings.TrimSpace(one), ".")
		kind, ok := builtinKinds[word]
		// a built-in word under another group is a custom kind (services.serving.knative.dev)
		if !ok || (group != "" && group != kind.group && !strings.HasSuffix(group, "."+kind.group)) {
			scope = max(scope, scopeUnknown)
			continue
		}
		scope = max(scope, kind.scope)
	}
	return scope
}

// clusterWideType is the first type of a resource_type argument that lives in no namespace, or "". A namespace
// beside one is refused.
func clusterWideType(resourceType string) string {
	for _, one := range strings.Split(resourceType, ",") {
		if typeScope(one) == scopeCluster {
			return strings.TrimSpace(one)
		}
	}
	return ""
}

// everyOfNamespace refuses "every object of a type in a namespace" for a custom type the cluster serves cluster-wide, or
// whose scope cannot be read.
func everyOfNamespace(ctx context.Context, headers http.Header, resourceType, namespace string) error {
	for _, one := range strings.Split(resourceType, ",") {
		if typeScope(one) != scopeUnknown {
			continue
		}
		resources, err := apiResources(ctx, headers)
		if err != nil {
			return fmt.Errorf("nothing was deleted: whether %s lives in a namespace could not be read: %w", one, err)
		}
		word, _, _ := strings.Cut(strings.ToLower(strings.TrimSpace(one)), ".")
		for _, r := range resources {
			if resourceNamed(r, word) && r["namespaced"] == false {
				return wrapBadRequest(fmt.Sprintf("%s is cluster-wide, so namespace %s would not limit the call to it; nothing was run", one, namespace))
			}
		}
	}
	return nil
}

// objectScope is the scope of one object of a manifest, whose group is exact ("" is the core group).
func objectScope(o gitops.Object) kindScope {
	if kind, ok := builtinKinds[strings.ToLower(o.Kind)]; ok && kind.group == o.Group {
		return kind.scope
	}
	return scopeUnknown
}

func namespaceNeeded(what string) error {
	return wrapBadRequest("no namespace was given, so nothing was changed: " + what + " lives in a namespace (or may), and none is picked for you. " +
		"Ask the user which namespace it is in, without choosing one yourself (k8s_find_resource lists where objects of a name are), " +
		"then call again with it. If the user said default, give default")
}

// noNamespaceFailure is a failed run under noNamespace: kubectl's own words, and what a custom kind of a namespace
// needs. It may have changed the cluster-wide objects of the call before it failed, so nothing here says it did not.
func noNamespaceFailure(err error, what string) error {
	if !strings.HasPrefix(err.Error(), "kubectl failed: ") {
		return err // refused before kubectl ran
	}
	return fmt.Errorf("%w. What is reported as changed above was changed, and more of this call may have been. "+
		"If %s is not cluster-wide, ask the user which namespace it is in, without choosing one yourself, then call again with it", err, what)
}

// inNamespace runs a write by name or of every object of a type. write gets the namespace to give kubectl.
func inNamespace(resourceType, resourceName, namespace string, write func(namespace string) (string, error)) (string, error) {
	scope := typeScope(resourceType)
	what := strings.TrimSpace(resourceType + " " + resourceName)
	if resourceName == "" {
		what = "every " + resourceType
	}
	switch {
	case namespace == "" && scope == scopeNamespaced:
		return "", namespaceNeeded(what)
	case namespace == "" && scope == scopeUnknown:
		out, err := write(noNamespace)
		if err != nil {
			return "", noNamespaceFailure(err, what)
		}
		if out = strings.TrimSpace(out); out == "" || (strings.HasPrefix(out, "No resources found") && !strings.Contains(out, "\n")) {
			return "", namespaceNeeded(what)
		}
		return out, nil
	}
	out, err := write(namespace)
	if err != nil {
		return out, err
	}
	switch scope {
	case scopeNamespaced:
		out = withNamespaceLine(out, "namespace: "+namespace)
	case scopeUnknown:
		out = withNamespaceLine(out, "namespace given: "+namespace+" (a cluster-wide kind has none)")
	}
	return out, nil
}

func withNamespaceLine(out, line string) string {
	return strings.TrimRight(out, "\n") + "\n(" + line + ")"
}

// notClusterWide is the custom objects whose kind the cluster's discovery (kubectl api-resources, kept
// apiResourcesTTL) does not call cluster-wide. A discovery that cannot be read calls none so.
func notClusterWide(ctx context.Context, headers http.Header, objects []gitops.Object) []string {
	resources, _ := apiResources(ctx, headers)
	var out []string
	for _, o := range objects {
		if !slices.ContainsFunc(resources, func(r map[string]interface{}) bool {
			apiVersion, _ := r["apiVersion"].(string)
			group, _, grouped := strings.Cut(apiVersion, "/")
			if !grouped {
				group = ""
			}
			namespaced, known := r["namespaced"].(bool)
			return known && !namespaced && r["kind"] == o.Kind && group == o.Group
		}) {
			out = append(out, objectName(o))
		}
	}
	return out
}

func objectName(o gitops.Object) string { return strings.TrimSpace(o.Kind + " " + o.Name) }

// inManifestNamespaces runs apply or create. A document without metadata.namespace would go to "default": refused for a
// kind that lives in a namespace. Custom kinds without one run with -n noNamespace, which kubectl allows only while no
// document names a namespace of its own; beside one that does, they run plainly once the cluster says they are all
// cluster-wide.
func inManifestNamespaces(ctx context.Context, headers http.Header, manifest string, write func(flags ...string) (string, error)) (string, error) {
	var missing []string
	var unknown []gitops.Object
	named := false
	for _, o := range manifestObjects(manifest) {
		switch {
		case o.Namespace != "":
			named = named || objectScope(o) != scopeCluster
		case objectScope(o) == scopeNamespaced:
			missing = append(missing, objectName(o))
		case objectScope(o) == scopeUnknown:
			unknown = append(unknown, o)
		}
	}
	// beside a named namespace -n would refuse that document, so a custom object cannot be held apart there
	hint := ""
	if len(missing) == 0 && named && len(unknown) > 0 {
		if missing = notClusterWide(ctx, headers, unknown); len(missing) > 0 {
			hint = ". A cluster-wide custom object, or one of a kind this manifest defines, can be applied in a call of its own"
		}
		unknown = nil
	}
	if len(missing) > 0 {
		return "", fmt.Errorf("%w%s", namespaceNeeded("metadata.namespace of "+strings.Join(missing, ", ")), hint)
	}
	if len(unknown) > 0 {
		out, err := write("-n", noNamespace)
		if err != nil {
			names := make([]string, len(unknown))
			for i, o := range unknown {
				names[i] = objectName(o)
			}
			return "", noNamespaceFailure(err, strings.Join(names, ", "))
		}
		return out, nil
	}
	return write()
}
