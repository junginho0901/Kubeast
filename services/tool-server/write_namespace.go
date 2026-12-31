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
	whole string // what a write gives kubectl: a dot keeps it from being read as a category
}

// builtinKinds maps every word kubectl takes for a built-in kind: plural, singular, short name.
// A cluster-wide kind that some clusters do not serve built in (IPAddress, ServiceCIDR, DeviceClass, the admission
// policies, ...) is not listed: there a custom kind of the same word, in a namespace, would take its place.
// ai-service keeps the same table (write_namespace.py); both are held to the cases of write_namespace_cases.json.
var builtinKinds = func() map[string]builtinKind {
	out := map[string]builtinKind{}
	// one entry is the words of one kind, its plural first
	add := func(scope kindScope, group string, kinds ...string) {
		for _, one := range kinds {
			words := strings.Fields(one)
			whole := words[0] + "." + group
			if group == "" {
				whole = words[0] + ".v1."
			}
			for _, w := range words {
				out[w] = builtinKind{group, scope, whole}
			}
		}
	}
	const ns, cl = scopeNamespaced, scopeCluster
	add(ns, "", "pods pod po",
		"services service svc",
		"configmaps configmap cm",
		"secrets secret",
		"serviceaccounts serviceaccount sa",
		"endpoints ep",
		"events event ev",
		"podtemplates podtemplate",
		"persistentvolumeclaims persistentvolumeclaim pvc",
		"replicationcontrollers replicationcontroller rc",
		"limitranges limitrange limits",
		"resourcequotas resourcequota quota",
		"all")
	add(ns, "apps", "deployments deployment deploy",
		"statefulsets statefulset sts",
		"daemonsets daemonset ds",
		"replicasets replicaset rs",
		"controllerrevisions controllerrevision")
	add(ns, "batch", "jobs job",
		"cronjobs cronjob cj")
	add(ns, "autoscaling", "horizontalpodautoscalers horizontalpodautoscaler hpa")
	add(ns, "networking.k8s.io", "ingresses ingress ing",
		"networkpolicies networkpolicy netpol")
	add(ns, "policy", "poddisruptionbudgets poddisruptionbudget pdb")
	add(ns, "rbac.authorization.k8s.io", "roles role",
		"rolebindings rolebinding")
	add(ns, "discovery.k8s.io", "endpointslices endpointslice")
	add(ns, "coordination.k8s.io", "leases lease")
	add(ns, "storage.k8s.io", "csistoragecapacities csistoragecapacity")
	add(ns, "resource.k8s.io", "resourceclaims resourceclaim",
		"resourceclaimtemplates resourceclaimtemplate")

	add(cl, "", "nodes node no",
		"namespaces namespace ns",
		"persistentvolumes persistentvolume pv",
		"componentstatuses componentstatus cs")
	add(cl, "rbac.authorization.k8s.io", "clusterroles clusterrole",
		"clusterrolebindings clusterrolebinding")
	add(cl, "storage.k8s.io", "storageclasses storageclass sc",
		"csidrivers csidriver",
		"csinodes csinode",
		"volumeattachments volumeattachment")
	add(cl, "apiextensions.k8s.io", "customresourcedefinitions customresourcedefinition crds crd")
	add(cl, "apiregistration.k8s.io", "apiservices apiservice")
	add(cl, "scheduling.k8s.io", "priorityclasses priorityclass pc")
	add(cl, "node.k8s.io", "runtimeclasses runtimeclass")
	add(cl, "networking.k8s.io", "ingressclasses ingressclass")
	add(cl, "admissionregistration.k8s.io", "mutatingwebhookconfigurations mutatingwebhookconfiguration",
		"validatingwebhookconfigurations validatingwebhookconfiguration")
	add(cl, "certificates.k8s.io", "certificatesigningrequests certificatesigningrequest csr")
	add(cl, "flowcontrol.apiserver.k8s.io", "flowschemas flowschema",
		"prioritylevelconfigurations prioritylevelconfiguration")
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

// listedAs says whether a row of the list is the type a resource_type names: its plural, kind or short name, alone or
// with its group or its version and group.
func listedAs(resourceType string) func(map[string]interface{}) bool {
	word, of, _ := strings.Cut(strings.ToLower(strings.TrimSpace(resourceType)), ".")
	return func(r map[string]interface{}) bool {
		group, version := groupOf(r), versionOf(r)
		name, _ := r["name"].(string)
		kind, _ := r["kind"].(string)
		short, _ := r["shortNames"].([]string)
		return (of == "" || of == group || of == version+"."+group) &&
			(word == name || word == strings.ToLower(kind) || slices.Contains(short, word))
	}
}

// groupOf is the group of a row of the list, "" for the core group.
func groupOf(r map[string]interface{}) string {
	apiVersion, _ := r["apiVersion"].(string)
	group, _, grouped := strings.Cut(apiVersion, "/")
	if !grouped {
		return ""
	}
	return group
}

func versionOf(r map[string]interface{}) string {
	apiVersion, _ := r["apiVersion"].(string)
	return apiVersion[strings.LastIndex(apiVersion, "/")+1:]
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

// noNamespaceFailure is a failed run under noNamespace: kubectl's own words, what may already be changed when the call
// held more than one object, and the question a custom kind of a namespace needs where those words leave it open (it
// finds nothing there, is refused there or is told there is no such namespace; "already exists" or no answer is neither).
func noNamespaceFailure(err error, what string, one bool) error {
	said, ran := strings.CutPrefix(err.Error(), "kubectl failed: ")
	if !ran {
		return err // refused before kubectl ran
	}
	var more []string
	if !one {
		more = append(more, "What is reported as changed above was changed, and more of this call may have been")
	}
	if slices.ContainsFunc([]string{"not found", "NotFound", "orbidden", noNamespace}, func(s string) bool { return strings.Contains(said, s) }) {
		more = append(more, "If "+what+" is not cluster-wide, ask the user which namespace it is in, without choosing one yourself, then call again with it")
	}
	if len(more) == 0 {
		return err
	}
	return fmt.Errorf("%w. %s", err, strings.Join(more, ". "))
}

// inNamespace runs a write by name or of every object of a type. write gets the namespace to give kubectl, and reads the
// type from word, which names every type whole by then (writeTypes).
func inNamespace(ctx context.Context, headers http.Header, word *string, resourceName, namespace string, write func(namespace string) (string, error)) (string, error) {
	resourceType := *word
	scope := typeScope(resourceType)
	what := strings.TrimSpace(resourceType + " " + resourceName)
	if resourceName == "" {
		what = "every " + resourceType
	}
	switch {
	case namespace == "" && scope == scopeNamespaced:
		return "", namespaceNeeded(what)
	case namespace == "" && scope == scopeUnknown && strings.Contains(resourceType, ","):
		return "", wrapBadRequest("no namespace was given, so nothing was changed: one run over " + resourceType +
			" could change some of these types and leave the others without saying so. Call one type at a time, or give the namespace the user named")
	}
	every := resourceName == ""
	whole, listed, err := writeTypes(ctx, headers, resourceType, every)
	if err != nil {
		return "", err
	}
	*word = whole
	if every && namespace != "" {
		for _, k := range listed {
			if !k.namespaced {
				return "", wrapBadRequest(fmt.Sprintf("%s is cluster-wide, so namespace %s would not limit the call to it; nothing was run", k.name, namespace))
			}
		}
	}
	if namespace == "" && scope == scopeUnknown {
		out, err := write(noNamespace)
		if err != nil {
			return "", noNamespaceFailure(err, what, resourceName != "" && !strings.Contains(resourceType, ","))
		}
		if out = strings.TrimSpace(out); out == "" || (strings.HasPrefix(out, "No resources found") && !strings.Contains(out, "\n")) {
			return "", namespaceNeeded(what)
		}
		return withTypeLine(out, listed, "", false), nil
	}
	out, err := write(namespace)
	if err != nil {
		return out, err
	}
	if len(listed) > 0 {
		// the other types of a list are built-in ones of the namespace
		return withTypeLine(out, listed, namespace, strings.Count(whole, ",") >= len(listed)), nil
	}
	if scope == scopeNamespaced {
		out = withNamespaceLine(out, "namespace: "+namespace)
	}
	return out, nil
}

// withTypeLine says which types of the cluster's list a write ran on, and how far each reaches: a card shows the word
// the call gave.
func withTypeLine(out string, listed []writtenKind, namespace string, builtins bool) string {
	var said []string
	if builtins && namespace != "" {
		said = append(said, "namespace: "+namespace)
	}
	for _, k := range listed {
		switch {
		case !k.namespaced && namespace != "":
			said = append(said, "type: "+k.name+", cluster-wide: the namespace given did not limit it")
		case !k.namespaced:
			said = append(said, "type: "+k.name+", cluster-wide")
		default:
			said = append(said, "type: "+k.name+", namespace: "+namespace)
		}
	}
	if len(said) == 0 {
		return out
	}
	return withNamespaceLine(out, strings.Join(said, "; "))
}

func withNamespaceLine(out, line string) string {
	return strings.TrimRight(out, "\n") + "\n(" + line + ")"
}

// notClusterWide is the custom objects the cluster's discovery (kubectl api-resources, read anew: a kind may have been
// made again with another scope) calls namespaced, and those whose kind it does not list. A discovery that cannot be
// read says neither.
func notClusterWide(ctx context.Context, headers http.Header, objects []gitops.Object) (namespaced, unlisted []string, err error) {
	resources, err := readAPIResources(ctx, headers)
	if err != nil {
		return nil, nil, err
	}
	for _, o := range objects {
		i := slices.IndexFunc(resources, func(r map[string]interface{}) bool {
			apiVersion, _ := r["apiVersion"].(string)
			group, _, grouped := strings.Cut(apiVersion, "/")
			if !grouped {
				group = ""
			}
			return r["kind"] == o.Kind && group == o.Group
		})
		if i < 0 {
			unlisted = append(unlisted, objectName(o))
		} else if in, known := resources[i]["namespaced"].(bool); !known || in {
			namespaced = append(namespaced, objectName(o))
		}
	}
	return namespaced, unlisted, nil
}

// ownCall is the way out of a refused manifest that names a namespace beside a custom object without one.
const ownCall = ". A cluster-wide custom object, or one of a kind this manifest defines, can be applied in a call of its own"

// lastSaid is why a kubectl call failed: what follows its last "error: ", as a table may come before it.
func lastSaid(err error) string {
	said := strings.TrimPrefix(err.Error(), "kubectl failed: ")
	if at := strings.LastIndex(said, "error: "); at >= 0 {
		said = said[at+len("error: "):]
	}
	return strings.TrimSpace(said)
}

// besideNamespace says why custom objects without a namespace do not run beside a document that names one, or nil.
func besideNamespace(ctx context.Context, headers http.Header, objects []gitops.Object) error {
	namespaced, unlisted, err := notClusterWide(ctx, headers, objects)
	switch {
	case err != nil:
		names := make([]string, len(objects))
		for i, o := range objects {
			names[i] = objectName(o)
		}
		return wrapBadRequest("no namespace was given, so nothing was changed: the cluster's list of kinds could not be read (" +
			lastSaid(err) + "), so it is not known whether " + strings.Join(names, ", ") + " is cluster-wide" + ownCall)
	case len(namespaced) > 0:
		also := ""
		if len(unlisted) > 0 {
			also = ". The cluster does not list the kind of " + strings.Join(unlisted, ", ")
		}
		return fmt.Errorf("%w%s%s", namespaceNeeded("metadata.namespace of "+strings.Join(namespaced, ", ")), also, ownCall)
	case len(unlisted) > 0:
		return wrapBadRequest("no namespace was given, so nothing was changed: the cluster does not list the kind of " +
			strings.Join(unlisted, ", ") + " (one this manifest defines, or one not installed), so its scope is not known" + ownCall)
	}
	return nil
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
	if len(missing) == 0 && named && len(unknown) > 0 {
		if err := besideNamespace(ctx, headers, unknown); err != nil {
			return "", err
		}
		unknown = nil
	}
	if len(missing) > 0 {
		return "", namespaceNeeded("metadata.namespace of " + strings.Join(missing, ", "))
	}
	if len(unknown) > 0 {
		out, err := write("-n", noNamespace)
		if err != nil {
			names := make([]string, len(unknown))
			for i, o := range unknown {
				names[i] = objectName(o)
			}
			return "", noNamespaceFailure(err, strings.Join(names, ", "), len(manifestObjects(manifest)) == 1)
		}
		return out, nil
	}
	return write()
}
