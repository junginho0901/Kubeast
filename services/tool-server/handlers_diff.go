// k8s_diff previews what a manifest would change without applying it: the
// object as the API server would store it (apply --dry-run=server, so
// defaults, validation and admission all run) against the live object, as a
// unified diff of their JSON. The image is distroless and has no `diff`
// binary, so the diff itself is computed here.

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os/exec"
	"reflect"
	"sort"
	"strings"

	utilyaml "k8s.io/apimachinery/pkg/util/yaml"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

const (
	diffTextCap  = 64 << 10
	diffLinesCap = 4000
)

// diffNoise are fields the server owns; they differ between a dry run and
// the live object without meaning a change (kubectl diff drops them too).
var diffNoise = [][]string{
	{"metadata", "managedFields"}, {"metadata", "resourceVersion"}, {"metadata", "uid"}, {"metadata", "generation"},
	{"metadata", "creationTimestamp"}, {"metadata", "annotations", "kubectl.kubernetes.io/last-applied-configuration"},
	{"metadata", "annotations", "deployment.kubernetes.io/revision"}, {"status"},
}

func handleDiff(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	manifest, err := manifestFromArgs(args)
	if err != nil {
		return "", err
	}
	if strings.Contains("\n"+manifest, "\n---") {
		return "", wrapBadRequest("one object per call: split a multi-document manifest")
	}
	cmd := []string{"apply", "--dry-run=server", "-f", "-", "-o", "json"}
	if ns := argString(args, "namespace", ""); ns != "" {
		cmd = append(cmd, "-n", ns)
	}
	dry, err := runKubectlWithInput(ctx, headers, manifest, cmd...)
	if err != nil {
		if res, ok := failureResult(ctx, headers, err, "", "", argString(args, "namespace", "")); ok {
			return res, nil
		}
		return "", err
	}
	if i := strings.Index(dry, "{"); i > 0 {
		dry = dry[i:]
	}
	var want map[string]interface{}
	if err := json.Unmarshal([]byte(dry), &want); err != nil {
		return "", fmt.Errorf("dry run: unreadable output: %w", err)
	}
	kind, _ := want["kind"].(string)
	apiVersion, _ := want["apiVersion"].(string)
	meta, _ := want["metadata"].(map[string]interface{})
	name, _ := meta["name"].(string)
	namespace, _ := meta["namespace"].(string)
	if kind == "" || name == "" {
		return "", fmt.Errorf("dry run: the result has no kind or name")
	}

	// The live object, by the fully qualified type so a CRD kind cannot be confused.
	getArgs := []string{"get", qualifiedType(kind, apiVersion), name, "-o", "json"}
	if namespace != "" {
		getArgs = append(getArgs, "-n", namespace)
	}
	liveText, getErr := runKubectl(ctx, headers, getArgs...)
	status := "changed"
	var live map[string]interface{}
	if getErr != nil {
		if f, ok := classifyKubectlFailure(getErr); ok && f.Status == "not_found" {
			status = "created"
		} else {
			return "", getErr
		}
	} else {
		if i := strings.Index(liveText, "{"); i > 0 {
			liveText = liveText[i:]
		}
		if err := json.Unmarshal([]byte(liveText), &live); err != nil {
			return "", fmt.Errorf("live object: unreadable output: %w", err)
		}
	}
	for _, path := range diffNoise {
		dropPath(want, path)
		dropPath(live, path)
	}
	mayReveal := false
	if payload, ok := auth.FromContext(ctx); ok {
		mayReveal = holdsForTool(payload, "resource.secret.reveal", clusterIDFromCtx(ctx))
	}
	notCompared := hideSecretValues(want, live, mayReveal, manifestSecretKeys(manifest))
	wantText := prettyJSON(want)
	liveTextClean := ""
	if live != nil {
		liveTextClean = prettyJSON(live)
	}
	label := kind + "/" + name
	if namespace != "" {
		label = namespace + "/" + label
	}
	// The lines compared are those of the masked objects: a diff cuts a value away from what names it, and one that
	// compared the values themselves would tell whether a guess at one is right.
	wantShown, wantOK := maskRead(ctx, wantText)
	if !wantOK {
		return "", fmt.Errorf("diff: the dry run's object cannot be masked")
	}
	liveShown := ""
	if liveTextClean != "" {
		var ok bool
		if liveShown, ok = maskRead(ctx, liveTextClean); !ok {
			return "", fmt.Errorf("diff: the live object cannot be masked")
		}
	}
	diff, added, removed := unifiedDiff(liveShown, wantShown, label)
	hidden := wantShown != wantText || liveShown != liveTextClean
	if status == "changed" && added == 0 && removed == 0 {
		status = "unchanged"
		if hidden {
			status = "unchanged_outside_masked_values"
		}
	}
	truncated := false
	if len(diff) > diffTextCap {
		diff = diff[:diffTextCap] + fmt.Sprintf(truncatedMarker, diffTextCap)
		truncated = true
	}
	out := map[string]interface{}{
		"status":        status,
		"kind":          kind,
		"apiVersion":    apiVersion,
		"name":          name,
		"namespace":     namespace,
		"lines_added":   added,
		"lines_removed": removed,
		"diff":          diff,
		"note":          "Server dry run against the live object; nothing was applied. Server defaults and admission mutations are included.",
	}
	if truncated {
		out["truncated"] = true
	}
	if status == "unchanged" {
		out["hint"] = "Applying this manifest would change nothing (ignoring server-owned fields and status)."
	}
	if status == "unchanged_outside_masked_values" {
		var places maskedPlaces
		places.add(wantShown)
		places.add(liveShown)
		out["masked_keys"] = places.names()
		out["hint"] = "Nothing differs outside the masked values, which are not compared: do not say this manifest changes nothing; " +
			"masked_keys names the keys that hold them."
	}
	if notCompared != nil {
		keys := "none here"
		if len(notCompared) > 0 {
			keys = strings.Join(notCompared, ", ")
		}
		out["values_not_compared"] = "Without resource.secret.reveal this Secret's values are not compared, as on the screens. Each key the manifest gives that the live Secret holds shows as a change whether its value differs or not: " +
			keys + ". Keys added and taken out are named without their values."
	}
	if found := placeholdersInWrite(args); len(found) > 0 {
		out["placeholders"] = found
		out["hint"] = "This manifest holds what the assistant reads in place of a value, so the diff compares those letters and not the value behind them. A write holding them is refused. To change other fields, call k8s_patch_resource with those fields only."
	}
	return marshalJSON(out)
}

// secretNotCompared stands for a value the caller may not reveal, which a right guess and a wrong one would otherwise tell apart.
const secretNotCompared = "<REDACTED:secret:not compared>"

// hideSecretValues keeps a Secret's preview to which keys would change: its keys may have any name, so the rules on
// names would not find them. For one who may reveal the values they are compared here and leave as placeholders that
// differ only if the values do. For anyone else nothing is compared, as the Helm preview's changed_masked: a key the
// manifest names (named, nil when the manifest could not be read) and the live Secret holds is a change, and those keys
// are returned, sorted (an empty list for a Secret with none, nil when the values were compared or it is no Secret).
func hideSecretValues(want, live map[string]interface{}, compare bool, named map[string]bool) []string {
	if kind, _ := want["kind"].(string); kind != "Secret" {
		return nil
	}
	if !compare {
		notCompared := []string{}
		for _, field := range []string{"data", "stringData"} {
			after, _ := want[field].(map[string]interface{})
			before, _ := live[field].(map[string]interface{})
			for k := range after {
				if _, both := before[k]; both && (named == nil || named[k]) {
					after[k] = secretNotCompared
					notCompared = append(notCompared, k)
					continue
				}
				after[k] = "<REDACTED:secret>"
			}
			for k := range before {
				before[k] = "<REDACTED:secret>"
			}
		}
		sort.Strings(notCompared)
		return notCompared
	}
	for _, field := range []string{"data", "stringData"} {
		after, _ := want[field].(map[string]interface{})
		before, _ := live[field].(map[string]interface{})
		for k, value := range after {
			old, both := before[k]
			switch {
			case !both || reflect.DeepEqual(old, value):
				after[k] = "<REDACTED:secret>"
			default:
				after[k] = "<REDACTED:secret:new value>"
				before[k] = "<REDACTED:secret:old value>"
			}
		}
		for k, value := range before {
			if s, _ := value.(string); !strings.HasPrefix(s, "<REDACTED:secret:") {
				before[k] = "<REDACTED:secret>"
			}
		}
	}
	return nil
}

// manifestSecretKeys is the keys a manifest of one object gives under data and stringData, nil when it cannot be read.
func manifestSecretKeys(manifest string) map[string]bool {
	var object map[string]interface{}
	if err := utilyaml.NewYAMLOrJSONDecoder(strings.NewReader(manifest), 4096).Decode(&object); err != nil {
		return nil
	}
	keys := map[string]bool{}
	for _, field := range []string{"data", "stringData"} {
		values, _ := object[field].(map[string]interface{})
		for k := range values {
			keys[k] = true
		}
	}
	return keys
}

// qualifiedType renders the type for kubectl get: the bare kind for the core
// group, Kind.group otherwise (kubectl reads the segments after the type as
// the group, so a CRD kind cannot be confused with a built-in one).
func qualifiedType(kind, apiVersion string) string {
	if i := strings.Index(apiVersion, "/"); i >= 0 {
		return kind + "." + apiVersion[:i]
	}
	return kind
}

func dropPath(obj map[string]interface{}, path []string) {
	if obj == nil || len(path) == 0 {
		return
	}
	if len(path) == 1 {
		delete(obj, path[0])
		return
	}
	next, ok := obj[path[0]].(map[string]interface{})
	if !ok {
		return
	}
	dropPath(next, path[1:])
	if len(next) == 0 {
		delete(obj, path[0])
	}
}

func prettyJSON(v interface{}) string {
	raw, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return ""
	}
	return string(raw)
}

// unifiedDiff is a line diff (LCS) with a unified header and 3 lines of
// context; it returns the text and the added/removed counts. Very long
// inputs fall back to a whole-file replacement to keep the work bounded.
func unifiedDiff(a, b, label string) (string, int, int) {
	al := splitLines(a)
	bl := splitLines(b)
	var ops []diffOp
	if len(al) > diffLinesCap || len(bl) > diffLinesCap {
		for _, l := range al {
			ops = append(ops, diffOp{'-', l})
		}
		for _, l := range bl {
			ops = append(ops, diffOp{'+', l})
		}
	} else {
		ops = lcsOps(al, bl)
	}
	added, removed := 0, 0
	for _, op := range ops {
		switch op.kind {
		case '+':
			added++
		case '-':
			removed++
		}
	}
	if added == 0 && removed == 0 {
		return "", 0, 0
	}
	var sb strings.Builder
	sb.WriteString("--- live " + label + "\n+++ after apply " + label + "\n")
	// Hunks: runs of changes with up to 3 context lines around them.
	const ctxLines = 3
	i := 0
	for i < len(ops) {
		if ops[i].kind == ' ' {
			i++
			continue
		}
		start := i - ctxLines
		if start < 0 {
			start = 0
		}
		end := i
		for end < len(ops) {
			if ops[end].kind != ' ' {
				end++
				continue
			}
			// a context run: does another change follow within 2*ctx lines?
			j := end
			for j < len(ops) && ops[j].kind == ' ' && j-end < 2*ctxLines {
				j++
			}
			if j < len(ops) && ops[j].kind != ' ' {
				end = j
				continue
			}
			break
		}
		stop := end + ctxLines
		if stop > len(ops) {
			stop = len(ops)
		}
		sb.WriteString("@@\n")
		for _, op := range ops[start:stop] {
			sb.WriteByte(op.kind)
			sb.WriteString(op.text)
			sb.WriteByte('\n')
		}
		i = stop
	}
	return sb.String(), added, removed
}

type diffOp struct {
	kind byte
	text string
}

func splitLines(s string) []string {
	if s == "" {
		return nil
	}
	return strings.Split(strings.TrimRight(s, "\n"), "\n")
}

// lcsOps is the classic dynamic-programming line diff.
func lcsOps(a, b []string) []diffOp {
	n, m := len(a), len(b)
	dp := make([][]int, n+1)
	for i := range dp {
		dp[i] = make([]int, m+1)
	}
	for i := n - 1; i >= 0; i-- {
		for j := m - 1; j >= 0; j-- {
			if a[i] == b[j] {
				dp[i][j] = dp[i+1][j+1] + 1
			} else if dp[i+1][j] >= dp[i][j+1] {
				dp[i][j] = dp[i+1][j]
			} else {
				dp[i][j] = dp[i][j+1]
			}
		}
	}
	ops := make([]diffOp, 0, n+m)
	i, j := 0, 0
	for i < n && j < m {
		switch {
		case a[i] == b[j]:
			ops = append(ops, diffOp{' ', a[i]})
			i++
			j++
		case dp[i+1][j] >= dp[i][j+1]:
			ops = append(ops, diffOp{'-', a[i]})
			i++
		default:
			ops = append(ops, diffOp{'+', b[j]})
			j++
		}
	}
	for ; i < n; i++ {
		ops = append(ops, diffOp{'-', a[i]})
	}
	for ; j < m; j++ {
		ops = append(ops, diffOp{'+', b[j]})
	}
	return ops
}

// exitCode reads the process exit status out of a kubectl error, if any.
func exitCode(err error) int {
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		return ee.ExitCode()
	}
	return -1
}
