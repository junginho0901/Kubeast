// Query tools that shrink what a large cluster hands the model: a jq filter
// over `kubectl get -o json`, a custom-columns table, and a count grouped by a
// field — the HolmesGPT kubernetes toolset's jq/tabular/count shape. The list
// still comes from kubectl as the user; only the filtering runs here.

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"

	"github.com/itchyny/gojq"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

const (
	jqResultsCap   = 200
	jqOutputCap    = 256 << 10
	tabularRowsCap = 200
	countGroupsCap = 100
)

// listArgs builds the kubectl get arguments shared by the three tools:
// kind, the namespace scope (a namespace-scoped grant never widens to the
// cluster), and the selectors.
func listArgs(ctx context.Context, args map[string]interface{}) ([]string, string, error) {
	kind := argString(args, "resource_type", "")
	if kind == "" {
		return nil, "", wrapBadRequest("resource_type parameter is required")
	}
	namespace := argString(args, "namespace", "")
	cmd := []string{"get", kind}
	scope := "all namespaces"
	switch {
	case namespace != "":
		cmd = append(cmd, "-n", namespace)
		scope = namespace
	case len(scopedNamespaces(ctx)) > 0:
		// The gate already required a namespace for a scoped grant; never widen.
		return nil, "", wrapBadRequest("namespace parameter is required")
	default:
		cmd = append(cmd, "--all-namespaces")
	}
	if v := argString(args, "label_selector", ""); v != "" {
		cmd = append(cmd, "-l", v)
	}
	if v := argString(args, "field_selector", ""); v != "" {
		cmd = append(cmd, "--field-selector="+v)
	}
	return cmd, scope, nil
}

// getJSONList runs kubectl get -o json and decodes the list masked: what is computed from it next (a jq program, a
// group) sees no value the answer's masking would hide, and of a Secret only its key names.
func getJSONList(ctx context.Context, headers http.Header, cmd []string, kind, namespace string) (map[string]interface{}, string, error) {
	out, err := runKubectl(ctx, headers, append(cmd, "-o", "json")...)
	if err != nil {
		if res, ok := failureResult(ctx, headers, err, kind, "", namespace); ok {
			return nil, res, nil
		}
		return nil, "", err
	}
	if outputCut(out) {
		res, err := tooLarge(kind, namespace)
		return nil, res, err
	}
	// Warnings kubectl prints before the JSON (deprecations) are skipped.
	if i := strings.Index(out, "{"); i > 0 {
		out = out[i:]
	}
	masked, ok := maskRead(ctx, out)
	if !ok {
		return nil, "", fmt.Errorf("kubectl get -o json: unreadable output")
	}
	var list map[string]interface{}
	if err := json.Unmarshal([]byte(masked), &list); err != nil {
		return nil, "", fmt.Errorf("kubectl get -o json: unreadable output: %w", err)
	}
	redact.StripSecrets(list) // again on what was decoded: a Secret's values never reach a filter
	return list, "", nil
}

// outputCut: runKubectl stopped the output at outputMaxBytes.
func outputCut(out string) bool { return strings.Contains(out, truncatedMarkerLead) }

// tooLarge answers a list that kubectl's output cap cut: decoding it would fail, counting it would be wrong.
func tooLarge(kind, namespace string) (string, error) {
	scope := "all namespaces"
	if namespace != "" {
		scope = namespace
	}
	return marshalJSON(map[string]interface{}{
		"status": "too_large", "resource_type": kind, "scope": scope,
		"reason": fmt.Sprintf("the list is larger than the tool output holds (%d bytes), so it was not read", outputMaxBytes),
		"hint":   "Narrow with namespace, label_selector or field_selector. For pods, k8s_count and k8s_get_resources answer from the pod rows at any size.",
	})
}

func itemsOf(list map[string]interface{}) []interface{} {
	items, _ := list["items"].([]interface{})
	return items
}

// handleJQQuery: kubectl get -o json piped through a jq expression. The
// expression sees the whole list object ({"items": [...]}), so `.items[] |
// select(...) | .metadata.name` is the usual shape. Environment access is
// off (gojq's library default already yields an empty env; the loader below
// makes that explicit); results are capped, and the program runs in a child
// process held to a memory budget and a time limit (jq_worker.go).
func handleJQQuery(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	expr := strings.TrimSpace(argString(args, "jq", ""))
	if expr == "" {
		return "", wrapBadRequest("jq parameter is required (for example .items[] | select(.status.phase != \"Running\") | .metadata.name)")
	}
	query, err := gojq.Parse(expr)
	if err != nil {
		return "", wrapBadRequest("jq: " + err.Error())
	}
	// Checked here so a program that does not compile reaches no kubectl; it runs in a child (jq_worker.go).
	if _, err := gojq.Compile(query, gojq.WithEnvironLoader(func() []string { return nil })); err != nil {
		return "", wrapBadRequest("jq: " + err.Error())
	}
	limit := argInt(args, "limit", 50)
	if limit <= 0 {
		limit = 50
	}
	if limit > jqResultsCap {
		limit = jqResultsCap
	}
	cmd, scope, err := listArgs(ctx, args)
	if err != nil {
		return "", err
	}
	if out, stop, err := podsTooMany(ctx, headers, args); stop {
		return out, err
	}
	if out, stop, err := listTooMany(ctx, headers, args, scope); stop {
		return out, err
	}
	list, res, err := getJSONList(ctx, headers, cmd, argString(args, "resource_type", ""), argString(args, "namespace", ""))
	if err != nil || res != "" {
		return res, err
	}
	total := len(itemsOf(list))
	answer, err := runJQ(ctx, expr, limit, list)
	if err != nil {
		return "", err
	}
	matches := answer.Matches
	out := map[string]interface{}{
		"jq":                    expr,
		"resource_type":         argString(args, "resource_type", ""),
		"scope":                 scope,
		"total_items_processed": total,
		"matches_found":         matches,
		"results":               answer.Results,
	}
	if answer.Truncated {
		out["truncated"] = true
	}
	if matches == 0 {
		out["hint"] = "The expression matched nothing. Check the field path against k8s_get_resource_yaml of one object, or loosen the select()."
	}
	if readsMaskedValues(ctx, expr) && !showsMask(answer.Results) {
		out["masked_values"] = maskedValuesNote
	}
	return marshalJSON(out)
}

// handleTabularQuery: kubectl get -o custom-columns with the model's columns,
// optional --sort-by, capped at tabularRowsCap rows.
func handleTabularQuery(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	columns := strings.TrimSpace(argString(args, "columns", ""))
	if columns == "" {
		columns = "NAMESPACE:.metadata.namespace,NAME:.metadata.name"
	}
	cmd, scope, err := listArgs(ctx, args)
	if err != nil {
		return "", err
	}
	if out, stop, err := refuseSecretExpression(ctx, headers, argString(args, "resource_type", ""), "", argString(args, "namespace", ""), cmd); stop {
		return out, err
	}
	if out, stop, err := podsTooMany(ctx, headers, args); stop {
		return out, err
	}
	if out, stop, err := listTooMany(ctx, headers, args, scope); stop {
		return out, err
	}
	cmd = append(cmd, "-o", "custom-columns="+columns, computedChunk)
	if v := argString(args, "sort_by", ""); v != "" {
		cmd = append(cmd, "--sort-by="+v)
	}
	out, err := runComputed(withComputedOutput(ctx), headers, cmd...)
	if err != nil {
		return explainFailure(ctx, headers, err, argString(args, "resource_type", ""), "", argString(args, "namespace", ""))
	}
	limit := argInt(args, "limit", 100)
	if limit <= 0 {
		limit = 100
	}
	if limit > tabularRowsCap {
		limit = tabularRowsCap
	}
	cut := outputCut(out)
	if cut {
		// the rows up to the last whole line before the cap
		out = out[:strings.LastIndex(out[:strings.Index(out, truncatedMarkerLead)], "\n")+1]
	}
	lines := strings.Split(strings.TrimRight(out, "\n"), "\n")
	header := ""
	rows := lines
	if len(lines) > 0 {
		header, rows = lines[0], lines[1:]
	}
	total := len(rows)
	if len(rows) > limit {
		rows = rows[:limit]
	}
	text := header
	if len(rows) > 0 {
		text += "\n" + strings.Join(rows, "\n")
	}
	summary := fmt.Sprintf("# %s in %s: %d rows", argString(args, "resource_type", ""), scope, total)
	if cut {
		summary = fmt.Sprintf("# %s in %s: more rows than the tool output holds (%d bytes); the first %d read. "+
			"The total is not known: narrow with namespace, label_selector or field_selector, or count with k8s_count",
			argString(args, "resource_type", ""), scope, outputMaxBytes, total)
	}
	if total > limit {
		summary += fmt.Sprintf(", showing the first %d", limit)
	}
	if total == 0 {
		summary += " (none)"
	}
	return summary + "\n" + text, nil
}

// handleCount: how many objects, optionally grouped by one field path
// (.status.phase, .metadata.namespace, .spec.nodeName).
func handleCount(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	cmd, scope, err := listArgs(ctx, args)
	if err != nil {
		return "", err
	}
	if kind := argString(args, "resource_type", ""); namesSecrets(kind) && secretValuePath(argString(args, "group_by", "")) {
		return secretRefusal(kind)
	}
	if isPodsKind(argString(args, "resource_type", "")) {
		if out, ok, err := podsCount(ctx, headers, args); ok {
			return out, err
		}
	} else if argString(args, "group_by", "") == "" {
		// how many is what the API server answers without the objects: any size, no kubectl list
		namespace := argString(args, "namespace", "")
		if size, ok, err := listSize(ctx, headers, argString(args, "resource_type", ""), namespace, namespace == "",
			argString(args, "label_selector", ""), argString(args, "field_selector", "")); err == nil && ok {
			if size.unknown {
				return listTooLarge(argString(args, "resource_type", ""), scope, size)
			}
			out := map[string]interface{}{"resource_type": argString(args, "resource_type", ""), "scope": scope}
			if size.atLeast {
				out["count_at_least"] = size.count
				out["note"] = fmt.Sprintf("more than %d match; with a selector the API server counts only by reading the matches", listMax)
			} else {
				out["count"] = size.count
			}
			return marshalJSON(out)
		}
	} else if out, stop, err := listTooMany(ctx, headers, args, scope); stop {
		return out, err
	}
	list, res, err := getJSONList(ctx, headers, cmd, argString(args, "resource_type", ""), argString(args, "namespace", ""))
	if err != nil || res != "" {
		return res, err
	}
	items := itemsOf(list)
	out := map[string]interface{}{
		"resource_type": argString(args, "resource_type", ""),
		"scope":         scope,
		"count":         len(items),
	}
	if path := argString(args, "group_by", ""); path != "" {
		counts := map[string]int{}
		for _, it := range items {
			counts[fieldString(it, path)]++
		}
		type group struct {
			Key   string `json:"key"`
			Count int    `json:"count"`
		}
		groups := make([]group, 0, len(counts))
		for k, c := range counts {
			groups = append(groups, group{k, c})
		}
		sort.Slice(groups, func(i, j int) bool {
			if groups[i].Count != groups[j].Count {
				return groups[i].Count > groups[j].Count
			}
			return groups[i].Key < groups[j].Key
		})
		if len(groups) > countGroupsCap {
			groups = groups[:countGroupsCap]
			out["truncated"] = true
		}
		out["group_by"] = path
		out["groups"] = groups
		if readsMaskedValues(ctx, path) {
			out["masked_values"] = maskedValuesNote
		}
	}
	return marshalJSON(out)
}

// fieldString walks a dotted path (.status.phase) through decoded JSON; a
// missing value reads as "<none>".
func fieldString(v interface{}, path string) string {
	cur := v
	for _, seg := range strings.Split(strings.TrimPrefix(path, "."), ".") {
		if seg == "" {
			continue
		}
		m, ok := cur.(map[string]interface{})
		if !ok {
			return "<none>"
		}
		cur, ok = m[seg]
		if !ok || cur == nil {
			return "<none>"
		}
	}
	switch t := cur.(type) {
	case string:
		return t
	case float64:
		return strconv.FormatFloat(t, 'f', -1, 64)
	case bool:
		return strconv.FormatBool(t)
	default:
		raw, _ := json.Marshal(t)
		return string(raw)
	}
}
