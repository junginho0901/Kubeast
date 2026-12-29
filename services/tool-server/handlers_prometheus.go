// Finding what the cluster's Prometheus holds before querying it: metric
// names, labels, rules and scrape targets, through k8s-service like
// metrics_query (same source, same cluster scoping, the caller's token).

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/junginho0901/kubeast/services/pkg/config"
)

const (
	promNamesDefault   = 50
	promNamesCap       = 200
	promValuesCap      = 200
	promRulesCap       = 100
	promRuleAlertsCap  = 10
	promTargetsCap     = 200
	promAnnotationCap  = 300
	rulesAlternative   = "This metrics store does not serve rules (for VictoriaMetrics the query side needs -vmalert.proxyURL). If the store records alert state, metrics_query on ALERTS{alertstate=\"firing\"} shows what fires; otherwise say the rules are not available here."
	targetsUpHintShort = "Health comes from the up series (1 = the last scrape worked); this store has no targets API or is shared by several clusters."
	promPartialHint    = "The store answered only in part (see warnings), so a name that is not listed may still exist. Do not say it is missing."
)

// sayPartial puts the store's warnings in a names result. The hint of an empty answer said the name is absent, so it goes.
func sayPartial(result map[string]interface{}, warnings []string, found int) {
	if len(warnings) == 0 {
		return
	}
	result["warnings"] = warnings
	hint := promPartialHint
	if said, ok := result["hint"].(string); ok && found > 0 {
		hint += " " + said
	}
	result["hint"] = hint
}

// promFeatureGet calls one k8s-service Prometheus path and decodes the reply,
// or returns the result the model gets when Prometheus is missing or refuses.
func promFeatureGet(ctx context.Context, headers http.Header, path string, q url.Values, alternative string, into interface{}) (string, bool, error) {
	status, body, err := k8sServiceGet(ctx, headers, path, q)
	if err != nil {
		return "", true, err
	}
	if status != http.StatusOK {
		out, ok, ferr := featureFailure("prometheus", alternative, status, body)
		if ok {
			return out, true, nil
		}
		return "", true, ferr
	}
	var avail struct {
		Available bool `json:"available"`
	}
	if err := json.Unmarshal(body, &avail); err != nil {
		return "", true, fmt.Errorf("prometheus: unreadable reply: %w", err)
	}
	if !avail.Available {
		out, err := unavailableResult("prometheus", "no Prometheus is reachable for this cluster", promAlternative)
		return out, true, err
	}
	if err := json.Unmarshal(body, into); err != nil {
		return "", true, fmt.Errorf("prometheus: unreadable reply: %w", err)
	}
	return "", false, nil
}

// metricNameParts is AI_METRIC_NAME_PARTS by the one switch rule (chart ai.metricNameParts), read at each call.
func metricNameParts() bool { return config.EnvSwitch("AI_METRIC_NAME_PARTS") }

// metricPartsNoneHint is the hint of a search that found no name, with AI_METRIC_NAME_PARTS on: a name search says nothing
// of the series or its exporter.
const metricPartsNoneHint = "No metric name holds these parts in the last hour. The search matches name text: 0 does not say the series or its exporter is missing. Try one word, or metrics_labels on a metric you know."

// patternParts are the pieces of a pattern between underscores and spaces, in order.
func patternParts(pattern string) []string {
	return strings.FieldsFunc(pattern, func(r rune) bool { return r == '_' || unicode.IsSpace(r) })
}

// handlePrometheusMetrics finds metric names (part of the name, case-insensitive)
// with their type and help text.
func handlePrometheusMetrics(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	limit := argInt(args, "limit", promNamesDefault)
	if limit <= 0 || limit > promNamesCap {
		limit = min(max(limit, promNamesDefault), promNamesCap)
	}
	q := url.Values{"limit": {strconv.Itoa(limit)}}
	pattern := strings.TrimSpace(argString(args, "pattern", ""))
	if pattern != "" {
		q.Set("pattern", pattern)
	}
	namespace := strings.TrimSpace(argString(args, "namespace", ""))
	if namespace != "" {
		q.Set("namespace", namespace)
	}
	parts := []string(nil)
	if metricNameParts() {
		// searched without its plural ending, a word is found in names written either way
		if pattern != "" {
			q.Set("pattern", eitherNumber(pattern))
			q.Set("prefer", pattern)
		}
		// the store holds the names: it keeps those that hold every part in order and counts the names a cut list leaves out
		if parts = patternParts(pattern); len(parts) > 1 {
			for i := range parts {
				parts[i] = eitherNumber(parts[i])
			}
			q.Set("parts", strings.Join(parts, ","))
		}
		q.Set("unlisted", "1")
		q.Set("spread", "1")
	}
	var reply struct {
		Metrics   []map[string]interface{} `json:"metrics"`
		Total     int                      `json:"total"`
		Truncated bool                     `json:"truncated"`
		Unlisted  *unlistedNames           `json:"unlisted"`
		Warnings  []string                 `json:"warnings"`
		// how many of the listed names, the first ones, the namespace asked for has
		NamespaceNames *int `json:"namespace_names"`
	}
	if out, done, err := promFeatureGet(ctx, headers, "/prometheus/metrics", q, promAlternative, &reply); done {
		return out, err
	}
	result := map[string]interface{}{"pattern": pattern, "total": reply.Total, "metrics": reply.Metrics}
	if namespace != "" && reply.NamespaceNames != nil {
		result["namespace"], result["namespace_names"] = namespace, *reply.NamespaceNames
	}
	// without namespace_names the list was not ordered by the namespace asked for, and the answer must not read so
	own, unordered := reply.NamespaceNames != nil && namespace != "", ""
	if namespace != "" && !own && reply.Total > 0 {
		unordered = " The namespace's own names were not read: the order here says nothing about it."
	}
	switch {
	case reply.Total == 0 && metricNameParts():
		result["hint"] = metricPartsNoneHint
	case reply.Total == 0:
		result["hint"] = "No metric name contains that text in the last hour. Try a shorter part (cpu, memory, http, restarts) or no pattern; the exporter that produces it may not run here."
	case reply.Truncated && metricNameParts():
		result["truncated"] = true
		result["hint"] = metricNamesCutHint(len(reply.Metrics), reply.Total, own) + unordered
		if u := reply.Unlisted.plain(); u != nil {
			result["unlisted"] = u
		}
		// a cut list is long and the model reads the front of it: the counts of what is not listed come before the names
		sayPartial(result, reply.Warnings, reply.Total)
		return marshalOrdered(result, []string{"pattern", "total", "truncated", "namespace", "namespace_names", "warnings", "unlisted", "hint"}, []string{"metrics"})
	case reply.Truncated:
		result["truncated"] = true
		result["hint"] = fmt.Sprintf("Only %d of %d names are listed. Narrow the pattern before choosing one.", len(reply.Metrics), reply.Total)
	}
	if unordered != "" {
		said, _ := result["hint"].(string)
		result["hint"] = strings.TrimSpace(said + unordered)
	}
	sayPartial(result, reply.Warnings, reply.Total)
	return marshalJSON(result)
}

// unlistedNames is how many names a cut list leaves out, by the word each starts with.
type unlistedNames struct {
	Count    int `json:"count"`
	ByPrefix []struct {
		Prefix string `json:"prefix"`
		Count  int    `json:"count"`
	} `json:"by_prefix"`
	Other int `json:"other_prefixes"`
}

// plain is the counts for the answer, with a word the store gave that is not a plain name left out.
func (u *unlistedNames) plain() map[string]interface{} {
	if u == nil || u.Count == 0 {
		return nil
	}
	starts := make([]map[string]interface{}, 0, len(u.ByPrefix))
	other := u.Other
	for _, g := range u.ByPrefix {
		if !plainStoreName(g.Prefix) {
			other++
			continue
		}
		starts = append(starts, map[string]interface{}{"starts_with": g.Prefix, "names": g.Count})
	}
	out := map[string]interface{}{"names": u.Count, "by_first_word": starts}
	if other > 0 {
		out["other_first_words"] = other
	}
	return out
}

// eitherNumber is a word, or a pattern's last word, without the ending that tells one from many, so that it is part of the
// name written either way (restarts and restart, policy and policies). The endings of ss, us and is stay. A last s alone
// comes off down to three letters (pods, keys); any other ending stays where fewer than four would be left.
func eitherNumber(word string) string {
	stem := singularStem(word)
	lastS := len(word) == len(stem)+1 && (strings.HasSuffix(word, "s") || strings.HasSuffix(word, "S"))
	if n := len([]rune(stem)); n >= 4 || n == 3 && lastS {
		return stem
	}
	return word
}

func singularStem(word string) string {
	lower := strings.ToLower(word)
	cut := func(n int) string { return word[:len(word)-n] }
	ends := func(endings ...string) bool {
		return slices.ContainsFunc(endings, func(e string) bool { return strings.HasSuffix(lower, e) })
	}
	switch {
	case len(word) <= 3 || len(lower) != len(word):
		return word
	case len(word) > 4 && ends("ies"):
		return cut(3)
	case ends("sses", "uses", "xes", "ches", "shes"):
		return cut(2)
	case ends("ss", "us", "is"):
		return word
	case ends("s"):
		return cut(1)
	case ends("y") && !strings.ContainsRune("aeiou", rune(lower[len(lower)-2])):
		return cut(1)
	}
	return word
}

// metricNamesCutHint is the hint of a cut name list: a name that is not listed is not a name that is not there.
func metricNamesCutHint(listed, total int, own bool) string {
	first := ""
	if own {
		first = " (a namespace's own first)"
	}
	return fmt.Sprintf("%d of %d names are listed, a few of each first word%s; the other %d are not shown, so a name missing here is not a name missing from the store. `unlisted` counts them by the word they start with. To see them search a word the name holds (several words, separated by _ or a space, must come in that order), or list one workload's names with metrics_labels (label __name__, the selector of that workload).", listed, total, first, total-listed)
}

// handlePrometheusLabels lists label names on the series a selector matches,
// or the values of one label.
func handlePrometheusLabels(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	q := url.Values{}
	label := strings.TrimSpace(argString(args, "label", ""))
	selector := strings.TrimSpace(argString(args, "selector", ""))
	for k, v := range map[string]string{"label": label, "selector": selector, "since": argString(args, "since", "")} {
		if v != "" {
			q.Set(k, v)
		}
	}
	limit := argInt(args, "limit", promValuesCap)
	if limit <= 0 || limit > promValuesCap {
		limit = promValuesCap
	}
	q.Set("limit", strconv.Itoa(limit))
	var reply struct {
		Names     []string `json:"names"`
		Values    []string `json:"values"`
		Truncated bool     `json:"truncated"`
		Since     string   `json:"since"`
		Warnings  []string `json:"warnings"`
	}
	if out, done, err := promFeatureGet(ctx, headers, "/prometheus/labels", q, promAlternative, &reply); done {
		return out, err
	}
	result := map[string]interface{}{"selector": selector, "since": reply.Since}
	found := len(reply.Names)
	if label != "" {
		result["label"] = label
		result["values"] = reply.Values
		found = len(reply.Values)
	} else {
		result["names"] = reply.Names
	}
	switch {
	case found == 0:
		result["hint"] = "Nothing matched. Check the selector's metric name with metrics_names, or widen since."
	case reply.Truncated:
		result["truncated"] = true
		result["hint"] = "The list is cut. Add a matcher to the selector to narrow it before relying on it."
	}
	sayPartial(result, reply.Warnings, found)
	if found == 0 && len(reply.Warnings) == 0 && emptyResultWhyRead() {
		if said := emptyLabelsWhy(ctx, headers, label, selector, argString(args, "since", "")); said != "" {
			result["empty_why"] = said
		}
	}
	cut, window := "", ""
	if reply.Truncated {
		unit := "names"
		if label != "" {
			unit = "values"
		}
		cut = cutUnknown(found, unit, "k8s-service stops at the limit")
	}
	if strings.TrimSpace(argString(args, "since", "")) == "" && reply.Since != "" {
		window = "No since was given: labels of the series seen in the last " + spanText(reply.Since) + " were read (the default)."
	}
	addDetails(result, cut, window, "")
	return marshalJSON(result)
}

// handlePrometheusRules lists alerting and recording rules with their state
// and active alerts.
func handlePrometheusRules(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	q := url.Values{}
	if t := argString(args, "rule_type", ""); t != "" {
		q.Set("type", t)
	}
	if r := strings.TrimSpace(argString(args, "rule", "")); r != "" {
		q.Set("rule", r)
	}
	var reply struct {
		Rules      []map[string]interface{} `json:"rules"`
		Shared     bool                     `json:"shared"`
		Unlabelled int                      `json:"unlabelled"`
	}
	if out, done, err := promFeatureGet(ctx, headers, "/prometheus/rules", q, rulesAlternative, &reply); done {
		return out, err
	}
	activeOnly := argBool(args, "active_only")
	rules := make([]map[string]interface{}, 0, len(reply.Rules))
	counts := map[string]int{}
	for _, r := range reply.Rules {
		state, _ := r["state"].(string)
		if state != "" {
			counts[state]++
		}
		if activeOnly && state != "firing" && state != "pending" {
			continue
		}
		if ann, ok := r["annotations"].(map[string]interface{}); ok {
			for k, v := range ann {
				if s, ok := v.(string); ok && len(s) > promAnnotationCap {
					s = beforeCut(s)
					ann[k] = s[:min(len(s), promAnnotationCap)] + "…"
				}
			}
		}
		if alerts, ok := r["alerts"].([]interface{}); ok && len(alerts) > promRuleAlertsCap {
			r["alerts_total"] = len(alerts)
			r["alerts"] = alerts[:promRuleAlertsCap]
		}
		rules = append(rules, r)
	}
	result := map[string]interface{}{"rules_total": len(reply.Rules), "states": counts}
	if len(rules) > promRulesCap {
		addDetails(result, cutOf(promRulesCap, len(rules), "rules the filters keep"), "", "")
		rules = rules[:promRulesCap]
		result["truncated"] = true
		result["hint"] = "More rules than shown. Filter by rule (part of the name), rule_type or active_only."
	}
	result["rules"] = rules
	if reply.Shared {
		result["scope"] = "shared store: only the rules labelled for this cluster are listed with their definition; alerts and states are this cluster's only"
	}
	if reply.Unlabelled > 0 {
		result["unlabelled"] = reply.Unlabelled
		result["unlabelled_note"] = fmt.Sprintf("%d rules of this shared store have no cluster label, so their definitions are not shown; one that alerts for this cluster is listed by name and state (hidden).", reply.Unlabelled)
	}
	switch {
	case len(reply.Rules) > 0:
	case reply.Unlabelled > 0:
		result["hint"] = "No rule is listed, but the store holds rules without a cluster label (unlabelled): do not say there is no rule."
	case reply.Shared:
		result["hint"] = "No rule matched. Without a filter this shared store has no rule labelled for this cluster."
	default:
		result["hint"] = "No rule matched. Without a filter this store has no rules."
	}
	return marshalJSON(result)
}

// handlePrometheusTargets reports scrape targets and their health, the down
// ones first.
func handlePrometheusTargets(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	var reply struct {
		Targets []map[string]interface{} `json:"targets"`
		Source  string                   `json:"source"`
	}
	if out, done, err := promFeatureGet(ctx, headers, "/prometheus/targets", nil, promAlternative, &reply); done {
		return out, err
	}
	health := argString(args, "health", "")
	job := strings.ToLower(strings.TrimSpace(argString(args, "job", "")))
	counts := map[string]int{}
	var down, rest []map[string]interface{}
	for _, t := range reply.Targets {
		h, _ := t["health"].(string)
		counts[h]++
		if health != "" && h != health {
			continue
		}
		if j, _ := t["job"].(string); job != "" && !strings.Contains(strings.ToLower(j), job) {
			continue
		}
		if h == "up" {
			rest = append(rest, t)
		} else {
			down = append(down, t)
		}
	}
	targets := append(down, rest...)
	result := map[string]interface{}{"source": reply.Source, "health": counts, "total": len(reply.Targets)}
	switch {
	case len(targets) > promTargetsCap:
		addDetails(result, cutOf(promTargetsCap, len(targets), "targets the filters keep"), "", "")
	case len(reply.Targets) == 0:
		addDetails(result, "", "", targetsNoneReason)
	case len(targets) == 0:
		addDetails(result, "", "", fmt.Sprintf(targetsFilteredReason, len(reply.Targets)))
	}
	if len(targets) > promTargetsCap {
		targets = targets[:promTargetsCap]
		result["truncated"] = true
	}
	result["targets"] = targets
	if reply.Source == "up_metric" {
		result["note"] = targetsUpHintShort
	}
	return marshalJSON(result)
}
