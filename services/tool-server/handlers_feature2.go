// More Kubeast features as read tools, on the k8s-service call path of
// handlers_feature.go: the hygiene report (Admin), policy reports, Helm
// releases read-only, cost and optimization, can-i and the resource graph.
// k8s-service keeps its own permission checks, redaction and audit rows.

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	rowsCap             = 200
	helmTextCap         = 64 << 10
	helmValuesCap       = 32 << 10
	graphNodesCap       = 200
	graphEdgesCap       = 400
	graphGroupMembers   = 5
	graphCallsCap       = 40 // of k8s-service's 100: the busiest calls fit the model's cut with the objects
	hygieneFindCap      = 200
	policyRowsCap       = 200
	netpolChecksCap     = 40
	netflowsGroupsCap   = 50
	netflowsFlowsCap    = 20
	netflowsAlternative = "No Hubble Relay is configured for this cluster (features.networkFlows). Use network_policy_check to see what NetworkPolicy allows, and metrics_query for drop counters (hubble_drop_total) if Hubble metrics are scraped."
	nfmRowsCap          = 50
	nfmAlternative      = "No Network Flow Monitor monitor is configured for this cluster (features.networkFlowMonitor). Use network_flows where the cluster has a Hubble Relay or Calico's Whisker, and network_drops for drop counts."
	costDefaultWin      = "24h"
	helmDefaultSect     = "values"
	policyDefaultTop    = "summary"
)

// k8sServicePost is k8sServiceGet with a JSON body (the Helm diff).
func k8sServicePost(ctx context.Context, headers http.Header, path string, q url.Values, body interface{}) (int, []byte, error) {
	return k8sServiceWithBody(ctx, headers, http.MethodPost, path, q, body, "")
}

// k8sServiceSend presses a route that writes. The route's audit row keeps where it came from: a tool, not the window.
func k8sServiceSend(ctx context.Context, headers http.Header, method, path string, body interface{}) (int, []byte, error) {
	return k8sServiceWithBody(ctx, headers, method, path, nil, body, "kubeast-tool-server")
}

func k8sServiceWithBody(ctx context.Context, headers http.Header, method, path string, q url.Values, body interface{}, userAgent string) (int, []byte, error) {
	if q == nil {
		q = url.Values{}
	}
	q.Set("cluster", clusterIDFromCtx(ctx))
	raw, err := json.Marshal(body)
	if err != nil {
		return 0, nil, err
	}
	req, err := http.NewRequestWithContext(ctx, method, k8sServiceURL+"/api/v1"+path+"?"+q.Encode(), bytes.NewReader(raw))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if userAgent != "" {
		req.Header.Set("User-Agent", userAgent)
	}
	if authorization := headers.Get("Authorization"); authorization != "" {
		req.Header.Set("Authorization", authorization)
		setMarkedHop(req, authorization)
	}
	resp, err := doTraced(featureHTTP, req)
	if err != nil {
		return 0, nil, serviceUnreached(path, err)
	}
	defer resp.Body.Close()
	out, err := io.ReadAll(io.LimitReader(resp.Body, featureBodyCap))
	if err != nil {
		return 0, nil, serviceReplyBroke(path, err)
	}
	return resp.StatusCode, out, nil
}

// featureReply decodes a 200 into a map; anything else goes through featureFailure.
func featureReply(feature, alternative string, status int, body []byte) (map[string]interface{}, string, error) {
	if status != http.StatusOK {
		out, ok, err := featureFailure(feature, alternative, status, body)
		if ok {
			return nil, out, nil
		}
		return nil, "", err
	}
	var reply map[string]interface{}
	if err := json.Unmarshal(body, &reply); err != nil {
		return nil, "", fmt.Errorf("%s: unreadable reply: %w", feature, err)
	}
	return reply, "", nil
}

// capList trims reply[key] to n items and records the cut.
func capList(reply map[string]interface{}, key string, n int) {
	items, ok := reply[key].([]interface{})
	if !ok {
		return
	}
	reply[key+"_total"] = len(items)
	if len(items) > n {
		reply[key] = items[:n]
		reply["truncated"] = true
	}
}

// handleHygiene returns the cluster hygiene report (resource.hygiene.scan on the cluster, or admin.hygiene.read; k8s-service asks).
func handleHygiene(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	status, body, err := k8sServiceGet(ctx, headers, "/hygiene", nil)
	if err != nil {
		return "", err
	}
	reply, out, err := featureReply("hygiene", "The cluster hygiene report is off (features.hygiene.enabled). Use issues for what is failing now and k8s_describe_resource for one object.", status, body)
	if err != nil || out != "" {
		return out, err
	}
	if report, ok := reply["report"].(map[string]interface{}); ok {
		cutHygieneReport(report, args)
		addHygieneNotReadNote(reply, report["counts"])
	}
	return marshalJSON(reply)
}

// cutHygieneReport applies the severity and check filters and the cap to a report's findings.
func cutHygieneReport(report map[string]interface{}, args map[string]interface{}) {
	severity := strings.ToLower(argString(args, "severity", ""))
	check := argString(args, "check", "")
	if findings, ok := report["findings"].([]interface{}); ok && (severity != "" || check != "") {
		kept := make([]interface{}, 0, len(findings))
		for _, f := range findings {
			m, _ := f.(map[string]interface{})
			if severity != "" && strings.ToLower(fmt.Sprint(m["severity"])) != severity {
				continue
			}
			if check != "" && fmt.Sprint(m["check"]) != check {
				continue
			}
			kept = append(kept, f)
		}
		report["findings"] = kept
		report["filter"] = map[string]string{"severity": severity, "check": check}
	}
	capList(report, "findings", hygieneFindCap)
	if counts, ok := report["counts"].(map[string]interface{}); ok {
		blankNotRead(counts)
	}
	checks, _ := report["checks"].([]interface{})
	for _, c := range checks {
		if m, ok := c.(map[string]interface{}); ok && m["not_read"] == true {
			for _, key := range []string{"findings", "exempt"} {
				if m[key] == float64(0) {
					m[key] = nil
				}
			}
		}
	}
}

// handlePolicyReports: the policy summary (per policy and namespace) or the
// filtered result rows of PolicyReport / ClusterPolicyReport.
func handlePolicyReports(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	view := argString(args, "view", policyDefaultTop)
	if view != "summary" && view != "results" {
		return "", wrapBadRequest("view is summary or results")
	}
	offset := max(argInt(args, "offset", 0), 0)
	q := url.Values{}
	if ns := argString(args, "namespace", ""); ns != "" {
		q.Set("namespace", ns)
	}
	path := "/policyreports/summary"
	if view == "results" {
		path = "/policyreports/results"
		for arg, param := range map[string]string{"policy": "policy", "policy_source": "source", "kind": "kind", "search": "search", "results": "result", "severities": "severity", "sort": "sort", "dir": "dir"} {
			if v := strings.TrimSpace(argString(args, arg, "")); v != "" {
				q.Set(param, v)
			}
		}
		limit := argInt(args, "limit", 100)
		if limit <= 0 || limit > policyRowsCap {
			limit = policyRowsCap
		}
		q.Set("limit", strconv.Itoa(limit))
		if offset > 0 {
			q.Set("offset", strconv.Itoa(offset))
		}
	}
	status, body, err := k8sServiceGet(ctx, headers, path, q)
	if err != nil {
		return "", err
	}
	alt := "No PolicyReport source (Kyverno, Trivy Operator …) on this cluster. Use issues and k8s_describe_resource instead."
	// ListIfServed answers an empty array when the CRD is not served.
	if status == http.StatusOK && bytes.HasPrefix(bytes.TrimSpace(body), []byte("[")) {
		return unavailableResult("policyReports", "the wgpolicyk8s.io PolicyReport API is not served by this cluster", alt)
	}
	reply, out, err := featureReply("policyReports", alt, status, body)
	if err != nil || out != "" {
		return out, err
	}
	reply["view"] = view
	if view == "results" {
		capList(reply, "rows", policyRowsCap)
		total, _ := reply["total"].(float64)
		if total == 0 {
			reply["hint"] = "No result matched. Widen the filter (results pass,fail,warn,error,skip; drop policy/kind) or check the namespace."
		}
		rows, _ := reply["rows"].([]interface{})
		if next := offset + len(rows); len(rows) > 0 && next < int(total) {
			reply["next_offset"] = next
		}
		// the counts first: a model's cut of a long answer keeps the start
		return marshalOrdered(reply, []string{"view", "total", "next_offset", "truncated", "cluster_reports_error", "rows_total", "scoped", "generated_at", "hint"}, []string{"rows"})
	}
	capList(reply, "policies", rowsCap)
	capList(reply, "namespaces", rowsCap)
	return marshalOrdered(reply, []string{"view", "totals", "reports", "truncated", "cluster_reports_error", "scoped", "generated_at", "policies_total", "namespaces_total"}, []string{"policies", "namespaces"})
}

var helmWhat = map[string]bool{"list": true, "get": true, "values": true, "manifest": true, "notes": true, "hooks": true, "history": true, "resources": true, "images": true, "diff": true, "revision": true}

// handleHelmRead reads Helm releases as the caller (resource.helm.read):
// list, one release, a section, history, resources, images, a revision's
// section, or the diff between two revisions. Never a write — no AI tool changes
// a release; that is the Helm screen's. It asks for the masked text, so a caller
// who may reveal the release on the screen does not reveal it to the model.
func handleHelmRead(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	what := argString(args, "what", "list")
	if !helmWhat[what] {
		return "", wrapBadRequest("what must be one of list, get, values, manifest, notes, hooks, history, resources, images, diff, revision")
	}
	namespace := argString(args, "namespace", "")
	release := argString(args, "release", "")
	alt := "Helm releases could not be read here. Use k8s_get_resources on the workloads instead."
	if what == "list" {
		q := url.Values{}
		if namespace != "" {
			q.Set("namespace", namespace)
		}
		if s := argString(args, "status", ""); s != "" {
			q.Set("status", s)
		}
		status, body, err := k8sServiceGet(ctx, headers, "/helm/releases", q)
		if err != nil {
			return "", err
		}
		reply, out, err := featureReply("helm", alt, status, body)
		if err != nil || out != "" {
			return out, err
		}
		capList(reply, "items", rowsCap)
		reply["namespace"] = namespaceOrAll(namespace)
		if total, _ := reply["items_total"].(int); total == 0 {
			reply["hint"] = "No Helm release in that scope. Workloads installed without Helm do not appear here; use k8s_get_resources."
		}
		return marshalJSON(reply)
	}
	if namespace == "" || release == "" {
		return "", wrapBadRequest("namespace and release are required for what=" + what)
	}
	base := "/helm/releases/" + url.PathEscape(namespace) + "/" + url.PathEscape(release)
	section := argString(args, "section", "")
	masked := func() url.Values { return url.Values{"masked": {"1"}} }
	var status int
	var body []byte
	var err error
	switch what {
	case "get":
		status, body, err = k8sServiceGet(ctx, headers, base, masked())
	case "values", "manifest", "notes", "hooks":
		status, body, err = k8sServiceGet(ctx, headers, base+"/"+what, masked())
	case "history", "resources", "images":
		status, body, err = k8sServiceGet(ctx, headers, base+"/"+what, nil)
	case "revision":
		rev := argInt(args, "revision", 0)
		if rev <= 0 {
			return "", wrapBadRequest("revision (a positive number) is required for what=revision")
		}
		if section == "" {
			section = helmDefaultSect
		}
		status, body, err = k8sServiceGet(ctx, headers, base+"/revisions/"+strconv.Itoa(rev)+"/"+section, masked())
	case "diff":
		from, to := argInt(args, "from", 0), argInt(args, "to", 0)
		if from <= 0 || to <= 0 {
			return "", wrapBadRequest("from and to (revision numbers) are required for what=diff")
		}
		if section == "" {
			section = "manifest"
		}
		status, body, err = k8sServicePost(ctx, headers, base+"/diff", masked(), map[string]interface{}{"from": from, "to": to, "section": section})
	}
	if err != nil {
		return "", err
	}
	reply, out, err := featureReply("helm", alt, status, body)
	if err != nil || out != "" {
		return out, err
	}
	reply["release"] = release
	reply["namespace"] = namespace
	switch what {
	case "get":
		// The manifest is its own section; values beyond the cap too.
		if _, ok := reply["manifest"]; ok {
			delete(reply, "manifest")
			reply["manifest_note"] = "omitted here — call what=manifest"
		}
		if raw, err := json.Marshal(reply["values"]); err == nil && len(raw) > helmValuesCap {
			delete(reply, "values")
			reply["values_note"] = fmt.Sprintf("values are %d bytes — call what=values", len(raw))
		}
	case "values", "manifest", "notes", "hooks", "revision", "diff":
		for _, key := range []string{"content", "diff"} {
			if text, ok := reply[key].(string); ok && len(text) > helmTextCap {
				whole := len(text) <= 4*helmTextCap
				if text = maskedHead(text, 4*helmTextCap, numbersOf(ctx)); whole && len(text) <= helmTextCap {
					reply[key] = text // masking alone brought it within the cap: nothing is cut
					continue
				}
				reply[key] = text[:min(len(text), helmTextCap)] + fmt.Sprintf(truncatedMarker, helmTextCap)
				reply["truncated"] = true
			}
		}
	case "history", "resources", "images":
		capList(reply, "items", rowsCap)
	}
	return marshalJSON(reply)
}

// handleCost: OpenCost allocation by namespace or controller for a window,
// narrowed to a namespace or the caller's granted namespaces.
// sumRows adds up the rows for each number of the route's totals, so a narrowed list and its totals agree.
func sumRows(rows []interface{}, totals interface{}) interface{} {
	route, ok := totals.(map[string]interface{})
	if !ok {
		return totals
	}
	summed := make(map[string]interface{}, len(route))
	for key := range route {
		sum := 0.0
		for _, r := range rows {
			row, _ := r.(map[string]interface{})
			value, _ := row[key].(float64)
			sum += value
		}
		summed[key] = sum
	}
	return summed
}

// costNotRead says what the cost read could not do, from the words of k8s-service's answer first and its code after:
// the search for OpenCost that could not look says "could not check for OpenCost" (whatever code carries it), and only
// an allocation read that failed after OpenCost was found says "opencost allocation request failed".
func costNotRead(status int, body []byte) (string, bool, error) {
	if status == http.StatusOK {
		return "", false, nil
	}
	detail := detailOf(body)
	var result map[string]interface{}
	switch {
	case strings.Contains(detail, "could not check for OpenCost"):
		result = map[string]interface{}{"status": "check_failed", "feature": "cost", "reason": detail,
			"hint": "The cluster could not be checked for OpenCost just now; this is not 'OpenCost is not installed'. Tell the user why, and do not say it is absent."}
		if status == http.StatusForbidden {
			result["hint"] = "The console's own read account was refused the Service list in this cluster, not the person you answer; this is not 'OpenCost is not installed'. Tell the user why, and do not say it is absent."
		}
	case strings.Contains(detail, "opencost allocation request failed") && (status == http.StatusBadGateway || status == http.StatusServiceUnavailable || status == http.StatusGatewayTimeout || status == http.StatusNotFound):
		result = map[string]interface{}{"status": "read_failed", "feature": "cost", "reason": detail,
			"hint": "OpenCost was found but its allocation could not be read just now (not 'OpenCost is not installed'). Tell the user why, and do not say there are no costs."}
	default:
		return "", false, nil
	}
	out, err := marshalJSON(result)
	return out, err == nil, err
}

func handleCost(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	window := argString(args, "window", costDefaultWin)
	aggregate := argString(args, "aggregate", "namespace")
	namespace := argString(args, "namespace", "")
	q := url.Values{"window": {window}, "aggregate": {aggregate}}
	status, body, err := k8sServiceGet(ctx, headers, "/cost", q)
	if err != nil {
		return "", err
	}
	if out, ok, err := costNotRead(status, body); ok {
		return out, err
	}
	reply, out, err := featureReply("cost", "No OpenCost is reachable in this cluster, so costs are unavailable here. Use optimization (requests vs usage) and get_pod_metrics for sizing without prices.", status, body)
	if err != nil || out != "" {
		return out, err
	}
	scope := scopedNamespaces(ctx)
	if rows, ok := reply["rows"].([]interface{}); ok && (namespace != "" || len(scope) > 0) {
		kept := make([]interface{}, 0, len(rows))
		for _, r := range rows {
			m, _ := r.(map[string]interface{})
			ns := fmt.Sprint(m["namespace"])
			if namespace != "" && ns != namespace {
				continue
			}
			if namespace == "" && len(scope) > 0 {
				in := false
				for _, s := range scope {
					if s == ns {
						in = true
						break
					}
				}
				if !in {
					continue
				}
			}
			kept = append(kept, r)
		}
		reply["rows"] = kept
		if namespace != "" {
			reply["totals"] = sumRows(kept, reply["totals"])
		}
	}
	capList(reply, "rows", rowsCap)
	reply["window"] = window
	reply["aggregate"] = aggregate
	reply["namespace"] = namespaceOrAll(namespace)
	if len(scope) > 0 && namespace == "" {
		reply["namespace"] = scope
	}
	return marshalJSON(reply)
}

// handleOptimization: requests vs usage with a recommendation per container
// of one namespace (features.optimization window, metrics-server or Prometheus).
func handleOptimization(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	namespace := argString(args, "namespace", "")
	if namespace == "" {
		return "", wrapBadRequest("namespace parameter is required")
	}
	q := url.Values{"namespace": {namespace}}
	if w := argInt(args, "window_hours", 0); w > 0 {
		q.Set("window", strconv.Itoa(w))
	}
	status, body, err := k8sServiceGet(ctx, headers, "/optimization", q)
	if err != nil {
		return "", err
	}
	reply, out, err := featureReply("optimization", "Usage data is unavailable here (no metrics-server or Prometheus). k8s_describe_resource still shows requests and limits.", status, body)
	if err != nil || out != "" {
		return out, err
	}
	// Rows with a recommendation first, largest requests first.
	if rows, ok := reply["rows"].([]interface{}); ok {
		sort.SliceStable(rows, func(i, j int) bool {
			a, _ := rows[i].(map[string]interface{})
			b, _ := rows[j].(map[string]interface{})
			ra, rb := a["cpu_recommend_m"] != nil || a["mem_recommend_bytes"] != nil, b["cpu_recommend_m"] != nil || b["mem_recommend_bytes"] != nil
			if ra != rb {
				return ra
			}
			fa, _ := a["cpu_request_m"].(float64)
			fb, _ := b["cpu_request_m"].(float64)
			return fa > fb
		})
		reply["rows"] = rows
	}
	capList(reply, "rows", rowsCap)
	if total, _ := reply["rows_total"].(int); total == 0 {
		reply["hint"] = "No container with requests in that namespace, or no usage yet in the window."
	}
	return marshalJSON(reply)
}

// handleCanI asks the cluster whether the signed-in user may do verb on
// resource (SelfSubjectAccessReview as the impersonated user).
func handleCanI(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	verb := argString(args, "verb", "")
	resource := argString(args, "resource", "")
	if verb == "" || resource == "" {
		return "", wrapBadRequest("verb and resource are required (for example verb=delete resource=pods)")
	}
	q := url.Values{"verb": {verb}, "resource": {resource}}
	group := argString(args, "group", "")
	namespace := argString(args, "namespace", "")
	name := argString(args, "name", "")
	if group != "" {
		q.Set("group", group)
	}
	if namespace != "" {
		q.Set("namespace", namespace)
	}
	// an RBAC rule with resourceNames answers for one object what it refuses for the kind
	if name != "" {
		q.Set("name", name)
	}
	status, body, err := k8sServiceGet(ctx, headers, "/can-i", q)
	if err != nil {
		return "", err
	}
	reply, out, err := featureReply("can-i", "", status, body)
	if err != nil || out != "" {
		return out, err
	}
	reply["verb"] = verb
	reply["resource"] = resource
	reply["group"] = group
	reply["namespace"] = namespaceOrAll(namespace)
	if namespace == "" {
		reply["namespace"] = "cluster scope"
	}
	if name != "" {
		reply["name"] = name
	}
	reply["note"] = "Answered by the cluster for the signed-in user (their RBAC), not for Kubeast's own identity."
	return marshalJSON(reply)
}

// graphHostNetworkNote is said when a NetworkPolicy line ends at a pod on its node's network.
const graphHostNetworkNote = "A node with hostNetwork=true is a pod on the host network: whether a network_policy edge to it applies depends on the network plugin."

// handleResourceGraph: the objects of one namespace and the edges between
// them (owner, selector, volume, config references), capped, with counts by kind.
func handleResourceGraph(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	namespace := argString(args, "namespace", "")
	if namespace == "" {
		return "", wrapBadRequest("namespace parameter is required")
	}
	// the healthy pods of a large owner as one node, as the page draws them
	q := url.Values{"group_pods": {"1"}}
	byApp := false
	if by := argString(args, "group_by", ""); by != "" {
		if by != "app" {
			return "", wrapBadRequest("group_by takes app only")
		}
		q.Set("group_by", by)
		byApp = true
	}
	for _, inc := range argStringSlice(args, "include") {
		if inc != "calls" {
			return "", wrapBadRequest("include takes calls only")
		}
		q.Set("include", "calls")
		if err := setCallsWindow(q, args, time.Now()); err != nil {
			return "", err
		}
	}
	status, body, err := k8sServiceGet(ctx, headers, "/namespaces/"+url.PathEscape(namespace)+"/resource-graph", q)
	if err != nil {
		return "", err
	}
	reply, out, err := featureReply("resource-graph", "", status, body)
	if err != nil || out != "" {
		return out, err
	}
	if len(scopedNamespaces(ctx)) > 0 {
		ownVolumesOnly(reply)
		reply["volumes_note"] = "Only the volumes and classes of this namespace's bound claims are listed; any other cannot be seen in this scope, which says nothing about whether it exists."
	}
	if byApp {
		summarizeApps(reply) // after ownVolumesOnly: of the objects this caller gets
	}
	if nodes, ok := reply["nodes"].([]interface{}); ok {
		counts := map[string]int{}
		grouped := false
		for _, n := range nodes {
			m, _ := n.(map[string]interface{})
			kind := fmt.Sprint(m["kind"])
			if kind == "<nil>" || kind == "" {
				if data, ok := m["data"].(map[string]interface{}); ok {
					kind = fmt.Sprint(data["kind"])
				}
			}
			if c, ok := m["count"].(float64); ok && m["group"] == true {
				counts[kind] += int(c)
				grouped = true
				if members, ok := m["members"].([]interface{}); ok && len(members) > graphGroupMembers {
					m["members"] = members[:graphGroupMembers]
				}
				continue
			}
			counts[kind]++
		}
		reply["counts_by_kind"] = counts
		if grouped {
			reply["groups"] = "A node with group=true stands for count objects of its kind (the healthy pods of an owner with many, " +
				"and a StatefulSet's volumes), members names the first few; a group's edge stands for count edges. " +
				"k8s_find_resource or k8s_get_resources lists the others."
		}
	}
	everyEdge, _ := reply["edges"].([]interface{})
	capList(reply, "nodes", graphNodesCap)
	keptFirst(reply)
	aroundAhead(reply, namespace, argStringSlice(args, "around"))
	noteHostNetwork(reply)
	capList(reply, "edges", graphEdgesCap)
	reply["namespace"] = namespace
	noteEdgesCut(reply, everyEdge)
	if calls, ok := reply["calls"].(map[string]interface{}); ok {
		// asked for: before the objects, its paths and suspects before its edges, so a cut answer keeps them
		total := calls["edges_total"]
		capList(calls, "edges", graphCallsCap)
		if total != nil {
			calls["edges_total"] = total // k8s-service's count before its own cap
		}
		reply["calls_note"] = callsNote(calls)
		liftEdgeGaps(reply, calls)
		ordered, err := marshalOrdered(calls, []string{"available", "reason", "range", "window", "sources", "paths", "no_start", "suspects", "suspects_total", "time_outside_callee", "edges_total", "truncated"}, []string{"edges"})
		if err != nil {
			return "", err
		}
		reply["calls"] = json.RawMessage(ordered)
	}
	// the summary first, then the objects, the edges last
	return marshalOrdered(reply, []string{"namespace", "volumes_note", "edge_gaps_note", "edge_gaps", "counts_by_kind", "applications_total", "no_application", "application_not_read", "applications", "nodes_total", "edges_total", "truncated", "edges_cut", "groups", "host_network_note", "calls_note", "calls"},
		[]string{"nodes", "edges"})
}

// noteEdgesCut says how many edges of each type a cut answer left out of all: keptFirst's order can leave out every one
// of a type, which would read as none of them being there.
func noteEdgesCut(reply map[string]interface{}, all []interface{}) {
	kept, _ := reply["edges"].([]interface{})
	if len(kept) == len(all) {
		return
	}
	cut := map[string]int{}
	count := func(edges []interface{}, n int) {
		for _, e := range edges {
			m, _ := e.(map[string]interface{})
			cut[fmt.Sprint(m["type"])] += n
		}
	}
	count(all, 1)
	count(kept, -1)
	for kind, n := range cut {
		if n == 0 {
			delete(cut, kind)
		}
	}
	reply["edges_cut"] = cut
}

// noteHostNetwork says beside a NetworkPolicy line to a pod on the host network that the policy may not apply.
func noteHostNetwork(reply map[string]interface{}) {
	onHost := map[string]bool{}
	nodes, _ := reply["nodes"].([]interface{})
	for _, n := range nodes {
		if m, _ := n.(map[string]interface{}); m["hostNetwork"] == true {
			onHost[fmt.Sprint(m["id"])] = true
		}
	}
	edges, _ := reply["edges"].([]interface{})
	for _, e := range edges {
		if m, _ := e.(map[string]interface{}); m["type"] == "network_policy" && onHost[fmt.Sprint(m["target"])] {
			reply["host_network_note"] = graphHostNetworkNote
			return
		}
	}
}

// keptFirst puts the edges a cut answer may lose last. After what owns and selects come the mounts and policy lines of
// each owner's first pod: its other pods use the same, so one pod's lines still tie a change to the app.
// The ServiceAccount lines come after those, and the Ingress TLS lines, which no brief reads, come last.
func keptFirst(reply map[string]interface{}) {
	edges, _ := reply["edges"].([]interface{})
	field := func(e interface{}, key string) string {
		m, _ := e.(map[string]interface{})
		s, _ := m[key].(string)
		return s
	}
	owned, nth := map[string]int{}, map[string]int{}
	for _, e := range edges {
		if field(e, "type") == "owns" {
			nth[field(e, "target")] = owned[field(e, "source")]
			owned[field(e, "source")]++
		}
	}
	rank := func(e interface{}) int {
		pod := ""
		switch field(e, "type") {
		case "mounts":
			pod = field(e, "source")
		case "network_policy":
			pod = field(e, "target")
		case "sa_used_by":
			return 2
		case "tls":
			return 2 + len(edges)
		default:
			return 0
		}
		if nth[pod] == 0 {
			return 1
		}
		return 2 + nth[pod]
	}
	sort.SliceStable(edges, func(i, j int) bool { return rank(edges[i]) < rank(edges[j]) })
}

// graphAroundObjects and graphAroundOwners bound what aroundAhead moves: objects a read names, and owners of one object.
const (
	graphAroundObjects = 10
	graphAroundOwners  = 20
)

// aroundAhead moves the mounts lines of the objects a read is for (`around`: Kind/name of its namespace, a ConfigMap,
// Secret or PersistentVolumeClaim; the incident brief names its candidates) ahead of the other mounts and policy lines
// keptFirst ordered, one pod's line of each owner. They stay behind what owns and selects.
func aroundAhead(reply map[string]interface{}, namespace string, around []string) {
	edges, _ := reply["edges"].([]interface{})
	left := map[string]int{} // object id → the owners it may still take
	for _, a := range around {
		kind, name, ok := strings.Cut(a, "/")
		if ok && (kind == "ConfigMap" || kind == "Secret" || kind == "PersistentVolumeClaim") && len(left) < graphAroundObjects {
			left[kind+"/"+namespace+"/"+name] = graphAroundOwners
		}
	}
	if len(left) == 0 {
		return
	}
	field := func(e interface{}, key string) string {
		m, _ := e.(map[string]interface{})
		s, _ := m[key].(string)
		return s
	}
	owner := map[string]string{}
	for _, e := range edges {
		if field(e, "type") == "owns" {
			owner[field(e, "target")] = field(e, "source")
		}
	}
	var front, moved, rest []interface{}
	seen := map[[2]string]bool{}
	for _, e := range edges {
		kind, target := field(e, "type"), field(e, "target")
		if kind != "mounts" && kind != "network_policy" && kind != "sa_used_by" && len(rest) == 0 {
			front = append(front, e)
			continue
		}
		of := owner[field(e, "source")]
		if of == "" {
			of = field(e, "source")
		}
		if kind == "mounts" && left[target] > 0 && !seen[[2]string{target, of}] {
			seen[[2]string{target, of}] = true
			left[target]--
			moved = append(moved, e)
			continue
		}
		rest = append(rest, e)
	}
	reply["edges"] = append(append(front, moved...), rest...)
}

// setCallsWindow sets the window of who calls whom: since_time (1h, 30m or an RFC3339 time) to until_time (RFC3339,
// default now), parsed as anomaly_rank parses them, as start and end; else since back from now, as network_drops reads
// its range. k8s-service holds the window to 1m–24h.
func setCallsWindow(q url.Values, args map[string]interface{}, now time.Time) error {
	sinceTime, untilTime := argString(args, "since_time", ""), argString(args, "until_time", "")
	since := strings.TrimSpace(argString(args, "since", ""))
	if sinceTime == "" && untilTime == "" {
		if since != "" {
			q.Set("range", since)
		}
		return nil
	}
	end := now
	if untilTime != "" {
		t, err := time.Parse(time.RFC3339, untilTime)
		if err != nil {
			return wrapBadRequest("until_time must be an RFC3339 time")
		}
		if t.Before(end) {
			end = t
		}
		q.Set("end", t.UTC().Format(time.RFC3339))
	}
	switch {
	case sinceTime != "":
		t, err := parseFromTime(sinceTime, end)
		if err != nil {
			return wrapBadRequest("since_time: " + err.Error())
		}
		q.Set("start", t.UTC().Format(time.RFC3339))
	case since != "":
		q.Set("range", since)
	}
	return nil
}

// graphCallsNote reads the calls part of a graph answer to the model.
const graphCallsNote = "calls: who calls whom over the range, from the traces' service graph metrics (requests, errors, error_ratio, p90_ms) and " +
	"the Hubble metrics (connections, dropped, drop_reasons), read from the cluster's Prometheus. sources says which were read and why not (off, " +
	"no_prometheus, no_metrics, namespace_limited, permission). An end with id is a box of this graph; service is a trace service name " +
	"that fits no workload; a namespace alone is a peer outside the reader's grant or not named. A matched_by ending in _unscoped was " +
	"placed by name because the metric names no namespace: a service of the same name in another namespace counts there too. Such a " +
	"metric is read for the 500 edges of every namespace with the most of each (requests, failed calls, p90): errors and error_ratio " +
	"null mean the edge's failed calls were not among them, not known and not 0, and a source with truncated true had a query come back " +
	"with 500, so an edge of this namespace below them may be missing (calls.truncated is then true) or its p90_ms absent. errors are " +
	"the calls either side marked failed, so a 4xx the caller saw (404, 401) counts: check in the traces or logs that they are 5xx before " +
	"naming a cause. p90_ms is shown only and does not rank suspects: a failure that only slows calls may leave suspects empty. suspects are " +
	"the failing workloads (the first 10 of suspects_total), those that call nothing failing first: a caller of a failing workload is more " +
	"often its victim than its cause. failing_outside lists a suspect's failing calls to ends outside this graph (a database, another " +
	"namespace): their health is not read here, and the cause may be there. paths run cause → … → symptom by id (each next one calls the " +
	"one before); no_start cycle means every failing workload calls another failing one, so no path starts (read failing_callees). " +
	"drop_reasons are Hubble's reasons for dropped connections (POLICY_DENIED: a network policy refused them; it may have refused them " +
	"before the failure too). A missing edge is not proof there is no call (no traces, no Hubble metrics)."

// graphClientLatencyNote goes on after graphCallsNote where k8s-service asked for the callers' p90
// (features.callGraph.clientLatency).
const graphClientLatencyNote = " client_p90_ms is the p90 the caller measured for the same calls, beside p90_ms, its callee's. About equal: the time is " +
	"spent in the callee or in what it calls. Well above it: outside the callee's handling, between the two (the network, a proxy, waiting " +
	"for a connection) or in the caller; it does not show which is at fault, so name both ends as candidates, not as causes, and read a " +
	"trace of that call to tell them apart. Well below it: the caller stopped waiting (a timeout) " +
	"or the callee worked on after answering. Both cover the whole range, so slowness of fewer than a tenth of its calls does not show: ask " +
	"over the slow time alone. time_outside_callee lists the edges (at most 5, the largest difference first) whose caller's p90 is at least " +
	"three times the callee's and 50 ms above it. An edge with connection_type (database, virtual_node, messaging_system) is not the two ends of " +
	"one call: do not compare its two. The traces source's client_p90 with read false says why there is no client_p90_ms (no_metrics: not " +
	"available in this Prometheus), which says nothing of the callers; truncated true there: some edges have none."

// callsHaveClientLatency: k8s-service asked for the callers' p90 and says on the traces source what came of it.
func callsHaveClientLatency(calls map[string]interface{}) bool {
	sources, _ := calls["sources"].([]interface{})
	for _, s := range sources {
		if m, ok := s.(map[string]interface{}); ok && m["client_p90"] != nil {
			return true
		}
	}
	return false
}

// handleNetworkPolicyCheck asks k8s-service whether NetworkPolicy allows src
// to reach dst; it reads the policies, pods and namespaces as the user.
func handleNetworkPolicyCheck(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	src := strings.TrimSpace(argString(args, "src", ""))
	dst := strings.TrimSpace(argString(args, "dst", ""))
	if src == "" || dst == "" {
		return "", wrapBadRequest("src and dst are required: <kind>/<namespace>/<name> (pod, deployment, statefulset, daemonset, replicaset, job, cronjob; dst may be service) or an IP address")
	}
	q := url.Values{"src": {src}, "dst": {dst}}
	if port := strings.TrimSpace(argString(args, "port", "")); port != "" {
		q.Set("port", port)
	}
	if protocol := strings.TrimSpace(argString(args, "protocol", "")); protocol != "" {
		q.Set("protocol", strings.ToUpper(protocol))
	}
	status, body, err := k8sServiceGet(ctx, headers, "/networkpolicies/check", q)
	if err != nil {
		return "", err
	}
	reply, out, err := featureReply("networkpolicy-check", "", status, body)
	if err != nil || out != "" {
		return out, err
	}
	capList(reply, "checks", netpolChecksCap)
	reply["note"] = "Kubernetes NetworkPolicy only, read as the signed-in user. result unknown: the answer depends on the network plugin " +
		"(an ipBlock that covers a pod IP, a hostNetwork pod) or on namespace labels the user cannot read — say which. " +
		"unevaluated lists other policy kinds (Cilium, Calico, AdminNetworkPolicy) in these namespaces that can change the answer. " +
		"notes dns_egress_denied: the source may not reach cluster DNS (taken to be the k8s-app=kube-dns pods of kube-system), so a Service name may not resolve even where the pods are allowed."
	return marshalJSON(reply)
}

// networkTarget reads the namespace and the pod or workload of the network tools into q.
func networkTarget(args map[string]interface{}, q url.Values) (string, error) {
	namespace := strings.TrimSpace(argString(args, "namespace", ""))
	if namespace == "" {
		return "", wrapBadRequest("namespace is required")
	}
	pod := strings.TrimSpace(argString(args, "pod", ""))
	kind, name := strings.TrimSpace(argString(args, "workload_kind", "")), strings.TrimSpace(argString(args, "workload_name", ""))
	switch {
	case pod != "" && (kind != "" || name != ""):
		return "", wrapBadRequest("give pod or workload_kind and workload_name, not both")
	case pod != "":
		q.Set("kind", "Pod")
		q.Set("name", pod)
	case kind != "" || name != "":
		if kind == "" || name == "" {
			return "", wrapBadRequest("workload_kind and workload_name go together")
		}
		q.Set("kind", kind)
		q.Set("name", name)
	}
	return namespace, nil
}

// handleNetworkFlows reads recent flows of a namespace, pod or workload from
// the cluster's Hubble Relay through k8s-service (as the user, audited there).
func handleNetworkFlows(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	q := url.Values{}
	namespace, err := networkTarget(args, q)
	if err != nil {
		return "", err
	}
	if v := strings.TrimSpace(argString(args, "verdict", "")); v != "" {
		q.Set("verdict", strings.ToUpper(v))
	}
	if v := strings.TrimSpace(argString(args, "since", "")); v != "" {
		q.Set("since", v)
	}
	if limit := argInt(args, "limit", 0); limit > 0 {
		q.Set("limit", strconv.Itoa(limit))
	}
	status, body, err := k8sServiceGet(ctx, headers, "/namespaces/"+url.PathEscape(namespace)+"/networkflows", q)
	if err != nil {
		return "", err
	}
	reply, out, err := featureReply("networkFlows", netflowsAlternative, status, body)
	if err != nil || out != "" {
		return out, err
	}
	capList(reply, "groups", netflowsGroupsCap)
	capList(reply, "flows", netflowsFlowsCap)
	reply["note"] = "Read from the cluster's Hubble Relay (or Calico's Whisker, provider calico) as the signed-in user. groups fold the flows of one connection (count, first, last; " +
		"observed = egress at the source, ingress at the destination). DROPPED with drop_reason POLICY_DENIED means a network policy blocked it: " +
		"call network_policy_check for the same source, destination and port to name the Kubernetes NetworkPolicy rule. " +
		"truncated: the Relay had more than the limit; redacted: peers outside the user's namespaces show namespace and address only."
	return marshalJSON(reply)
}

// netdropsUnavailable explains why a cluster has no drop counts to read.
var netdropsUnavailable = map[string]string{
	"no_prometheus":     "No Prometheus is set up for this cluster (features.prometheus).",
	"no_metrics":        "The cluster's Prometheus has no hubble_drop_total: the Hubble drop metric is not enabled or not scraped.",
	"no_context_labels": "hubble_drop_total has no pod or workload labels, so drops cannot be tied to a workload (see docs/cluster-requirements.md, Hubble metrics).",
}

// handleNetworkDrops reads the Hubble drops of a namespace, pod or workload from
// the cluster's Prometheus through k8s-service (as the user).
func handleNetworkDrops(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	q := url.Values{}
	namespace, err := networkTarget(args, q)
	if err != nil {
		return "", err
	}
	if v := strings.TrimSpace(argString(args, "since", "")); v != "" {
		q.Set("range", v)
	}
	status, body, err := k8sServiceGet(ctx, headers, "/namespaces/"+url.PathEscape(namespace)+"/networkdrops", q)
	if err != nil {
		return "", err
	}
	reply, out, err := featureReply("networkDrops", "", status, body)
	if err != nil || out != "" {
		return out, err
	}
	if reply["available"] != true {
		reason, _ := reply["reason"].(string)
		reply["status"] = "unavailable"
		reply["note"] = netdropsUnavailable[reason] + " Use network_policy_check to see what NetworkPolicy allows."
		return marshalJSON(reply)
	}
	reply["note"] = "Counted by the Hubble agents (hubble_drop_total) over the range, read from the cluster's Prometheus as the signed-in user. " +
		"incoming: drops where the target is the destination, the peer is the source; outgoing: the reverse. " +
		"POLICY_DENIED means a network policy dropped it: call network_policy_check with that peer and the target (no port checks every declared port) " +
		"to name the Kubernetes NetworkPolicy rule, and network_flows for the connections themselves when the cluster has flow reads (a Hubble Relay or Calico's Whisker). " +
		"notes workload_level: the metric has no pod label, so a pod's numbers are its workload's. A peer without a namespace is outside the cluster or not named by the agent; " +
		"redacted: peers outside the user's namespaces show their namespace only."
	if warnings, ok := reply["warnings"]; ok {
		reply["warnings"] = cappedWarnings(warnings, numbersOf(ctx))
	}
	return marshalOrdered(reply, []string{"available", "warnings"}, nil)
}

// handleNetworkTopFlows reads the top contributors of the cluster's Network Flow Monitor monitor with a
// namespace, pod or workload at either end, through k8s-service (Kubeast's AWS identity, audited there).
func handleNetworkTopFlows(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	q := url.Values{}
	namespace, err := networkTarget(args, q)
	if err != nil {
		return "", err
	}
	if v := strings.TrimSpace(argString(args, "metric", "")); v != "" {
		q.Set("metric", strings.ToUpper(v))
	}
	if v := strings.TrimSpace(argString(args, "destination", "")); v != "" {
		q.Set("view", v)
	}
	if v := strings.TrimSpace(argString(args, "since", "")); v != "" {
		q.Set("range", v)
	}
	status, body, err := k8sServiceGet(ctx, headers, "/namespaces/"+url.PathEscape(namespace)+"/networktopflows", q)
	if err != nil {
		return "", err
	}
	reply, out, err := featureReply("networkFlowMonitor", nfmAlternative, status, body)
	if err != nil || out != "" {
		return out, err
	}
	capList(reply, "rows", nfmRowsCap)
	reply["note"] = "Top contributors of the cluster's Amazon CloudWatch Network Flow Monitor monitor over the range, largest value first, read with Kubeast's AWS identity " +
		"for a user who may list the namespace's pods. local is where the NFM agent measured, remote the other end; a connection measured at both ends is listed once, as " +
		"the end that opened it measured it (a row with no port is a receiving end whose other row is not listed; service_address marks a Service's cluster IP). value is in unit (Bytes for data_transferred, Count for retransmissions and timeouts). category: INTRA_AZ and " +
		"INTER_AZ (within the cluster; INTER_AZ crosses zones and costs data transfer), AMAZON_S3, AMAZON_DYNAMODB, UNCLASSIFIED (internet or on-premises). " +
		"truncated: NFM gave as many rows as asked in a category; redacted: peers in namespaces whose pods the user cannot list show namespace and address only."
	return marshalJSON(reply)
}
