// Package alerting is what alerting.mode b reads and renders: PrometheusRule objects of a target cluster.
package alerting

import (
	"fmt"
	"maps"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/prometheus/common/model"
	"k8s.io/apimachinery/pkg/util/validation"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
)

// The limits of one rule object.
const (
	MaxRules    = 20
	MaxExpr     = 4000
	MaxAlert    = 64
	MaxFor      = 24 * time.Hour
	MaxLabels   = 10
	MaxRuleKeys = 5
)

// Rule is one alerting rule of the input.
type Rule struct {
	Alert       string `json:"alert"`
	Expr        string `json:"expr"`
	For         string `json:"for"`
	Severity    string `json:"severity"`
	Summary     string `json:"summary"`
	Description string `json:"description"`
	Runbook     string `json:"runbook"`
}

// Input is what check and export take: one PrometheusRule object with one group.
type Input struct {
	Namespace        string            `json:"namespace"`
	Name             string            `json:"name"`
	Labels           map[string]string `json:"labels"`
	Rules            []Rule            `json:"rules"`
	ResourceVersion  string            `json:"resourceVersion"`
	Source           string            `json:"source"`
	RuleKeys         []string          `json:"ruleKeys"`
	ConfirmDuplicate bool              `json:"confirmDuplicate"`
}

// Problem names one field that was refused.
type Problem struct {
	Field  string `json:"field"`
	Code   string `json:"code"`
	Detail string `json:"detail"`
}

var (
	alertName = regexp.MustCompile(`^[a-zA-Z_:][a-zA-Z0-9_:]*$`)
	// a dashboard variable left in an expression; "$1" of label_replace is not one
	variable     = regexp.MustCompile(`\$\{?[A-Za-z_]|\[\[\s*[A-Za-z_]`)
	control      = regexp.MustCompile("[\x00-\x08\x0b-\x1f\x7f\u0085\u2028\u2029]")
	ruleKey      = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)
	templateFrom = regexp.MustCompile(`^template:[a-z0-9][a-z0-9-]{0,63}@[0-9]{1,6}$`)
)

func text(s string) string {
	return strings.TrimSpace(strings.ReplaceAll(s, "\r\n", "\n"))
}

func trimLines(s string) string {
	lines := strings.Split(text(s), "\n")
	for i := range lines {
		lines[i] = strings.TrimRight(lines[i], " \t")
	}
	return strings.Join(lines, "\n")
}

// Normalize puts in into the one form that is rendered and checks it. trackingLabel is the Argo CD instance label of the
// install, which a rule object may not set.
func Normalize(in Input, trackingLabel string) (Input, []Problem) {
	var problems []Problem
	bad := func(field, code, format string, args ...any) {
		problems = append(problems, Problem{Field: field, Code: code, Detail: fmt.Sprintf(format, args...)})
	}
	if len(validation.IsDNS1123Label(in.Namespace)) > 0 {
		bad("namespace", "invalid", "not a namespace name")
	}
	if len(validation.IsDNS1123Subdomain(in.Name)) > 0 {
		bad("name", "invalid", "not an object name")
	}
	in.Source = source(in.Source)
	var keys []string
	for _, k := range in.RuleKeys {
		if len(keys) < MaxRuleKeys && ruleKey.MatchString(k) {
			keys = append(keys, k)
		}
	}
	in.RuleKeys = keys

	if len(in.Labels) > MaxLabels {
		bad("labels", "too_many", "at most %d labels", MaxLabels)
	} else {
		for _, k := range slices.Sorted(maps.Keys(in.Labels)) {
			v := in.Labels[k]
			switch {
			case len(validation.IsQualifiedName(k)) > 0 || len(validation.IsValidLabelValue(v)) > 0:
				bad("labels", "invalid", "not a label key and value")
			case reservedLabel(k, trackingLabel):
				bad("labels", "reserved", "%q may not be set here", k)
			}
		}
	}

	if len(in.Rules) == 0 || len(in.Rules) > MaxRules {
		bad("rules", "count", "1 to %d rules", MaxRules)
		return in, problems
	}
	rules := make([]Rule, len(in.Rules))
	for i, r := range in.Rules {
		at := func(field string) string { return fmt.Sprintf("rules[%d].%s", i, field) }
		r.Alert, r.Expr, r.For = text(r.Alert), trimLines(r.Expr), text(r.For)
		r.Severity, r.Summary, r.Description, r.Runbook = text(r.Severity), text(r.Summary), text(r.Description), text(r.Runbook)
		if len(r.Alert) > MaxAlert || !alertName.MatchString(r.Alert) {
			bad(at("alert"), "invalid", "letters, digits, _ and : only, at most %d, not starting with a digit", MaxAlert)
		}
		switch {
		case utf8.RuneCountInString(r.Expr) > MaxExpr:
			bad(at("expr"), "too_long", "longer than %d characters", MaxExpr)
		case control.MatchString(r.Expr):
			bad(at("expr"), "control", "holds a control character")
		case variable.MatchString(r.Expr):
			bad(at("expr"), "variable", "holds a dashboard variable")
		default:
			if err := alertrules.CheckExpr(r.Expr, alertrules.ClusterScope{}); err != nil {
				bad(at("expr"), "syntax", "%v", err)
			}
		}
		if r.For != "" {
			d, err := model.ParseDuration(r.For)
			switch {
			case err != nil || time.Duration(d) > MaxFor:
				bad(at("for"), "invalid", "a duration of at most 24h")
			case d == 0:
				r.For = ""
			default:
				r.For = d.String()
			}
		}
		switch r.Severity {
		case "info", "warning", "critical":
		default:
			bad(at("severity"), "invalid", "info, warning or critical")
		}
		for _, t := range []struct{ field, value string }{{"summary", r.Summary}, {"description", r.Description}, {"runbook", r.Runbook}} {
			if t.value == "" {
				continue
			}
			if control.MatchString(t.value) {
				bad(at(t.field), "control", "holds a control character")
				continue
			}
			err := alertrules.CheckAnnotation(t.value)
			if err == nil {
				err = alertrules.CheckExpand(t.value)
			}
			if err != nil {
				bad(at(t.field), "template", "%v", err)
			}
		}
		if r.Runbook != "" && !strings.Contains(r.Runbook, "{{") {
			if u, err := url.Parse(r.Runbook); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
				bad(at("runbook"), "invalid", "an http or https address")
			}
		}
		rules[i] = r
	}
	in.Rules = rules
	return in, problems
}

// reservedLabel says a key an input may not set on the object: its marks would hand the object to someone else.
func reservedLabel(k, trackingLabel string) bool {
	return strings.HasPrefix(k, "app.kubernetes.io/") || strings.Contains(k, "kubeast.io/") || strings.Contains(k, "argoproj.io") ||
		strings.Contains(k, "toolkit.fluxcd.io") || (trackingLabel != "" && k == trackingLabel)
}

func source(s string) string {
	switch {
	case s == "panel" || s == "traces" || s == "screen" || templateFrom.MatchString(s):
		return s
	case strings.HasPrefix(s, "template:"):
		return "template:unknown"
	}
	return "unknown"
}
