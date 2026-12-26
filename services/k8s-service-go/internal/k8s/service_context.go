package k8s

import (
	"context"
	"log/slog"
	"net"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/validation/path"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// ServiceContextKeys are the annotation or label names the service facts are read from; an empty name is not read.
type ServiceContextKeys struct {
	Owner, Tier, Lifecycle, Runbook, SLO string
}

// Named is the name read for each field, the fields that are not read left out.
func (k ServiceContextKeys) Named() map[string]string {
	out := map[string]string{}
	for field, name := range map[string]string{"owner": k.Owner, "tier": k.Tier, "lifecycle": k.Lifecycle, "runbook": k.Runbook, "slo": k.SLO} {
		if name != "" {
			out[field] = name
		}
	}
	return out
}

type ServiceContextTarget struct {
	ResourceType string `json:"resource_type"`
	Namespace    string `json:"namespace"`
	Name         string `json:"name"`
}

type ServiceContextValue struct {
	Value  string `json:"value"`
	Source string `json:"source"`
}

type ServiceSLO struct {
	Name   string `json:"name,omitempty"`
	Target string `json:"target"`
	Window string `json:"window,omitempty"`
	Source string `json:"source"`
	// Resource is the name of the SLO resource that declares it; the annotation's line has none.
	Resource string `json:"resource,omitempty"`
}

// ServiceContext is what a workload's author declared about the service it runs. The values are the author's text:
// they are checked for shape, never followed, and take no part in any permission.
type ServiceContext struct {
	Found        bool                  `json:"found"`
	Target       *ServiceContextTarget `json:"target,omitempty"`
	Owner        *ServiceContextValue  `json:"owner,omitempty"`
	Tier         *ServiceContextValue  `json:"tier,omitempty"`
	Lifecycle    *ServiceContextValue  `json:"lifecycle,omitempty"`
	Runbook      *ServiceContextValue  `json:"runbook,omitempty"`
	SLO          []ServiceSLO          `json:"slo,omitempty"`
	SLOMismatch  bool                  `json:"slo_mismatch"`
	SLOTruncated bool                  `json:"slo_truncated"`
	SLOUnread    []string              `json:"slo_unread"`
	Invalid      []string              `json:"invalid"`
	Keys         map[string]string     `json:"keys"`
}

// serviceContextOwners is which controller a kind is climbed to: the owner's group and kind, and its resource type.
var serviceContextOwners = map[string]map[schema.GroupKind]string{
	"pods": {
		{Group: "apps", Kind: "ReplicaSet"}:  "replicasets",
		{Group: "apps", Kind: "StatefulSet"}: "statefulsets",
		{Group: "apps", Kind: "DaemonSet"}:   "daemonsets",
		{Group: "batch", Kind: "Job"}:        "jobs",
	},
	"replicasets": {{Group: "apps", Kind: "Deployment"}: "deployments"},
	"jobs":        {{Group: "batch", Kind: "CronJob"}: "cronjobs"},
}

// ServiceContext reads the declared facts of the workload behind one object, as the caller: at most three gets, and
// one list for each SLO resource the cluster serves; without sloResources neither is read and the
// discovery before them is not asked.
// A pod or a controller whose owner is of another kind, or whose owner the caller cannot get, has no answer.
func (s *Service) ServiceContext(ctx context.Context, resourceType, namespace, name string, keys ServiceContextKeys, sloResources bool) (*ServiceContext, error) {
	out := &ServiceContext{SLOUnread: []string{}, Invalid: []string{}, Keys: keys.Named()}
	meta, err := s.serviceContextMeta(ctx, resourceType, namespace, name)
	if err != nil {
		return nil, err
	}
	for {
		ref := metav1.GetControllerOf(meta)
		parents := serviceContextOwners[resourceType]
		if parents == nil || (ref == nil && resourceType != "pods") {
			break
		}
		if ref == nil {
			return out, nil
		}
		gv, err := schema.ParseGroupVersion(ref.APIVersion)
		if err != nil {
			return out, nil
		}
		parent, known := parents[schema.GroupKind{Group: gv.Group, Kind: ref.Kind}]
		if !known {
			return out, nil
		}
		// the API server does not check the form of an owner's name
		if len(path.IsValidPathSegmentName(ref.Name)) > 0 {
			return out, nil
		}
		meta, err = s.serviceContextMeta(ctx, parent, namespace, ref.Name)
		if apierrors.IsForbidden(err) || apierrors.IsNotFound(err) {
			return out, nil
		}
		if err != nil {
			return nil, err
		}
		// another object may have the owner's name by now
		if meta.UID != ref.UID {
			return out, nil
		}
		resourceType, name = parent, ref.Name
	}
	out.Found = true
	out.Target = &ServiceContextTarget{ResourceType: resourceType, Namespace: namespace, Name: name}
	out.declared(meta, keys)
	app := meta.Labels["app.kubernetes.io/name"]
	if app == "" {
		app = name
	}
	if sloResources {
		s.addSLOResources(ctx, out, namespace, app, meta.Labels[instanceLabel])
	}
	return out, nil
}

const instanceLabel = "app.kubernetes.io/instance"

const (
	sloListLimit  = 500
	sloAnswerMax  = 20
	sloNameMax    = 128
	sloTargetText = 32
	// sloReadTime is for the lists together, so that a slow one leaves the rest of the answer in time.
	sloReadTime = 2 * time.Second
)

// sloSources are the SLO resources read beside the annotation, both namespaced: Sloth's PrometheusServiceLevel names
// its service in the spec and states no window, Pyrra's ServiceLevelObjective names it in a label.
var sloSources = []struct {
	source, group, resource string
	read                    func(obj map[string]interface{}, app string) []ServiceSLO
}{
	{"sloth", "sloth.slok.dev", "prometheusservicelevels", slothSLOs},
	{"pyrra", "pyrra.dev", "servicelevelobjectives", pyrraSLOs},
}

// addSLOResources adds the SLOs the app's own namespace declares for it: one list as the caller for each resource the
// cluster serves, of one page. A resource the cluster does not serve adds nothing; one that could not be read is named.
// A resource of another instance of the app (both labelled, differently) is another service's.
func (s *Service) addSLOResources(ctx context.Context, out *ServiceContext, namespace, app, instance string) {
	listing, cancel := context.WithTimeout(ctx, sloReadTime)
	defer cancel()
	var found []ServiceSLO
	partial := false
	for _, src := range sloSources {
		res, ok := s.resolveResource(ctx, src.group, src.resource)
		// a cluster scoped resource of this name is another one, and would be read across namespaces
		if !ok || !res.Namespaced {
			continue
		}
		dyn := s.dynamicCtx(ctx)
		if dyn == nil {
			continue
		}
		list, err := dyn.Resource(res.GVR).Namespace(namespace).List(listing, metav1.ListOptions{Limit: sloListLimit})
		// the definition, or the version found for it, is gone: the next answer looks for it again
		if apierrors.IsNotFound(err) {
			s.forgetResolved(ctx, src.group, src.resource)
			continue
		}
		if err != nil {
			// a window that closed cancels the list: no fault of the cluster's
			if !apierrors.IsForbidden(err) && ctx.Err() == nil {
				slog.Warn("service context: list SLO resources", "cluster", ctxClusterID(ctx), "source", src.source, "err", err)
			}
			out.SLOUnread = append(out.SLOUnread, src.source)
			continue
		}
		partial = partial || list.GetContinue() != ""
		for i := range list.Items {
			if theirs := list.Items[i].GetLabels()[instanceLabel]; theirs != "" && instance != "" && theirs != instance {
				continue
			}
			by := list.Items[i].GetName()
			if !validText(by, sloNameMax) {
				continue
			}
			for _, line := range src.read(list.Items[i].Object, app) {
				line.Resource = by
				found = append(found, line)
			}
		}
	}
	out.SLOTruncated = partial
	// out.SLO holds the annotation's alone here; what was not read may agree with it
	if len(out.SLO) > 0 && len(found) > 0 && len(out.SLOUnread) == 0 && !partial {
		out.SLOMismatch = !slices.ContainsFunc(found, func(c ServiceSLO) bool { return sameTarget(c.Target, out.SLO[0].Target) })
	}
	out.SLO = append(out.SLO, found...)
	if len(out.SLO) > sloAnswerMax {
		out.SLO, out.SLOTruncated = out.SLO[:sloAnswerMax], true
	}
}

func slothSLOs(obj map[string]interface{}, app string) []ServiceSLO {
	spec := mapMap(obj, "spec")
	if service, _ := spec["service"].(string); service != app {
		return nil
	}
	var out []ServiceSLO
	for _, raw := range mapSlice(spec, "slos") {
		slo, _ := raw.(map[string]interface{})
		name, _ := slo["name"].(string)
		var objective float64
		switch v := slo["objective"].(type) {
		case int64:
			objective = float64(v)
		case float64:
			objective = v
		}
		if target, ok := sloTarget(objective); ok && validText(name, sloNameMax) {
			out = append(out, ServiceSLO{Name: name, Target: target, Source: "sloth"})
		}
	}
	return out
}

// pyrraWindow is the form of a window that is shown; Pyrra takes longer ones ("1d12h", "1y"), which are left out.
var pyrraWindow = regexp.MustCompile(`^\d{1,4}[smhdw]$`)

func pyrraSLOs(obj map[string]interface{}, app string) []ServiceSLO {
	meta := mapMap(obj, "metadata")
	if label, _ := mapMap(meta, "labels")["app.kubernetes.io/name"].(string); label != app {
		return nil
	}
	spec := mapMap(obj, "spec")
	name, _ := meta["name"].(string)
	text, _ := spec["target"].(string)
	number, err := strconv.ParseFloat(text, 64)
	target, ok := sloTarget(number)
	if err != nil || !ok || !validText(name, sloNameMax) {
		return nil
	}
	window, _ := spec["window"].(string)
	if !pyrraWindow.MatchString(window) {
		window = ""
	}
	return []ServiceSLO{{Name: name, Target: target, Window: window, Source: "pyrra"}}
}

// sloTarget writes a percentage in (0, 100] from its number, so no text of the resource is answered.
func sloTarget(v float64) (string, bool) {
	if !(v > 0 && v <= 100) {
		return "", false
	}
	text := strconv.FormatFloat(v, 'f', -1, 64)
	return text, len(text) <= sloTargetText
}

func sameTarget(a, b string) bool {
	x, errX := strconv.ParseFloat(a, 64)
	y, errY := strconv.ParseFloat(b, 64)
	return errX == nil && errY == nil && x == y
}

func (s *Service) serviceContextMeta(ctx context.Context, resourceType, namespace, name string) (*metav1.ObjectMeta, error) {
	cs := s.clientsetCtx(ctx)
	if cs == nil {
		return nil, errNotLoaded
	}
	get := metav1.GetOptions{}
	switch resourceType {
	case "pods":
		o, err := cs.CoreV1().Pods(namespace).Get(ctx, name, get)
		if err != nil {
			return nil, err
		}
		return &o.ObjectMeta, nil
	case "replicasets":
		o, err := cs.AppsV1().ReplicaSets(namespace).Get(ctx, name, get)
		if err != nil {
			return nil, err
		}
		return &o.ObjectMeta, nil
	case "deployments":
		o, err := cs.AppsV1().Deployments(namespace).Get(ctx, name, get)
		if err != nil {
			return nil, err
		}
		return &o.ObjectMeta, nil
	case "statefulsets":
		o, err := cs.AppsV1().StatefulSets(namespace).Get(ctx, name, get)
		if err != nil {
			return nil, err
		}
		return &o.ObjectMeta, nil
	case "daemonsets":
		o, err := cs.AppsV1().DaemonSets(namespace).Get(ctx, name, get)
		if err != nil {
			return nil, err
		}
		return &o.ObjectMeta, nil
	case "jobs":
		o, err := cs.BatchV1().Jobs(namespace).Get(ctx, name, get)
		if err != nil {
			return nil, err
		}
		return &o.ObjectMeta, nil
	default:
		o, err := cs.BatchV1().CronJobs(namespace).Get(ctx, name, get)
		if err != nil {
			return nil, err
		}
		return &o.ObjectMeta, nil
	}
}

// declared fills the fields from meta: an annotation first, else a label of the same name. A value of the wrong shape
// is named in Invalid and its text is left out of the answer.
func (c *ServiceContext) declared(meta *metav1.ObjectMeta, keys ServiceContextKeys) {
	read := func(key string) (string, string, bool) {
		if key == "" {
			return "", "", false
		}
		if v, ok := meta.Annotations[key]; ok {
			return v, "annotation", true
		}
		v, ok := meta.Labels[key]
		return v, "label", ok
	}
	checked := func(field, key string, ok func(string) bool) *ServiceContextValue {
		v, source, found := read(key)
		if !found {
			return nil
		}
		if !ok(v) {
			c.Invalid = append(c.Invalid, field)
			return nil
		}
		return &ServiceContextValue{Value: v, Source: source}
	}
	c.Owner = checked("owner", keys.Owner, validOwner)
	c.Tier = checked("tier", keys.Tier, func(v string) bool { return v == "0" || v == "1" || v == "2" || v == "3" })
	if v, source, found := read(keys.Lifecycle); found {
		if v != "experimental" && v != "production" && v != "deprecated" {
			v = "unknown"
		}
		c.Lifecycle = &ServiceContextValue{Value: v, Source: source}
	}
	c.Runbook = checked("runbook", keys.Runbook, validRunbook)
	if v, source, found := read(keys.SLO); found {
		if target, window, ok := parseDeclaredSLO(v); ok {
			c.SLO = append(c.SLO, ServiceSLO{Target: target, Window: window, Source: source})
		} else {
			c.Invalid = append(c.Invalid, "slo")
		}
	}
}

// printable is text with no rune a person cannot see: control, format, line separator, private use and unassigned
// runes, filler letters and variation selectors (U+FE0F, which emoji use, is kept). U+FFFD stands for bytes that were not UTF-8.
func printable(v string) bool {
	return utf8.ValidString(v) && strings.IndexFunc(v, func(r rune) bool {
		return !unicode.IsGraphic(r) || r == utf8.RuneError ||
			r != 0xFE0F && unicode.In(r, unicode.Other_Default_Ignorable_Code_Point, unicode.Variation_Selector)
	}) < 0
}

func looksLikeCredential(v string) bool {
	_, found := redact.Text(v, redact.Options{Enabled: true})
	return found.Count > 0
}

func validOwner(v string) bool { return validText(v, 63) }

// validText is the rule of a short text another person wrote: an owner, or the name of an SLO.
func validText(v string, most int) bool {
	n := utf8.RuneCountInString(v)
	return n >= 1 && n <= most && v == strings.TrimSpace(v) && printable(v) && !looksLikeCredential(v)
}

// runbookHost is an ASCII host name; a domain in other letters is written in its xn-- form.
var runbookHost = regexp.MustCompile(`^[A-Za-z0-9_]([A-Za-z0-9_.-]*[A-Za-z0-9_])?$`)

var (
	queryName = regexp.MustCompile(`[?&#;]([^?&#;=]+)=[^&#;]`)
	escaped   = regexp.MustCompile(`%[0-9A-Fa-f]{2}`)
	// ai-service's investigation/service_context.py holds the same rule; both are tested with runbook_query_cases.json
	credentialName = regexp.MustCompile(`^(key|auth|authkey|sig|pass|passwd|password|pwd|jwt)$|(token|secret|password|apikey|accesskey|privatekey|signature|credential|credentials|authorization)$`)
)

// credentialQuery says whether an address gives a value to a query or fragment name that reads as a credential's.
func credentialQuery(v string) bool {
	for _, m := range queryName.FindAllStringSubmatch(v, -1) {
		name := escaped.ReplaceAllStringFunc(m[1], func(e string) string {
			b, _ := strconv.ParseUint(e[1:], 16, 8)
			return string([]byte{byte(b)})
		})
		if credentialName.MatchString(strings.NewReplacer("-", "", "_", "", ".", "").Replace(strings.ToLower(name))) {
			return true
		}
	}
	return false
}

// validRunbook takes an https address with an ASCII or IP host, no user information and no query that reads as a
// credential; nothing here ever fetches it.
func validRunbook(v string) bool {
	if utf8.RuneCountInString(v) > 500 || !printable(v) || strings.ContainsRune(v, '\\') || strings.IndexFunc(v, unicode.IsSpace) >= 0 {
		return false
	}
	u, err := url.Parse(v)
	return err == nil && u.Scheme == "https" && u.Opaque == "" && u.User == nil &&
		(runbookHost.MatchString(u.Hostname()) || net.ParseIP(u.Hostname()) != nil) && !looksLikeCredential(v) && !credentialQuery(v)
}

var declaredSLO = regexp.MustCompile(`^(\d{1,2}(?:\.\d{1,4})?)/(\d{1,3}[dw])$`)

// parseDeclaredSLO reads "99.9/30d".
func parseDeclaredSLO(v string) (target, window string, ok bool) {
	m := declaredSLO.FindStringSubmatch(v)
	if m == nil {
		return "", "", false
	}
	if n, err := strconv.ParseFloat(m[1], 64); err != nil || n <= 0 {
		return "", "", false
	}
	return m[1], m[2], true
}
