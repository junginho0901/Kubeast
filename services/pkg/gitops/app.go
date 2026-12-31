// app.go tells which application an object belongs to from the marks on that object alone. The application here is
// what was deployed together; services/pkg/wiring asks another question (which programs traffic crosses).

package gitops

import (
	"net/url"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	installationAnnotation     = "argocd.argoproj.io/installation-id"
	helmNameAnnotation         = "meta.helm.sh/release-name"
	helmNamespaceAnnotation    = "meta.helm.sh/release-namespace"
	helmChartLabel             = "helm.sh/chart"
	managedByLabel             = "app.kubernetes.io/managed-by"
	partOfLabel                = "app.kubernetes.io/part-of"
	instanceLabelName          = "app.kubernetes.io/instance"
	nameLabel                  = "app.kubernetes.io/name"
	helmHistorySecretPrefix    = "sh.helm.release.v1."
	helmTemplateDefaultRelease = "release-name" // what `helm template` calls a release it was given no name for
)

// Sources of an App.
const (
	SourceArgoCD   = "argocd"
	SourceHelm     = "helm"
	SourcePartOf   = "part-of"
	SourceInstance = "instance"
	SourceName     = "name"
)

// App is one application. Key tells it from every other; Namespace is the release's or the labelled object's, empty
// for an Argo CD Application and for an object without a namespace. Step is the place of the mark in the order they
// are asked (1 first): where one key has several sources the lowest step is the one shown.
type App struct {
	Key, Name, Namespace, Installation, Source string
	Step                                       int
}

// Owner names an object another one points to.
type Owner struct{ Group, Kind, Namespace, Name string }

var (
	dnsNameRE  = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$`)
	dnsLabelRE = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]*[a-z0-9])?$`)
)

func dnsName(s string, max int) bool { return len(s) <= max && dnsNameRE.MatchString(s) }
func dnsLabel(s string) bool         { return len(s) <= 63 && dnsLabelRE.MatchString(s) }

// appName: an Application's name, "<namespace>_<name>" for one outside the controller's namespace.
func appName(s string) bool {
	if ns, name, ok := strings.Cut(s, "_"); ok {
		return dnsLabel(ns) && dnsName(name, 253)
	}
	return dnsName(s, 253)
}

func installationID(obj Object) string {
	id := obj.Annotations[installationAnnotation]
	if id == "" || !utf8.ValidString(id) || utf8.RuneCountInString(id) > 63 || id != strings.TrimSpace(id) ||
		strings.IndexFunc(id, func(r rune) bool { return !unicode.IsPrint(r) }) >= 0 {
		return ""
	}
	return id
}

func appKey(parts ...string) string {
	for i, p := range parts {
		parts[i] = url.PathEscape(p)
	}
	return strings.Join(parts, "/")
}

func argoApp(obj Object, name string, step int) App {
	id := installationID(obj)
	return App{Key: appKey(SourceArgoCD, name, id), Name: name, Installation: id, Source: SourceArgoCD, Step: step}
}

func namedApp(namespace, name, source string, step int) App {
	return App{Key: appKey(namespace, name), Name: name, Namespace: namespace, Source: source, Step: step}
}

// tracked is the Application the tracking annotation gives target, when it names target and the name is well formed.
func (c Config) tracked(obj, target Object) (string, bool) {
	key := c.TrackingAnnotation
	if key == "" {
		key = DefaultTrackingAnnotation
	}
	v := obj.Annotations[key]
	if v == "" {
		return "", false
	}
	app, ok := parseTrackingID(v, target)
	if !ok || !appName(app) {
		return "", false
	}
	return app, true
}

// SelfApp is the Application whose tracking annotation names obj itself. Unlike Detect it does not ask whether the
// guard is on, and it takes only a well-formed name.
func (c Config) SelfApp(obj Object) (App, bool) {
	if app, ok := c.tracked(obj, obj); ok {
		return argoApp(obj, app, 1), true
	}
	return App{}, false
}

// MarkedApp reads the other marks a tool wrote on obj: a tracking annotation that names an owner which was not read
// (unread), the configured instance label, then Helm's.
func (c Config) MarkedApp(obj Object, unread []Owner) (App, bool) {
	for _, o := range unread {
		if app, ok := c.tracked(obj, Object{Group: o.Group, Kind: o.Kind, Namespace: o.Namespace, Name: o.Name}); ok {
			return argoApp(obj, app, 3), true
		}
	}
	if c.InstanceLabel != "" {
		if app := obj.Labels[c.InstanceLabel]; app != "" {
			return argoApp(obj, app, 4), true
		}
	}
	name, namespace := obj.Annotations[helmNameAnnotation], obj.Annotations[helmNamespaceAnnotation]
	if dnsName(name, 53) && dnsLabel(namespace) {
		return namedApp(namespace, name, SourceHelm, 5), true
	}
	if release, ok := helmHistory(obj); ok {
		return namedApp(obj.Namespace, release, SourceHelm, 5), true
	}
	return App{}, false
}

// helmHistory is the release a Secret of Helm's history belongs to: "sh.helm.release.v1.<release>.v<revision>".
func helmHistory(obj Object) (string, bool) {
	release := obj.Labels["name"]
	if obj.Group != "" || obj.Kind != "Secret" || obj.Labels["owner"] != "helm" || !dnsName(release, 53) {
		return "", false
	}
	revision, ok := strings.CutPrefix(obj.Name, helmHistorySecretPrefix+release+".v")
	if !ok || revision == "" || strings.Trim(revision, "0123456789") != "" {
		return "", false
	}
	return release, true
}

func instanceOf(labels map[string]string) string {
	if v := labels[instanceLabelName]; v != helmTemplateDefaultRelease {
		return v
	}
	return ""
}

// HasAppLabels reports whether labels hold one of the labels LabelApp names an application by.
func HasAppLabels(labels map[string]string) bool {
	return labels[partOfLabel] != "" || instanceOf(labels) != "" || labels[nameLabel] != ""
}

func helmMade(labels map[string]string) bool {
	return labels[managedByLabel] == "Helm" || labels[helmChartLabel] != ""
}

// LabelApp reads the app.kubernetes.io/ labels: obj's own, or its pod template's when it has none of them. An
// instance label of a release Helm made goes before part-of. An empty value counts as no label.
func LabelApp(obj Object, template map[string]string) (App, bool) {
	labels := obj.Labels
	if !HasAppLabels(labels) {
		labels = template
	}
	instance := instanceOf(labels)
	switch {
	case instance != "" && (helmMade(obj.Labels) || helmMade(template)):
		return namedApp(obj.Namespace, instance, SourceInstance, 6), true
	case labels[partOfLabel] != "":
		return namedApp(obj.Namespace, labels[partOfLabel], SourcePartOf, 7), true
	case instance != "":
		return namedApp(obj.Namespace, instance, SourceInstance, 8), true
	case labels[nameLabel] != "":
		return namedApp(obj.Namespace, labels[nameLabel], SourceName, 9), true
	}
	return App{}, false
}
