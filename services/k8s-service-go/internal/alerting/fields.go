package alerting

import (
	"fmt"
	"slices"
	"strings"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

// handled is every field of a PrometheusRule's spec that an Input holds: a spec of one group named as the object, and
// alerting rules alone. A save replaces the spec whole, so an object with anything else is not written here.
var handled = map[string][]string{
	"spec":        {"groups"},
	"group":       {"name", "rules"},
	"rule":        {"alert", "expr", "for", "labels", "annotations"},
	"labels":      {"severity"},
	"annotations": {"summary", "description", "runbook_url"},
}

// Read is obj as the input that would write it again, and the first field of obj that no input holds ("" when none).
// Object labels an input may not set are left out; a save keeps them.
func Read(obj *unstructured.Unstructured, trackingLabel string) (in Input, unsupported string) {
	miss := func(format string, args ...any) {
		if unsupported == "" {
			unsupported = cut(fmt.Sprintf(format, args...))
		}
	}
	// fields is the map at v, holding only what the table says of kind, every value a string where text is asked
	fields := func(v any, at, kind string, text bool) map[string]any {
		m, ok := v.(map[string]any)
		if !ok {
			if v != nil {
				miss("%s", at)
			}
			return map[string]any{}
		}
		var odd []string
		for key, value := range m {
			if _, isText := value.(string); !slices.Contains(handled[kind], key) || (text && !isText) {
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

	notes := obj.GetAnnotations()
	in = Input{Namespace: obj.GetNamespace(), Name: obj.GetName(), ResourceVersion: obj.GetResourceVersion(),
		Source: notes[SourceAnnotation], Labels: map[string]string{}, Rules: []Rule{}, RuleKeys: []string{}}
	if keys := notes[RuleKeysAnnotation]; keys != "" {
		in.RuleKeys = strings.Split(keys, ",")
	}
	for k, v := range obj.GetLabels() {
		if k != ManagedByLabel && !reservedLabel(k, trackingLabel) {
			in.Labels[k] = v
		}
	}

	if len(in.Labels) > MaxLabels {
		miss("metadata.labels")
	}

	spec := fields(obj.Object["spec"], "spec", "spec", false)
	groups, _ := spec["groups"].([]any)
	if len(groups) != 1 {
		miss("spec.groups")
	}
	if len(groups) == 0 {
		return in, unsupported
	}
	const at = "spec.groups[0]"
	g := fields(groups[0], at, "group", false)
	if str(g, at, "name") != obj.GetName() {
		miss("%s.name", at)
	}
	rules, _ := g["rules"].([]any)
	if len(rules) == 0 || len(rules) > MaxRules {
		miss("%s.rules", at)
	}
	for i, v := range rules {
		at := fmt.Sprintf("%s.rules[%d]", at, i)
		m := fields(v, at, "rule", false)
		labels := fields(m["labels"], at+".labels", "labels", true)
		notes := fields(m["annotations"], at+".annotations", "annotations", true)
		r := Rule{Alert: str(m, at, "alert"), Expr: str(m, at, "expr"), For: str(m, at, "for")}
		if r.Alert == "" {
			miss("%s.alert", at)
			continue
		}
		r.Severity, _ = labels["severity"].(string)
		r.Summary, _ = notes["summary"].(string)
		r.Description, _ = notes["description"].(string)
		r.Runbook, _ = notes["runbook_url"].(string)
		in.Rules = append(in.Rules, r)
	}
	return in, unsupported
}
