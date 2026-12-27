package alerting

// The receivers of a cluster as AlertmanagerConfig objects (prometheus-operator v0.96.0, monitoring.coreos.com/v1alpha1).
// An object holds references alone: the value of a receiver is kept in the Secret SecretName(object), under a key of the
// receiver's name that each new value gets afresh, so a value and where it goes change in one write of the object. No
// other Secret can be named.

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"maps"
	"net"
	"net/mail"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/prometheus/common/model"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/util/validation"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

const (
	amcAPIVersion = "monitoring.coreos.com/v1alpha1"
	amcKind       = "AlertmanagerConfig"

	secretPrefix = "kubeast-am-"

	MaxReceivers = 10
	MaxMatchers  = 10
	MaxGroupBy   = 20
	MaxSecret    = 4096
	maxDelay     = 30 * 24 * time.Hour
)

// The receiver types that are written.
const (
	TypeSlack     = "slack"
	TypeWebhook   = "webhook"
	TypePagerDuty = "pagerduty"
	TypeEmail     = "email"
)

// typeFields is the field of a receiver that holds each type, and the field of that config that names the Secret.
var typeFields = map[string]struct{ configs, secret string }{
	TypeSlack:     {"slackConfigs", "apiURL"},
	TypeWebhook:   {"webhookConfigs", "urlSecret"},
	TypePagerDuty: {"pagerdutyConfigs", "routingKey"},
	TypeEmail:     {"emailConfigs", "authPassword"},
}

// Receiver is one receiver of the input. SecretValue is only ever read from a request.
type Receiver struct {
	Name         string `json:"name"`
	Type         string `json:"type"`
	SecretValue  string `json:"secretValue,omitempty"`
	KeepSecret   bool   `json:"keepSecret,omitempty"`
	Channel      string `json:"channel,omitempty"`
	To           string `json:"to,omitempty"`
	From         string `json:"from,omitempty"`
	Smarthost    string `json:"smarthost,omitempty"`
	Username     string `json:"username,omitempty"`
	SendResolved bool   `json:"sendResolved"`
	Key          string `json:"-"` // the key of the Secret that holds the value
}

// HasSecret says the receiver keeps a value in the object's Secret: every type but a mail without a user name.
func (r Receiver) HasSecret() bool { return r.Type != TypeEmail || r.Username != "" }

type Matcher struct {
	Name      string `json:"name"`
	Value     string `json:"value"`
	MatchType string `json:"matchType,omitempty"`
}

type Route struct {
	Receiver       string    `json:"receiver"`
	GroupBy        []string  `json:"groupBy,omitempty"`
	GroupWait      string    `json:"groupWait,omitempty"`
	GroupInterval  string    `json:"groupInterval,omitempty"`
	RepeatInterval string    `json:"repeatInterval,omitempty"`
	Matchers       []Matcher `json:"matchers,omitempty"`
}

// ReceiverInput is an AlertmanagerConfig as it is written. InhibitRules is taken empty only: none are written.
type ReceiverInput struct {
	Namespace       string            `json:"-"`
	Name            string            `json:"-"`
	Labels          map[string]string `json:"labels,omitempty"`
	Receivers       []Receiver        `json:"receivers"`
	Route           Route             `json:"route"`
	InhibitRules    []struct{}        `json:"inhibitRules,omitempty"`
	ResourceVersion string            `json:"resourceVersion"`
}

// SecretName is the one Secret the receivers of object name may use.
func SecretName(object string) string { return secretPrefix + object }

// NewKey is a key of the Secret for a new value of receiver name.
func NewKey(name string) string {
	b := make([]byte, 4)
	_, _ = rand.Read(b) // never fails (crypto/rand)
	return name + "-" + hex.EncodeToString(b)
}

var keySuffix = regexp.MustCompile(`^-[0-9a-f]{8}$`)

func keyOf(name, key string) bool {
	suffix, ok := strings.CutPrefix(key, name)
	return ok && keySuffix.MatchString(suffix)
}

var labelName = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]*$`)

// NormalizeReceivers puts in into the one form that is written and checks it. No problem holds a value of the request.
func NormalizeReceivers(in ReceiverInput, trackingLabel string) (ReceiverInput, []Problem) {
	var problems []Problem
	bad := func(field, code, format string, args ...any) {
		problems = append(problems, Problem{Field: field, Code: code, Detail: fmt.Sprintf(format, args...)})
	}
	if len(validation.IsDNS1123Label(in.Namespace)) > 0 {
		bad("namespace", "invalid", "not a namespace name")
	}
	if len(validation.IsDNS1123Subdomain(SecretName(in.Name))) > 0 {
		bad("name", "invalid", "not an object name")
	}
	if len(in.Labels) > MaxLabels {
		bad("labels", "too_many", "at most %d labels", MaxLabels)
	} else {
		for _, k := range slices.Sorted(maps.Keys(in.Labels)) {
			switch {
			case len(validation.IsQualifiedName(k)) > 0 || len(validation.IsValidLabelValue(in.Labels[k])) > 0:
				bad("labels", "invalid", "not a label key and value")
			case reservedLabel(k, trackingLabel):
				bad("labels", "reserved", "%q may not be set here", k)
			}
		}
	}
	if len(in.InhibitRules) > 0 {
		bad("inhibitRules", "unsupported", "inhibit rules are not written")
	}
	if len(in.Receivers) == 0 || len(in.Receivers) > MaxReceivers {
		bad("receivers", "count", "1 to %d receivers", MaxReceivers)
		return in, problems
	}
	receivers := make([]Receiver, len(in.Receivers))
	names := map[string]bool{}
	for i, r := range in.Receivers {
		at := func(field string) string { return fmt.Sprintf("receivers[%d].%s", i, field) }
		r.Name, r.Channel, r.To, r.From = text(r.Name), text(r.Channel), text(r.To), text(r.From)
		r.Smarthost, r.Username = text(r.Smarthost), text(r.Username)
		if len(validation.IsDNS1123Label(r.Name)) > 0 || names[r.Name] {
			bad(at("name"), "invalid", "a name of lower-case letters, digits and -, used once")
		}
		names[r.Name] = true
		if _, known := typeFields[r.Type]; !known {
			bad(at("type"), "invalid", "slack, webhook, pagerduty or email")
			receivers[i] = r
			continue
		}
		if r.Type != TypeSlack {
			r.Channel = ""
		}
		if r.Type != TypeEmail {
			r.To, r.From, r.Smarthost, r.Username = "", "", "", ""
		} else {
			if !addresses(r.To) {
				bad(at("to"), "invalid", "one or more mail addresses")
			}
			// without it the operator stops generating the whole configuration, unless the Alertmanager has a
			// global smtp_from, which cannot be seen
			if len(r.From) > 320 || control.MatchString(r.From) {
				bad(at("from"), "invalid", "one mail address")
			} else if _, err := mail.ParseAddress(r.From); err != nil {
				bad(at("from"), "invalid", "one mail address")
			}
			if host, port, err := net.SplitHostPort(r.Smarthost); err != nil || host == "" || port == "" || len(r.Smarthost) > 260 || control.MatchString(r.Smarthost) {
				bad(at("smarthost"), "invalid", "host:port")
			}
			if len(r.Username) > 320 || control.MatchString(r.Username) {
				bad(at("username"), "invalid", "a user name")
			}
		}
		if len(r.Channel) > 80 || control.MatchString(r.Channel) {
			bad(at("channel"), "invalid", "a channel of at most 80 characters")
		}
		switch {
		case !r.HasSecret():
			if r.KeepSecret || r.SecretValue != "" {
				bad(at("secretValue"), "unused", "a mail without a user name keeps no password")
			}
		case r.KeepSecret:
			if r.SecretValue != "" {
				bad(at("secretValue"), "both", "a new value or keepSecret, not both")
			}
		case r.SecretValue == "":
			bad(at("secretValue"), "required", "a value is needed")
		case len(r.SecretValue) > MaxSecret || control.MatchString(r.SecretValue) || strings.ContainsAny(r.SecretValue, "\n\t"):
			bad(at("secretValue"), "invalid", "one line of at most %d characters", MaxSecret)
		case r.Type == TypeSlack || r.Type == TypeWebhook:
			if u, err := url.Parse(r.SecretValue); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
				bad(at("secretValue"), "invalid", "an http or https address")
			}
		}
		receivers[i] = r
	}
	in.Receivers = receivers

	route := &in.Route
	if !names[route.Receiver] {
		bad("route.receiver", "invalid", "the name of one of the receivers")
	}
	if len(route.GroupBy) > MaxGroupBy {
		bad("route.groupBy", "too_many", "at most %d labels", MaxGroupBy)
	}
	for i, g := range route.GroupBy {
		if g == "..." && len(route.GroupBy) == 1 {
			continue
		}
		if len(g) > 100 || !labelName.MatchString(g) || slices.Contains(route.GroupBy[:i], g) {
			bad("route.groupBy", "invalid", "label names used once, or ... alone")
			break
		}
	}
	for _, d := range []struct {
		field string
		value *string
		zero  bool
	}{{"route.groupWait", &route.GroupWait, true}, {"route.groupInterval", &route.GroupInterval, false}, {"route.repeatInterval", &route.RepeatInterval, false}} {
		if *d.value == "" {
			continue
		}
		got, err := model.ParseDuration(*d.value)
		if err != nil || time.Duration(got) > maxDelay || (got == 0 && !d.zero) {
			bad(d.field, "invalid", "a duration of at most 30d")
			continue
		}
		*d.value = got.String()
	}
	if len(route.Matchers) > MaxMatchers {
		bad("route.matchers", "too_many", "at most %d matchers", MaxMatchers)
	}
	for i := range route.Matchers {
		m := &route.Matchers[i]
		if m.MatchType == "" {
			m.MatchType = "="
		}
		ok := len(m.Name) <= 100 && labelName.MatchString(m.Name) && len(m.Value) <= 1000 && !control.MatchString(m.Value)
		switch m.MatchType {
		case "=", "!=":
		case "=~", "!~":
			_, err := regexp.Compile("^(?:" + m.Value + ")$")
			ok = ok && err == nil
		default:
			ok = false
		}
		if !ok {
			bad(fmt.Sprintf("route.matchers[%d]", i), "invalid", "a label name, =, !=, =~ or !~, and a value")
		}
	}
	return in, problems
}

func addresses(s string) bool {
	if len(s) > 1000 || control.MatchString(s) {
		return false
	}
	_, err := mail.ParseAddressList(s)
	return err == nil
}

// ReceiverObject is the normalized input as the map a dynamic client sends.
func ReceiverObject(in ReceiverInput, clusterID string) map[string]any {
	receivers := []any{}
	for _, r := range in.Receivers {
		f := typeFields[r.Type]
		c := map[string]any{"sendResolved": r.SendResolved}
		if r.HasSecret() {
			c[f.secret] = map[string]any{"name": SecretName(in.Name), "key": r.Key}
		}
		for key, value := range map[string]string{"channel": r.Channel, "to": r.To, "from": r.From, "smarthost": r.Smarthost, "authUsername": r.Username} {
			if value != "" {
				c[key] = value
			}
		}
		receivers = append(receivers, map[string]any{"name": r.Name, f.configs: []any{c}})
	}
	route := map[string]any{"receiver": in.Route.Receiver}
	if len(in.Route.GroupBy) > 0 {
		groupBy := []any{}
		for _, g := range in.Route.GroupBy {
			groupBy = append(groupBy, g)
		}
		route["groupBy"] = groupBy
	}
	for key, value := range map[string]string{"groupWait": in.Route.GroupWait, "groupInterval": in.Route.GroupInterval, "repeatInterval": in.Route.RepeatInterval} {
		if value != "" {
			route[key] = value
		}
	}
	if len(in.Route.Matchers) > 0 {
		matchers := []any{}
		for _, m := range in.Route.Matchers {
			matchers = append(matchers, map[string]any{"name": m.Name, "value": m.Value, "matchType": m.MatchType})
		}
		route["matchers"] = matchers
	}
	labels := map[string]any{ManagedByLabel: ManagedByKubeast}
	for k, v := range in.Labels {
		labels[k] = v
	}
	return map[string]any{"apiVersion": amcAPIVersion, "kind": amcKind,
		"metadata": map[string]any{"name": in.Name, "namespace": in.Namespace, "labels": labels,
			"annotations": map[string]any{ClusterAnnotation: clusterID}},
		"spec": map[string]any{"receivers": receivers, "route": route}}
}

// ReadReceivers is obj as the input that would write it again (without any value), and the first field of obj that no
// input holds ("" when none). A reference to any Secret but the object's own, or to a key but the receiver's name, is one.
func ReadReceivers(obj *unstructured.Unstructured, trackingLabel string) (in ReceiverInput, unsupported string) {
	miss := func(format string, args ...any) {
		if unsupported == "" {
			unsupported = cut(fmt.Sprintf(format, args...))
		}
	}
	// only is the map at v, holding no key but those named
	only := func(v any, at string, keys ...string) map[string]any {
		m, ok := v.(map[string]any)
		if !ok {
			if v != nil {
				miss("%s", at)
			}
			return map[string]any{}
		}
		var odd []string
		for key := range m {
			if !slices.Contains(keys, key) {
				odd = append(odd, key)
			}
		}
		if len(odd) > 0 {
			miss("%s.%s", at, slices.Min(odd))
		}
		return m
	}
	str := func(m map[string]any, at, key string) string {
		s, ok := m[key].(string)
		if !ok && m[key] != nil {
			miss("%s.%s", at, key)
		}
		return s
	}
	list := func(m map[string]any, at, key string) []any {
		l, ok := m[key].([]any)
		if !ok && m[key] != nil {
			miss("%s.%s", at, key)
		}
		return l
	}

	in = ReceiverInput{Namespace: obj.GetNamespace(), Name: obj.GetName(), ResourceVersion: obj.GetResourceVersion(),
		Labels: map[string]string{}, Receivers: []Receiver{}}
	for k, v := range obj.GetLabels() {
		if k != ManagedByLabel && !reservedLabel(k, trackingLabel) {
			in.Labels[k] = v
		}
	}
	if len(in.Labels) > MaxLabels {
		miss("metadata.labels")
	}
	spec := only(obj.Object["spec"], "spec", "receivers", "route", "inhibitRules", "muteTimeIntervals")
	for _, key := range []string{"inhibitRules", "muteTimeIntervals"} {
		if len(list(spec, "spec", key)) > 0 {
			miss("spec.%s", key)
		}
	}
	receivers := list(spec, "spec", "receivers")
	if len(receivers) == 0 || len(receivers) > MaxReceivers {
		miss("spec.receivers")
	}
	for i, v := range receivers {
		at := fmt.Sprintf("spec.receivers[%d]", i)
		m := only(v, at, "name", "slackConfigs", "webhookConfigs", "pagerdutyConfigs", "emailConfigs")
		r := Receiver{Name: str(m, at, "name")}
		if len(m) != 2 {
			miss("%s", at)
		}
		for _, kind := range []string{TypeSlack, TypeWebhook, TypePagerDuty, TypeEmail} {
			f := typeFields[kind]
			configs := list(m, at, f.configs)
			if _, has := m[f.configs]; !has {
				continue
			}
			r.Type = kind
			if len(configs) != 1 {
				miss("%s.%s", at, f.configs)
				continue
			}
			at := at + "." + f.configs + "[0]"
			keys := []string{"sendResolved", f.secret}
			switch kind {
			case TypeSlack:
				keys = append(keys, "channel")
			case TypeEmail:
				keys = append(keys, "to", "from", "smarthost", "authUsername")
			}
			c := only(configs[0], at, keys...)
			r.Channel, r.To, r.From = str(c, at, "channel"), str(c, at, "to"), str(c, at, "from")
			r.Smarthost, r.Username = str(c, at, "smarthost"), str(c, at, "authUsername")
			// the operator's defaults
			r.SendResolved = kind == TypeWebhook || kind == TypePagerDuty
			if set, has := c["sendResolved"]; has {
				b, ok := set.(bool)
				if !ok {
					miss("%s.sendResolved", at)
				}
				r.SendResolved = b
			}
			if _, has := c[f.secret]; has != r.HasSecret() {
				miss("%s.%s", at, f.secret)
			} else if has {
				ref := only(c[f.secret], at+"."+f.secret, "name", "key")
				r.Key, _ = ref["key"].(string)
				if ref["name"] != SecretName(obj.GetName()) || !keyOf(r.Name, r.Key) {
					miss("%s.%s", at, f.secret)
				}
			}
		}
		in.Receivers = append(in.Receivers, r)
	}
	in.Route, _ = routeOf(spec["route"])
	route := only(spec["route"], "spec.route", "receiver", "groupBy", "groupWait", "groupInterval", "repeatInterval", "matchers")
	for _, key := range []string{"receiver", "groupWait", "groupInterval", "repeatInterval"} {
		str(route, "spec.route", key)
	}
	// routeOf holds no more than these, and a save would drop the rest
	for key, most := range map[string]int{"groupBy": MaxGroupBy, "matchers": MaxMatchers} {
		if len(list(route, "spec.route", key)) > most {
			miss("spec.route.%s", key)
		}
	}
	for _, g := range list(route, "spec.route", "groupBy") {
		if _, ok := g.(string); !ok {
			miss("spec.route.groupBy")
		}
	}
	for i, v := range list(route, "spec.route", "matchers") {
		at := fmt.Sprintf("spec.route.matchers[%d]", i)
		m := only(v, at, "name", "value", "matchType")
		for _, key := range []string{"name", "value", "matchType"} {
			str(m, at, key)
		}
	}
	return in, unsupported
}

// routeOf is the top route of an object, its own fields alone.
func routeOf(v any) (Route, bool) {
	m, ok := v.(map[string]any)
	if !ok {
		return Route{}, false
	}
	str := func(m map[string]any, key string) string { s, _ := m[key].(string); return cut(s) }
	out := Route{Receiver: str(m, "receiver"), GroupWait: str(m, "groupWait"), GroupInterval: str(m, "groupInterval"),
		RepeatInterval: str(m, "repeatInterval")}
	groupBy, _ := m["groupBy"].([]any)
	for _, g := range groupBy {
		if s, ok := g.(string); ok && len(out.GroupBy) < MaxGroupBy {
			out.GroupBy = append(out.GroupBy, cut(s))
		}
	}
	matchers, _ := m["matchers"].([]any)
	for _, v := range matchers {
		if mm, ok := v.(map[string]any); ok && len(out.Matchers) < MaxMatchers {
			out.Matchers = append(out.Matchers, Matcher{Name: str(mm, "name"), Value: str(mm, "value"), MatchType: str(mm, "matchType")})
		}
	}
	return out, true
}

// The matcher strategies of an Alertmanager: which alerts the routes of an object see.
const (
	StrategyOnNamespace      = "OnNamespace"
	StrategyExceptOwn        = "OnNamespaceExceptForAlertmanagerNamespace"
	StrategyNone             = "None"
	StrategyUnknown          = "unknown"
	ScopeNamespace, ScopeAll = "namespace", "all"
)

// Strategy reads the Alertmanager objects: the one strategy they share, or "unknown". strange says one of them names a
// strategy this build does not know.
func Strategy(alertmanagers []unstructured.Unstructured) (strategy string, strange bool) {
	for i := range alertmanagers {
		got, _, err := unstructured.NestedString(alertmanagers[i].Object, "spec", "alertmanagerConfigMatcherStrategy", "type")
		if got == "" {
			got = StrategyOnNamespace
		}
		if err != nil || got != StrategyOnNamespace && got != StrategyExceptOwn && got != StrategyNone {
			return StrategyUnknown, true
		}
		if i > 0 && got != strategy {
			strategy = StrategyUnknown
		} else if i == 0 {
			strategy = got
		}
	}
	if strategy == "" {
		strategy = StrategyUnknown
	}
	return strategy, false
}

// Scope says which alerts the routes of an object in namespace see.
func Scope(namespace, strategy string, alertmanagers []unstructured.Unstructured) string {
	switch strategy {
	case StrategyOnNamespace:
		return ScopeNamespace
	case StrategyNone:
		return ScopeAll
	case StrategyExceptOwn:
		own := 0
		for i := range alertmanagers {
			if alertmanagers[i].GetNamespace() == namespace {
				own++
			}
		}
		switch own {
		case 0:
			return ScopeNamespace
		case len(alertmanagers):
			return ScopeAll
		}
	}
	return StrategyUnknown
}

// objectScope is Scope of one object: an Alertmanager that takes it as its global configuration adds it no namespace matcher.
func objectScope(namespace, name, strategy string, alertmanagers []unstructured.Unstructured) string {
	scope := Scope(namespace, strategy, alertmanagers)
	global := 0
	for i := range alertmanagers {
		got, _, _ := unstructured.NestedString(alertmanagers[i].Object, "spec", "alertmanagerConfiguration", "name")
		if alertmanagers[i].GetNamespace() == namespace && got == name {
			global++
		}
	}
	switch {
	case global == 0:
		return scope
	case global == len(alertmanagers) || scope == ScopeAll:
		return ScopeAll
	}
	return StrategyUnknown
}

// ReceiverLabels is the labels a new object needs where one Alertmanager selects by labels alone.
func ReceiverLabels(alertmanagers []unstructured.Unstructured) map[string]string {
	out := map[string]string{}
	if len(alertmanagers) != 1 {
		return out
	}
	if sel, ok := selector(&alertmanagers[0], "alertmanagerConfigSelector"); ok && sel != nil && len(sel.MatchExpressions) == 0 {
		maps.Copy(out, sel.MatchLabels)
	}
	return out
}

// ListedReceiver is one receiver of a list: its kinds and the Secrets it names, and for an editable object the fields
// that are no secret. An address another tool wrote inline is never answered.
type ListedReceiver struct {
	Name         string   `json:"name"`
	Kinds        []string `json:"kinds"`
	Secrets      []string `json:"secrets,omitempty"`
	Type         string   `json:"type,omitempty"`
	Channel      string   `json:"channel,omitempty"`
	To           string   `json:"to,omitempty"`
	From         string   `json:"from,omitempty"`
	Smarthost    string   `json:"smarthost,omitempty"`
	Username     string   `json:"username,omitempty"`
	SendResolved *bool    `json:"sendResolved,omitempty"`
}

// ReceiverRow is one AlertmanagerConfig object.
type ReceiverRow struct {
	Namespace       string            `json:"namespace"`
	Name            string            `json:"name"`
	Source          string            `json:"source"`
	Editable        bool              `json:"editable"`
	Unsupported     string            `json:"unsupported,omitempty"`
	Scope           string            `json:"scope"`
	ResourceVersion string            `json:"resourceVersion,omitempty"`
	Labels          map[string]string `json:"labels,omitempty"`
	Receivers       []ListedReceiver  `json:"receivers"`
	Route           *Route            `json:"route,omitempty"`
}

// ReceiverList is the rows of objects, in the order of their names.
func ReceiverList(objects, alertmanagers []unstructured.Unstructured, track gitops.Config, target string) (rows []ReceiverRow, truncated bool) {
	slices.SortStableFunc(objects, func(a, b unstructured.Unstructured) int {
		return strings.Compare(a.GetNamespace()+"/"+a.GetName(), b.GetNamespace()+"/"+b.GetName())
	})
	strategy, _ := Strategy(alertmanagers)
	rows = []ReceiverRow{}
	for i := range objects {
		if len(rows) == MaxListedRules {
			return rows, true
		}
		obj := &objects[i]
		src, tracked := origin(obj, amcKind, track)
		row := ReceiverRow{Namespace: obj.GetNamespace(), Name: obj.GetName(), Source: src,
			Scope: objectScope(obj.GetNamespace(), obj.GetName(), strategy, alertmanagers), Receivers: []ListedReceiver{}}
		var in ReceiverInput
		if obj.GetLabels()[ManagedByLabel] == ManagedByKubeast {
			in, row.Unsupported = ReadReceivers(obj, track.InstanceLabel)
			row.Editable = row.Unsupported == "" && !tracked && target == cluster.AMTargetAlertmanagerConfig
		}
		spec, _ := obj.Object["spec"].(map[string]any)
		receivers, _ := spec["receivers"].([]any)
		for j, v := range receivers {
			if j == 100 {
				break
			}
			m, _ := v.(map[string]any)
			name, _ := m["name"].(string)
			listed := ListedReceiver{Name: cut(name), Kinds: []string{}}
			for _, key := range slices.Sorted(maps.Keys(m)) {
				if kind, ok := strings.CutSuffix(key, "Configs"); ok {
					listed.Kinds = append(listed.Kinds, cut(kind))
					listed.Secrets = secretsNamed(m[key], listed.Secrets)
				}
			}
			if row.Editable {
				r := in.Receivers[j]
				listed.Type, listed.Channel, listed.To, listed.From = r.Type, r.Channel, r.To, r.From
				listed.Smarthost, listed.Username, listed.SendResolved = r.Smarthost, r.Username, &r.SendResolved
			}
			row.Receivers = append(row.Receivers, listed)
		}
		if route, ok := routeOf(spec["route"]); ok {
			row.Route = &route
		}
		if row.Editable {
			row.ResourceVersion, row.Labels = obj.GetResourceVersion(), in.Labels
		}
		rows = append(rows, row)
	}
	return rows, false
}

// secretsNamed adds the names of the Secrets the references under v point at.
func secretsNamed(v any, names []string) []string {
	switch v := v.(type) {
	case map[string]any:
		name, _ := v["name"].(string)
		if key, _ := v["key"].(string); name != "" && key != "" && len(names) < 100 && !slices.Contains(names, cut(name)) {
			names = append(names, cut(name))
		}
		for _, k := range slices.Sorted(maps.Keys(v)) {
			names = secretsNamed(v[k], names)
		}
	case []any:
		for _, item := range v {
			names = secretsNamed(item, names)
		}
	}
	return names
}

// SavedReceivers is what a write sends: the object of a normalized input, over the existing one when there is one.
func SavedReceivers(in ReceiverInput, clusterID, userID string, existing *unstructured.Unstructured) *unstructured.Unstructured {
	out := &unstructured.Unstructured{Object: ReceiverObject(in, clusterID)}
	notes := out.GetAnnotations()
	notes[EditorAnnotation] = userID
	out.SetAnnotations(notes)
	if existing != nil {
		out = over(out, existing)
	}
	out.SetResourceVersion(in.ResourceVersion)
	return out
}
