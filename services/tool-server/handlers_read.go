// Read tool handler 모음. main.go 에서 추출 (Phase 3.6.f).
//
// 11개 read 도구: get_resources / get_resource_yaml / describe / pod_logs /
// get_events / get_available_api_resources / get_cluster_configuration /
// get_cluster_overview / get_node_metrics / get_pod_metrics /
// check_service_connectivity. 모두 args 파서 + runKubectl + parse 헬퍼만 사용.
// find_resource / explain 은 handlers_find.go; kubectl 실패를 모델이 쓸 수 있는
// 결과(not_found·unknown_kind·unavailable…)로 바꾸는 쪽은 notfound.go.

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// maxLogTailLines caps a pod-logs tool call; the output is also capped in
// bytes by runKubectlKeepingEnd (TOOL_OUTPUT_MAX_BYTES).
const maxLogTailLines = 2000

const (
	overviewAlternative = "Use k8s_count for one kind."
	logsCutNotice       = "… [older lines cut by tool-server: this read is larger than %d bytes and the newest lines follow; narrow it with since, tail_lines, grep or container]\n"
)

// How Secrets are read is in secret_read.go.

// kubectlType is a resource type as kubectl knows it: it takes "pvc" and "pv" but not their plurals, which the chat's
// prompt names.
func kubectlType(t string) string {
	switch strings.ToLower(t) {
	case "pvcs":
		return "pvc"
	case "pvs":
		return "pv"
	}
	return t
}

func handleGetResources(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	out, err := handleGetResourcesOne(ctx, args, headers)
	if err != nil {
		return out, err
	}
	return withKindNote(ctx, headers, kubectlType(argString(args, "resource_type", "")), out), nil
}

func handleGetResourcesOne(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	resourceType := kubectlType(argString(args, "resource_type", ""))
	if resourceType == "" {
		return "", wrapBadRequest("resource_type parameter is required")
	}
	resourceName := argString(args, "resource_name", "")
	namespace := argString(args, "namespace", "")
	allNamespaces := argBool(args, "all_namespaces")
	output := argString(args, "output", "wide")

	cmdArgs := []string{"get", resourceType}
	if resourceName != "" {
		cmdArgs = append(cmdArgs, resourceName)
	}

	if allNamespaces {
		cmdArgs = append(cmdArgs, "--all-namespaces")
	} else if namespace != "" {
		cmdArgs = append(cmdArgs, "-n", namespace)
	}

	if outputExpression(output) {
		if out, stop, err := refuseSecretExpression(ctx, headers, resourceType, resourceName, namespace, cmdArgs); stop {
			return out, err
		}
	}

	if isPodsKind(resourceType) && resourceName == "" {
		ns := namespace
		if allNamespaces {
			ns = ""
		}
		if out, ok, err := podsList(ctx, headers, ns, argInt(args, "offset", 0)); ok {
			return out, err
		}
	}

	if resourceName == "" && !isPodsKind(resourceType) {
		scope := namespace
		switch {
		case allNamespaces:
			scope = "all namespaces"
		case scope == "":
			scope = "default"
		}
		if size, ok, err := listSize(ctx, headers, resourceType, namespace, allNamespaces, "", ""); err == nil && ok && size.tooMany() {
			return listTooLarge(resourceType, scope, size)
		}
	}

	if output != "" {
		cmdArgs = append(cmdArgs, "-o", output)
	} else {
		cmdArgs = append(cmdArgs, "-o", "json")
	}

	run := ctx
	if outputExpression(output) {
		run = withComputedOutput(ctx)
		cmdArgs = append(cmdArgs, computedChunk)
	}
	out, err := runComputed(run, headers, cmdArgs...)
	if err != nil {
		return explainFailure(ctx, headers, err, resourceType, resourceName, namespace)
	}
	if outputExpression(output) && strings.TrimSpace(out) == "" && readsMaskedValues(ctx, output) {
		return "# " + maskedValuesNote, nil
	}
	if output == "wide" {
		out = maskColumns(ctx, out)
	}
	// an expression prints nothing for an unset field as well
	if (resultDetails() || (pastHints() && isEventsKind(resourceType))) && resourceName == "" && !outputExpression(output) {
		out = withListReason(out, listEmpty(resourceType, namespace, allNamespaces))
	}
	// chat asks for every namespace when none is given; a caller that does not (MCP) got the default one's list only
	if resourceName == "" && namespace == "" && !allNamespaces {
		out = withDefaultNamespaceNote(out, outputExpression(output))
	}
	return stripCutSecret(ctx, out, resourceType), nil
}

// stripCutSecret: a Secret the output cap cut may end before the line that says it is one, which handleCall's masking
// goes by.
func stripCutSecret(ctx context.Context, out, resourceType string) string {
	if outputCut(out) && namesSecrets(resourceType) {
		var n int
		out, n = redact.StripSecretText(out)
		countReadMasks(ctx, n)
	}
	return out
}

func handleGetResourceYAML(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	out, err := handleGetResourceYAMLOne(ctx, args, headers)
	if err != nil {
		return out, err
	}
	return withKindNote(ctx, headers, kubectlType(argString(args, "resource_type", "")), out), nil
}

func handleGetResourceYAMLOne(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	resourceType := argString(args, "resource_type", "")
	resourceName := argString(args, "resource_name", "")
	if resourceType == "" || resourceName == "" {
		return "", wrapBadRequest("resource_type and resource_name are required")
	}

	namespace := argString(args, "namespace", "")
	cmdArgs := []string{"get", resourceType, resourceName, "-o", "yaml"}
	if namespace != "" {
		cmdArgs = append(cmdArgs, "-n", namespace)
	}

	out, err := runKubectl(ctx, headers, cmdArgs...)
	if err != nil {
		return explainFailure(ctx, headers, err, resourceType, resourceName, namespace)
	}
	if yamlSpecFirst() {
		out = specFirst(out, resourceType)
	}
	return stripCutSecret(ctx, out, resourceType), nil
}

func handleDescribeResource(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	out, err := handleDescribeResourceOne(ctx, args, headers)
	if err != nil {
		return out, err
	}
	return withKindNote(ctx, headers, kubectlType(argString(args, "resource_type", "")), out), nil
}

func handleDescribeResourceOne(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	resourceType := argString(args, "resource_type", "")
	resourceName := argString(args, "resource_name", "")
	if resourceType == "" || resourceName == "" {
		return "", wrapBadRequest("resource_type and resource_name are required")
	}

	namespace := argString(args, "namespace", "")

	// describe prints a value under a name of its own (a custom resource's apiToken as "API Token"), which the answer's
	// masking does not know: kubectl reads the masked object. Not a Secret, of which describe prints sizes alone and whose
	// masked values it could not decode, so kinds named together with Secrets are each described by itself; and not
	// without the proxy, where the answer's masking is all there is.
	kinds := []string{resourceType}
	if namesSecrets(resourceType) && !kubectlProxyOff {
		kinds = strings.Split(resourceType, ",")
	}
	var described []string
	for _, kind := range kinds {
		cmdArgs := []string{"describe", kind, resourceName}
		if namespace != "" {
			cmdArgs = append(cmdArgs, "-n", namespace)
		}
		run := ctx
		if !namesSecrets(kind) && !kubectlProxyOff {
			run = withComputedOutput(ctx)
			cmdArgs = append(cmdArgs, computedChunk)
		}
		out, err := runComputed(run, headers, cmdArgs...)
		if err != nil {
			return explainFailure(ctx, headers, err, kind, resourceName, namespace)
		}
		if others := describedInstead(out, resourceName); others != nil {
			return notTheNamed(kind, resourceName, namespace, others)
		}
		described = append(described, out)
	}
	out := strings.Join(described, "\n\n")
	if resultDetails() || pastHints() {
		out = withEventsReason(out, namespace)
	}
	if serviceKnowledge() {
		// a marker the describe itself holds, in an annotation say, does not close as the line's does
		out = serviceContextLine(ctx, headers, resourceType, resourceName, namespace) +
			strings.ReplaceAll(out, "SERVICE_CONTEXT>>>", "SERVICE_CONTEXT>>")
	}
	return out, nil
}

// describedSimilar: as many candidates as similarNames gives.
const describedSimilar = 10

// describedInstead reads what kubectl describe did for a name that no object has: it describes every object whose name
// starts with it, under that object's "Name:" line. nil when the answer is the object asked for.
func describedInstead(out, name string) []map[string]string {
	var others []map[string]string
	var last map[string]string
	for _, line := range strings.Split(out, "\n") {
		key, value, ok := strings.Cut(line, ":")
		value = strings.TrimSpace(value)
		switch {
		case ok && key == "Name" && others == nil:
			// the first object's name says which of the two this answer is
			if value == name || !strings.HasPrefix(value, name) {
				return nil
			}
			last = map[string]string{"name": value}
			others = append(others, last)
		case ok && key == "Name" && strings.HasPrefix(value, name):
			last = map[string]string{"name": value}
			others = append(others, last)
		case ok && key == "Namespace" && last != nil:
			last["namespace"] = value
		}
	}
	return others
}

// notTheNamed answers a describe of a name no object has, with the objects kubectl described as candidates only.
func notTheNamed(kind, name, namespace string, others []map[string]string) (string, error) {
	if len(others) > describedSimilar {
		others = others[:describedSimilar]
	}
	result := map[string]interface{}{
		"status": "not_found", "kind": kind, "name": name, "namespace": namespace,
		"similar": others, "hint": notFoundHint(kind, others),
	}
	if namespace == "" && typeScope(kind) == scopeNamespaced {
		result["namespace"], result["note"] = "default", defaultOnlyNote
	}
	return marshalJSON(result)
}

func handleGetPodLogs(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	podName := argString(args, "pod_name", "")
	if podName == "" {
		return "", wrapBadRequest("pod_name parameter is required")
	}
	if logReadWhole() { // pod_log_whole.go; the tail read below answers what it leaves
		if answer, ok := readWholeLog(ctx, args, headers); ok {
			return answer, nil
		}
	}

	namespace := argString(args, "namespace", "default")
	container := argString(args, "container", "")
	// tail_lines is clamped to [1, maxLogTailLines]: a non-positive value
	// would mean "the whole log" and the model-supplied number is untrusted.
	tailLines := argInt(args, "tail_lines", 50)
	if tailLines <= 0 {
		tailLines = 50
	}
	if tailLines > maxLogTailLines {
		tailLines = maxLogTailLines
	}

	previous := argBool(args, "previous")
	since := argString(args, "since", "")
	allContainers := argBool(args, "all_containers")
	grep := strings.TrimSpace(argString(args, "grep", ""))

	cmdArgs := []string{"logs", podName, "-n", namespace}
	if allContainers {
		cmdArgs = append(cmdArgs, "--all-containers=true", "--prefix")
	} else if container != "" {
		cmdArgs = append(cmdArgs, "-c", container)
	}
	if previous {
		cmdArgs = append(cmdArgs, "--previous")
	}
	if since != "" {
		cmdArgs = append(cmdArgs, "--since="+since)
	}
	// A filter scans the whole tail window and keeps tail_lines matches.
	scan := tailLines
	if grep != "" {
		scan = maxLogTailLines
	}
	// No --limit-bytes: it stops the window that many bytes after its start, so the newest lines would go first.
	cmdArgs = append(cmdArgs, "--tail", fmt.Sprintf("%d", scan))

	logs := podLogRead{pod: podName, namespace: namespace, container: container, since: since, previous: previous, allContainers: allContainers}
	if err := logs.read(ctx, headers, cmdArgs); err != nil {
		if ctx.Err() != nil { // kubectl was stopped: what it printed last is of a log
			return "", err
		}
		if answer, ok := failureResult(ctx, headers, logFailure(err), "pods", podName, namespace); ok {
			return answer, nil
		}
		return "", err
	}
	if answer, ok, err := logs.withoutALine(ctx, headers); ok {
		return answer, err
	}
	out := logs.out
	source := logSource(podName, namespace, container, allContainers, previous)
	if out == "" && (resultDetails() || pastHints()) {
		out = logEmpty(scan, since, previous, allContainers)
		if pastHints() {
			out += logHeldLine(ctx, headers, source, since)
		}
		return out, nil
	}
	out = maskKeyFragments(ctx, out) // a read that starts inside a key's block has one mark of it, or none
	if grep != "" {
		// masked before lines are picked: a key's block is masked whole, and the pattern cannot ask what a value is
		read := maskReadText(ctx, out)
		out = grepLines(read, grep, tailLines)
		// the header alone
		if !strings.Contains(out, "\n") {
			out += hiddenSearchNote(grep, redactOpts) + hiddenLinesNote(hiddenLines(read), false)
			if resultDetails() {
				out += logNoMatch(since, previous, allContainers)
			}
			if pastHints() && !logs.cut {
				out += logSearchedLine(ctx, headers, source, since)
			}
		}
	} else {
		out = logs.said + out
	}
	if len(logs.past) > 0 { // last, where the model's cut of a long log keeps it
		out = strings.TrimSuffix(out, "\n") + "\n# " + logs.noLogOfPast() + "\n"
	}
	if logs.cut {
		return fmt.Sprintf(logsCutNotice, outputMaxBytes) + out, nil
	}
	return out, nil
}

// hiddenSearchNote follows a search without a match when the text searched for is itself something the lines are masked
// of before they are searched. It is read from the search text alone, never from the log.
func hiddenSearchNote(needle string, opts redact.Options) string {
	if masked, _ := redact.Text(needle, opts); masked == needle {
		return ""
	}
	return "\n# The text searched for is a value Kubeast hides in logs, so this search cannot find it: no match says nothing about whether the log holds it."
}

// hiddenLines counts the lines of a masked text that hold a value Kubeast hides.
func hiddenLines(masked string) (n int) {
	for _, line := range strings.Split(masked, "\n") {
		if strings.Contains(line, "<REDACTED:") {
			n++
		}
	}
	return n
}

// hiddenLinesNote follows a search without a match. It is the same whatever was searched for, so it tells nothing of a
// hidden value. more: the count stopped at n.
func hiddenLinesNote(n int, more bool) string {
	count := strconv.Itoa(n)
	switch {
	case n == 0:
		return ""
	case n == 1:
		return "\n# 1 of the lines read holds a value Kubeast hides (<REDACTED:…>). The rest of that line was searched; only a hidden value itself cannot be found."
	case more:
		count = "At least " + count
	}
	return fmt.Sprintf("\n# %s of the lines read hold a value Kubeast hides (<REDACTED:…>). The rest of those lines was searched; only a hidden value itself cannot be found.", count)
}

// grepLines keeps the last limit lines containing pattern (case-insensitive
// substring) and says how many of the scanned lines matched.
func grepLines(text, pattern string, limit int) string {
	needle := strings.ToLower(pattern)
	lines := strings.Split(strings.TrimRight(text, "\n"), "\n")
	if text == "" {
		lines = nil
	}
	var hits []string
	for _, line := range lines {
		if strings.Contains(strings.ToLower(line), needle) {
			hits = append(hits, line)
		}
	}
	total := len(hits)
	if len(hits) > limit {
		hits = hits[len(hits)-limit:]
	}
	header := fmt.Sprintf("# grep %q: %d of %d lines matched", pattern, total, len(lines))
	if total > limit {
		header += fmt.Sprintf(", showing the last %d", limit)
	}
	if total == 0 {
		return header
	}
	return header + "\n" + strings.Join(hits, "\n")
}

func handleGetEvents(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	namespace := argString(args, "namespace", "")
	allNamespaces := argBool(args, "all_namespaces")

	var selectors []string
	if fs := strings.TrimSpace(argString(args, "field_selector", "")); fs != "" {
		if err := checkEventSelector(fs); err != nil {
			return "", err
		}
		selectors = append(selectors, fs)
	}
	if kind := argString(args, "kind", ""); kind != "" {
		selectors = append(selectors, "involvedObject.kind="+eventKindName(kind))
	}
	if name := argString(args, "name", ""); name != "" {
		selectors = append(selectors, "involvedObject.name="+name)
	}

	// k8s-service reads the events a page at a time and keeps the newest: kubectl would hold every event it lists
	// (a namespace of 76 000 events took tool-server past 256 Mi).
	q := url.Values{"with_total": {"1"}}
	if namespace != "" && !allNamespaces {
		q.Set("namespace", namespace)
	}
	if len(selectors) > 0 {
		q.Set("field_selector", strings.Join(selectors, ","))
	}
	limit := argInt(args, "limit", eventsLimitDefault)
	if limit <= 0 || limit > eventsLimitMax {
		limit = eventsLimitMax
	}
	q.Set("limit", strconv.Itoa(limit))
	status, body, err := k8sServiceGet(ctx, headers, "/events", q)
	if err != nil {
		return "", err
	}
	if status != http.StatusOK {
		out, ok, err := featureFailure("events", "", status, body)
		if ok {
			return out, nil
		}
		return "", err
	}
	var reply struct {
		Items []struct {
			Namespace      string `json:"namespace"`
			Type           string `json:"type"`
			Reason         string `json:"reason"`
			Message        string `json:"message"`
			Count          int    `json:"count"`
			FirstTimestamp string `json:"first_timestamp"`
			LastTimestamp  string `json:"last_timestamp"`
			InvolvedObject struct {
				Kind string `json:"kind"`
				Name string `json:"name"`
			} `json:"involved_object"`
		} `json:"items"`
		Total int `json:"total"`
	}
	if err := json.Unmarshal(body, &reply); err != nil {
		return "", fmt.Errorf("events: unreadable reply: %w", err)
	}
	events := make([]map[string]interface{}, 0, len(reply.Items))
	for _, ev := range reply.Items {
		events = append(events, map[string]interface{}{
			"type": ev.Type, "reason": ev.Reason, "message": ev.Message, "namespace": ev.Namespace,
			"object":          map[string]interface{}{"kind": ev.InvolvedObject.Kind, "name": ev.InvolvedObject.Name},
			"first_timestamp": ev.FirstTimestamp, "last_timestamp": ev.LastTimestamp, "count": ev.Count,
		})
	}
	if reply.Total > len(events) {
		return marshalJSON(map[string]interface{}{
			"events": events, "total": reply.Total, "shown": len(events),
			"note": fmt.Sprintf("the newest %d of %d events, newest first; narrow with kind and name, or field_selector type=Warning", len(events), reply.Total),
		})
	}
	if len(events) == 0 && (resultDetails() || pastHints()) {
		return marshalJSON(map[string]interface{}{"events": events, "empty_reason": eventsEmpty(q.Get("namespace"), len(selectors) > 0)})
	}
	if pastHints() && onlyPolicyViolations(events) {
		// in front of the events, which the model may read cut
		return marshalOrdered(map[string]interface{}{"events": events, "past_hint": policyEventsHint(q.Get("namespace"), len(selectors) > 0)},
			[]string{"past_hint"}, []string{"events"})
	}
	return marshalJSON(events)
}

// eventsLimitDefault, eventsLimitMax: the newest events k8s_get_events lists.
const (
	eventsLimitDefault = 200
	eventsLimitMax     = 1000
)

// eventKindName turns what the model wrote (pods, deployment, Pod) into the
// involvedObject.kind the API stores (Pod, Deployment).
func eventKindName(kind string) string {
	known := map[string]string{
		"pod": "Pod", "deployment": "Deployment", "replicaset": "ReplicaSet", "statefulset": "StatefulSet",
		"daemonset": "DaemonSet", "job": "Job", "cronjob": "CronJob", "service": "Service", "node": "Node",
		"ingress": "Ingress", "configmap": "ConfigMap", "secret": "Secret", "namespace": "Namespace",
		"persistentvolumeclaim": "PersistentVolumeClaim", "pvc": "PersistentVolumeClaim",
		"persistentvolume": "PersistentVolume", "pv": "PersistentVolume",
		"horizontalpodautoscaler": "HorizontalPodAutoscaler", "hpa": "HorizontalPodAutoscaler",
		"endpointslice": "EndpointSlice", "poddisruptionbudget": "PodDisruptionBudget", "pdb": "PodDisruptionBudget",
	}
	lower := strings.ToLower(kind)
	for _, candidate := range []string{lower, strings.TrimSuffix(lower, "s"), strings.TrimSuffix(lower, "es")} {
		if v, ok := known[candidate]; ok {
			return v
		}
	}
	return kind
}

func handleGetAvailableAPIResources(ctx context.Context, _ map[string]interface{}, headers http.Header) (string, error) {
	output, err := runKubectl(ctx, headers, "api-resources")
	if err != nil {
		return "", err
	}
	resources := parseAPIResources(output)
	return marshalJSON(resources)
}

func handleGetClusterConfiguration(ctx context.Context, _ map[string]interface{}, headers http.Header) (string, error) {
	return runKubectl(ctx, headers, "config", "view", "-o", "json")
}

// handleGetClusterOverview answers what the dashboard's cards read, as the caller, so a kind it may not list and a limited grant read the same.
func handleGetClusterOverview(ctx context.Context, _ map[string]interface{}, headers http.Header) (string, error) {
	status, body, err := k8sServiceGet(ctx, headers, "/overview", nil)
	if err != nil {
		return "", err
	}
	reply, out, err := featureReply("overview", overviewAlternative, status, body)
	if err != nil || out != "" {
		return out, err
	}
	if scoped, _ := reply["scoped"].(bool); scoped {
		markNotCounted(ctx, reply)
	}
	return marshalJSON(reply)
}

// markNotCounted says what the dashboard's "—" says: the route's 0 for these kinds of a limited grant means not counted.
func markNotCounted(ctx context.Context, reply map[string]interface{}) {
	reply["total_pvs"], reply["node_count"] = nil, nil
	reply["not_counted"] = []string{"persistentvolumes", "nodes"}
	reply["namespaces"] = scopedNamespaces(ctx)
}

func handleGetNodeMetrics(ctx context.Context, _ map[string]interface{}, headers http.Header) (string, error) {
	output, err := runKubectl(ctx, headers, "top", "nodes", "--no-headers")
	if err != nil {
		return explainFailure(ctx, headers, err, "", "", "")
	}
	return nodeMetricsAnswer(ctx, headers, parseTopNodes(output))
}

func handleGetPodMetrics(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	namespace := argString(args, "namespace", "")
	cmdArgs := []string{"top", "pods", "--no-headers"}
	allNamespaces := true
	if namespace != "" {
		cmdArgs = append(cmdArgs, "-n", namespace)
		allNamespaces = false
	} else {
		cmdArgs = append(cmdArgs, "--all-namespaces")
	}
	output, err := runKubectl(ctx, headers, cmdArgs...)
	if err != nil {
		return explainFailure(ctx, headers, err, "", "", namespace)
	}
	if resultDetails() && noneInTable(output) {
		reason := podMetricsEmptyReason
		if namespace != "" {
			reason += noSuchNamespaceReason
		}
		return marshalJSON(map[string]interface{}{"pods": []map[string]interface{}{}, "empty_reason": reason})
	}
	// a table over the output limit: the Pods after the cut are not in it, and its last line may be a part
	if at := strings.Index(output, truncatedMarkerLead); at >= 0 {
		return marshalJSON(map[string]interface{}{
			"pods": parseTopPods(output[:strings.LastIndexByte(output[:at], '\n')+1], allNamespaces), "truncated": true,
			"hint": "The usage table was cut at the output limit: do not total, rank or say a Pod is missing from it. Ask for one namespace.",
		})
	}
	metrics := parseTopPods(output, allNamespaces)
	return marshalJSON(metrics)
}

// endpointsNotRead are the counts of a Service whose endpoints could not be read.
func endpointsNotRead() map[string]interface{} {
	return map[string]interface{}{"ready": nil, "not_ready": nil, "total": nil}
}

func handleCheckServiceConnectivity(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	serviceName := argString(args, "service_name", "")
	if serviceName == "" {
		serviceName = argString(args, "name", "")
	}
	if serviceName == "" {
		serviceName = argString(args, "service", "")
	}
	if serviceName == "" {
		return "", wrapBadRequest("service_name parameter is required")
	}

	namespace := argString(args, "namespace", "")
	if namespace == "" {
		return "", wrapBadRequest("namespace parameter is required")
	}
	requestedPort := argString(args, "port", "")

	svcOutput, err := runKubectl(ctx, headers, "get", "svc", serviceName, "-n", namespace, "-o", "json")
	if err != nil {
		f, known := classifyKubectlFailure(err)
		// what was not read is null: it is not counted, not zero
		result := map[string]interface{}{
			"namespace":  namespace,
			"service":    serviceName,
			"type":       "",
			"ports":      nil,
			"port_check": map[string]interface{}{},
			"endpoints":  endpointsNotRead(),
			"status":     "Unknown",
			"error":      err.Error(),
		}
		if requestedPort != "" {
			result["port_check"] = map[string]interface{}{"requested": requestedPort}
		}
		switch {
		case known && f.Status == "not_found":
			result["status"] = "NotFound"
			result["ports"] = []map[string]interface{}{}
			result["endpoints"] = map[string]interface{}{"ready": 0, "not_ready": 0, "total": 0}
			setNamespaceExists(ctx, headers, result, namespace)
			candidates, scope, truncated, unread := listNames(ctx, headers, "services", scopedNamespaces(ctx), "")
			result["similar"] = similarNames(serviceName, candidates)
			setSearched(result, scope, truncated, unread)
		case known && f.Status == "forbidden":
			result["status"] = "Forbidden"
		}
		return marshalJSON(result)
	}
	serviceInfo, ports := parseServiceInfo(svcOutput)

	slicesOutput, err := runKubectl(ctx, headers, "get", "endpointslices", "-n", namespace, "-l", "kubernetes.io/service-name="+serviceName, "-o", "json")
	readyCount := 0
	notReadyCount := 0
	if err == nil {
		readyCount, notReadyCount, err = parseEndpointSlices(slicesOutput)
	}

	portCheck := map[string]interface{}{}
	if requestedPort != "" {
		portCheck["requested"] = requestedPort
		if matched := findMatchingPort(ports, requestedPort); matched != nil {
			portCheck["matched"] = matched
		}
	}

	status := "NotReady"
	if readyCount > 0 {
		status = "Ready"
	}

	result := map[string]interface{}{
		"namespace":  namespace,
		"service":    serviceName,
		"type":       serviceInfo.Type,
		"ports":      ports,
		"port_check": portCheck,
		"endpoints": map[string]interface{}{
			"ready":     readyCount,
			"not_ready": notReadyCount,
			"total":     readyCount + notReadyCount,
		},
		"status": status,
	}
	switch {
	case err != nil:
		result["endpoints"] = endpointsNotRead()
		result["endpoints_error"] = strings.TrimPrefix(err.Error(), "kubectl failed: ")
		result["status"] = "Unknown"
	case readyCount+notReadyCount == 0:
		addDetails(result, "", "", endpointsNoneReason)
	}
	if causeDiscovery() {
		result["path"] = servicePath(ctx, headers, namespace, svcOutput, requestedPort, readyCount, err == nil)
	}

	return marshalJSON(result)
}
