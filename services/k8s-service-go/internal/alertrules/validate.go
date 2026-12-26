package alertrules

import (
	"fmt"
	"maps"
	"regexp"
	"regexp/syntax"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/promql/parser"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/promscope"
)

// ValidationError names the field of a rule that was refused.
type ValidationError struct {
	Field   string
	Message string
}

func (e *ValidationError) Error() string { return e.Field + ": " + e.Message }

func invalid(field, format string, args ...any) error {
	return &ValidationError{Field: field, Message: fmt.Sprintf(format, args...)}
}

// ClusterScope is the label and value a shared metrics store tells this cluster apart by; an empty Value is a store that holds the cluster alone.
type ClusterScope struct {
	Label string
	Value string
}

var (
	labelName = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]*$`)
	groupKeys = []string{"namespace", "kind", "name", "reason"}
)

// Validate checks a rule whose defaults are applied.
func Validate(r Rule, scope ClusterScope) error {
	if err := checkText(r); err != nil {
		return err
	}
	if err := checkName(r.Name); err != nil {
		return err
	}
	if r.ForS < 0 || r.ForS > MaxForSeconds {
		return invalid("for_s", "must be 0 to %d", MaxForSeconds)
	}
	if r.KeepFiringForS < 0 || r.KeepFiringForS > MaxForSeconds {
		return invalid("keep_firing_for_s", "must be 0 to %d", MaxForSeconds)
	}
	if utf8.RuneCountInString(r.Severity) > MaxSeverityChars || strings.ContainsFunc(r.Severity, unicode.IsControl) || strings.Contains(r.Severity, "{{") {
		return invalid("severity", "must be plain text of at most %d characters", MaxSeverityChars)
	}
	if r.IntervalS < MinInterval || r.IntervalS > MaxInterval {
		return invalid("interval_s", "must be %d to %d", MinInterval, MaxInterval)
	}
	if !slices.Contains([]NoDataState{NoDataOK, NoDataNoData, NoDataAlerting, NoDataKeepLast}, r.NoDataState) {
		return invalid("no_data_state", "unknown value %q", r.NoDataState)
	}
	if !slices.Contains([]ErrorState{ErrorOK, ErrorError, ErrorAlerting, ErrorKeepLast}, r.ErrorState) {
		return invalid("error_state", "unknown value %q", r.ErrorState)
	}
	if err := checkPairs("labels", r.Labels, MaxLabelBytes, []string{LabelAlertName, LabelCluster, LabelState}, CheckLabelTemplate); err != nil {
		return err
	}
	if err := checkPairs("annotations", r.Annotations, MaxAnnotationBytes, []string{AnnotationReason, AnnotationEventMessage}, CheckAnnotation); err != nil {
		return err
	}
	switch r.Kind {
	case KindMetric:
		return CheckExpr(r.Expr, scope)
	case KindEvent:
		return checkEvent(r)
	}
	return invalid("kind", "unknown value %q", r.Kind)
}

// checkText refuses text the database cannot hold: a zero byte or bytes that are not UTF-8.
func checkText(r Rule) error {
	m := r.EventMatch
	fields := map[string][]string{
		"name": {r.Name}, "store_name": {r.StoreName}, "expr": {r.Expr}, "severity": {r.Severity}, "group_by": r.GroupBy,
		"event_match": slices.Concat(m.Reasons, m.Types, m.Kinds, m.Namespaces.Include, m.Namespaces.Exclude, m.InvolvedNames, []string{m.MessageRegex}),
	}
	for field, pairs := range map[string]map[string]string{"labels": r.Labels, "annotations": r.Annotations} {
		for k, v := range pairs {
			fields[field] = append(fields[field], k, v)
		}
	}
	for _, field := range slices.Sorted(maps.Keys(fields)) {
		for _, s := range fields[field] {
			if !utf8.ValidString(s) || strings.ContainsRune(s, 0) {
				return invalid(field, "has a zero byte or is not UTF-8")
			}
		}
	}
	return nil
}

func checkName(name string) error {
	switch {
	case strings.TrimSpace(name) == "":
		return invalid("name", "is empty")
	case utf8.RuneCountInString(name) > MaxNameChars:
		return invalid("name", "longer than %d characters", MaxNameChars)
	case strings.ContainsFunc(name, unicode.IsControl):
		return invalid("name", "has a control character")
	case strings.HasPrefix(name, ReservedNames):
		return invalid("name", "names starting with %s are the engine's", ReservedNames)
	}
	return nil
}

func checkPairs(field string, pairs map[string]string, maxBytes int, reserved []string, check func(string) error) error {
	if len(pairs) > MaxPairs {
		return invalid(field, "more than %d entries", MaxPairs)
	}
	size := 0
	for k, v := range pairs {
		size += len(k) + len(v)
	}
	if size > maxBytes {
		return invalid(field, "more than %d bytes in all", maxBytes)
	}
	for _, k := range slices.Sorted(maps.Keys(pairs)) {
		if !labelName.MatchString(k) || strings.HasPrefix(k, "__") {
			return invalid(field, "%q is not a label name", k)
		}
		if slices.Contains(reserved, k) {
			return invalid(field, "%q is set by the engine", k)
		}
		if err := check(pairs[k]); err != nil {
			return invalid(field+"."+k, "%v", err)
		}
	}
	return nil
}

// CheckExpr is the check of a metric expression.
func CheckExpr(expr string, scope ClusterScope) error {
	if strings.TrimSpace(expr) == "" {
		return invalid("expr", "is empty")
	}
	if len(expr) > MaxExprBytes {
		return invalid("expr", "longer than %d bytes", MaxExprBytes)
	}
	parsed, err := promscope.Parser.ParseExpr(expr)
	if err != nil {
		return invalid("expr", "%v", err)
	}
	if t := parsed.Type(); t != parser.ValueTypeVector && t != parser.ValueTypeScalar {
		return invalid("expr", "must give an instant vector or a scalar, not %s", parser.DocumentedType(t))
	}
	return CheckOtherCluster(expr, scope)
}

// CheckOtherCluster refuses a selector that names a cluster other than the rule's on a shared store. The engine runs it again before each evaluation.
func CheckOtherCluster(expr string, scope ClusterScope) error {
	if scope.Value == "" {
		return nil
	}
	name := scope.Label
	if name == "" {
		name = LabelCluster
	}
	parsed, err := promscope.Parser.ParseExpr(expr)
	if err != nil {
		return invalid("expr", "%v", err)
	}
	var found error
	parser.Inspect(parsed, func(node parser.Node, _ []parser.Node) error {
		vs, ok := node.(*parser.VectorSelector)
		if !ok {
			return nil
		}
		for _, m := range vs.LabelMatchers {
			if m.Name == name && (m.Type != labels.MatchEqual || m.Value != scope.Value) {
				found = invalid("expr", "a rule reads one cluster only: remove %s", m)
			}
		}
		return nil
	})
	return found
}

func checkEvent(r Rule) error {
	switch {
	case r.Expr != "" || r.StoreName != "":
		return invalid("expr", "an event rule has no expression or store")
	case r.WindowS < MinWindow || r.WindowS > MaxWindow:
		return invalid("window_s", "must be %d to %d", MinWindow, MaxWindow)
	case r.WindowS < 2*r.IntervalS:
		return invalid("window_s", "must be at least twice the interval")
	case r.NoDataState != NoDataOK:
		return invalid("no_data_state", "an event rule is ok without data")
	case r.Threshold < 1 || r.Threshold > MaxThreshold:
		return invalid("threshold", "must be 1 to %d", MaxThreshold)
	case len(r.GroupBy) > MaxGroupBy:
		return invalid("group_by", "more than %d labels", MaxGroupBy)
	}
	for _, g := range r.GroupBy {
		if !slices.Contains(groupKeys, g) {
			return invalid("group_by", "%q is not one of %s", g, strings.Join(groupKeys, ", "))
		}
	}
	// the engine reads Warning events alone: a rule of another type would never fire
	for _, t := range r.EventMatch.Types {
		if t != "Warning" {
			return invalid("event_match.types", "only Warning events are read")
		}
	}
	return checkRegex(r.EventMatch.MessageRegex)
}

func checkRegex(re string) error {
	switch {
	case utf8.RuneCountInString(re) > MaxMessageRegexChars:
		return invalid("event_match.message_regex", "longer than %d characters", MaxMessageRegexChars)
	case strings.HasPrefix(strings.TrimPrefix(re, "^"), ".*"):
		return invalid("event_match.message_regex", "cannot start with .*")
	}
	parsed, err := syntax.Parse(re, syntax.Perl)
	if err != nil {
		return invalid("event_match.message_regex", "%v", err)
	}
	// A match costs the program's size times the message, and cannot be interrupted.
	if prog, err := syntax.Compile(parsed.Simplify()); err != nil || len(prog.Inst) > MaxRegexInstructions {
		return invalid("event_match.message_regex", "is too expensive: use * or + instead of a counted repeat")
	}
	return nil
}
