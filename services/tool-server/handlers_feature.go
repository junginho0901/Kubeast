// Feature tools read what Kubeast already computes — Prometheus through
// k8s-service, the log store, the issue check — instead of running kubectl.
// Each call goes to k8s-service with the caller's own token and the routed
// cluster, so k8s-service applies its permission checks and writes its audit
// rows as for the screen; this side only holds ai.tool.<name>. A refusal or a
// missing feature comes back as a result the model can act on.

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// queryOriginHeader tells k8s-service's query pool the read is the AI's, so its load is counted apart
// (kubeast_query_origin_reads_total, caller "ai").
const queryOriginHeader = "X-Kubeast-Query-Origin"

// featureHTTP follows no redirect: a call that forwards a token made for an OAuth grant adds the internal token, which
// Go would otherwise send on to the host a redirect names.
var featureHTTP = &http.Client{Timeout: 45 * time.Second, CheckRedirect: noRedirect}

func noRedirect(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

// setMarkedHop adds the internal token to a call to another service when the caller's Authorization is a token made for
// an OAuth grant.
func setMarkedHop(req *http.Request, authorization string) {
	auth.SetMarkedTokenHop(req, authorization, internalAPIToken)
}

const (
	promSeriesCap     = 100
	promPointsCap     = 120
	logLinesCap       = 200
	issuesCap         = 200
	featureBodyCap    = 8 << 20
	promMinStepSecond = 15
)

// k8sServiceGet calls one k8s-service API for the routed cluster as the caller.
func k8sServiceGet(ctx context.Context, headers http.Header, path string, q url.Values) (int, []byte, error) {
	status, _, body, err := k8sServiceGetWithHeader(ctx, headers, path, q)
	return status, body, err
}

// k8sServiceGetWithHeader is k8sServiceGet for an answer whose header says more than its body.
func k8sServiceGetWithHeader(ctx context.Context, headers http.Header, path string, q url.Values) (int, http.Header, []byte, error) {
	if q == nil {
		q = url.Values{}
	}
	q.Set("cluster", clusterIDFromCtx(ctx))
	return k8sServiceRead(ctx, headers, path, q)
}

// k8sServiceRead sends the query as it is, for a route outside the cluster middleware, whose cluster is a filter.
func k8sServiceRead(ctx context.Context, headers http.Header, path string, q url.Values) (int, http.Header, []byte, error) {
	if scope := scopedNamespaces(ctx); len(scope) > 0 && slices.Contains(clusterLists, path) {
		body, err := json.Marshal(map[string]string{"detail": strings.TrimPrefix(path, "/") + ": " + boundRefusalText(scope)})
		return http.StatusForbidden, http.Header{}, body, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, k8sServiceURL+"/api/v1"+path+"?"+q.Encode(), nil)
	if err != nil {
		return 0, nil, nil, err
	}
	if authorization := headers.Get("Authorization"); authorization != "" {
		req.Header.Set("Authorization", authorization)
		setMarkedHop(req, authorization)
	}
	req.Header.Set(queryOriginHeader, "ai")
	resp, err := doTraced(featureHTTP, req)
	if err != nil {
		return 0, nil, nil, serviceUnreached(path, err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, featureBodyCap))
	if err != nil {
		return 0, nil, nil, serviceReplyBroke(path, err)
	}
	return resp.StatusCode, resp.Header, body, nil
}

// unreachedError is a call to another service (k8s-service, auth-service, ai-service, the kubeconfig fetch) that failed before any status came back. Its text goes through response.Public,
// which leaves the address the call went to out (the transport error carries the service's URL and IP); a read that
// broke off in the reply has no URL in its text, so it says that and nothing of the connection. Unwrap keeps the cause.
type unreachedError struct {
	what    string
	cause   error
	reading bool
}

func (e *unreachedError) Error() string {
	reason := response.Public(e.cause)
	if e.reading {
		reason = "the reply broke off"
		if response.TimedOut(e.cause) {
			reason = "server did not answer in time"
		}
	}
	return e.what + ": " + reason
}

func (e *unreachedError) Unwrap() error { return e.cause }

func serviceUnreached(path string, cause error) error {
	return &unreachedError{what: "k8s-service " + path, cause: cause}
}

func serviceReplyBroke(path string, cause error) error {
	return &unreachedError{what: "k8s-service " + path, cause: cause, reading: true}
}

// peerUnreached and peerReplyBroke are the same for a call to the service named.
func peerUnreached(service, path string, cause error) error {
	return &unreachedError{what: service + " " + path, cause: cause}
}

func peerReplyBroke(service, path string, cause error) error {
	return &unreachedError{what: service + " " + path, cause: cause, reading: true}
}

// doTraced sends a k8s-service request; for a tool call being recorded it asks
// for the cluster requests k8s-service makes and adds them to the call's trail.
func doTraced(client *http.Client, req *http.Request) (*http.Response, error) {
	rec := accesstrail.FromContext(req.Context())
	if rec != nil {
		req.Header.Set(accesstrail.HeaderRecord, "1")
	}
	resp, err := client.Do(req)
	if rec != nil && resp != nil {
		if trail, ok := accesstrail.ParseHeader(resp.Header.Get(accesstrail.HeaderRequests)); ok {
			rec.Merge(trail)
		}
	}
	return resp, err
}

// detailOf reads the {"detail": …} / {"error": …} message of another service's refusal. A failed call written in it
// reads as response.Public words it, whatever service wrote it, so no server address goes on to the model or the screen.
func detailOf(body []byte) string {
	var m map[string]interface{}
	if json.Unmarshal(body, &m) == nil {
		for _, k := range []string{"detail", "error", "message"} {
			if s, ok := m[k].(string); ok && s != "" {
				return response.Public(errors.New(s))
			}
		}
	}
	return response.Public(errors.New(strings.TrimSpace(string(body))))
}

// featureFailure maps a k8s-service refusal to a JSON result; ok is false for
// an error that is not the model's to handle.
func featureFailure(feature, alternative string, status int, body []byte) (string, bool, error) {
	detail := detailOf(body)
	var result map[string]interface{}
	switch {
	case status == http.StatusNotFound && featureMissing(detail):
		result = map[string]interface{}{"status": "unavailable", "feature": feature, "reason": detail, "alternative": alternative}
	case status == http.StatusNotFound && strings.Contains(strings.ToLower(detail), "not found") && !strings.Contains(strings.ToLower(detail), "cluster not found"):
		result = map[string]interface{}{"status": "not_found", "feature": feature, "reason": detail,
			"hint": "The named object does not exist here. List first (what=list / k8s_find_resource) instead of guessing names."}
	case status == http.StatusForbidden:
		result = map[string]interface{}{"status": "forbidden", "feature": feature, "reason": detail,
			"hint": "Your grant does not reach this. Tell the user what was refused instead of trying another way."}
	case status == http.StatusConflict && strings.Contains(detail, "is a Service with a cluster value or a tenant"):
		result = map[string]interface{}{"status": "conflict", "feature": feature, "reason": detail,
			"hint": "The cluster's registration must change (an admin does that; the reason says how). Tell the user what was refused instead of trying another way."}
	case status == http.StatusConflict && strings.Contains(detail, "shared with other clusters"):
		// k8s-service refused a store that several clusters read, for this cluster has no cluster value in it
		result = map[string]interface{}{"status": "conflict", "feature": feature, "reason": detail,
			"hint": "The cluster's registration must change (an admin sets its cluster value). Tell the user what was refused instead of trying another way."}
	case status == http.StatusTooManyRequests:
		result = map[string]interface{}{"status": "rate_limited", "feature": feature, "reason": detail,
			"hint": "Too many calls in a minute. Do not retry now; answer with what you already have."}
	case status == http.StatusServiceUnavailable && strings.Contains(detail, "log store is busy"):
		// k8s-service waited for one of the store's turns and none came (logsearch.BusyError)
		result = map[string]interface{}{"status": "busy", "feature": feature, "reason": detail,
			"hint": "The log store is busy. Do not retry now; answer with what you have or narrow the query."}
	case status == http.StatusBadRequest:
		return "", false, wrapBadRequest(detail)
	default:
		return "", false, fmt.Errorf("%s %s: status %d: %s", serviceOfFeature(feature), feature, status, detail)
	}
	out, err := marshalJSON(result)
	return out, err == nil, err
}

// The features auth-service answers; the others come from k8s-service.
var authServiceFeatures = map[string]bool{"access_review": true, "ai_usage": true, "access_requests": true, "audit_integrity": true, "audit_search": true, "clusters": true}

func serviceOfFeature(feature string) string {
	if authServiceFeatures[feature] {
		return "auth-service"
	}
	return "k8s-service"
}

// featureMissing: k8s-service's 404 says the feature, not an object, is absent.
func featureMissing(detail string) bool {
	d := strings.ToLower(detail)
	for _, phrase := range []string{"not configured", "disabled", "is off", "opencost not found", "not installed", "not served"} {
		if strings.Contains(d, phrase) {
			return true
		}
	}
	return false
}

func unavailableResult(feature, reason, alternative string) (string, error) {
	return marshalJSON(map[string]interface{}{"status": "unavailable", "feature": feature, "reason": reason, "alternative": alternative})
}

const (
	promAlternative = "No Prometheus is reachable for this cluster. Use get_pod_metrics / get_node_metrics (metrics-server) for current usage, k8s_describe_resource for requests and limits, and say that history is unavailable here."
	logAlternative  = "Log search is not configured for this cluster. Use k8s_get_pod_logs (the pod must still exist; previous=true for a restarted container) and k8s_get_events."
)

// A range or subquery selector's span, as written between its brackets.
var promRangeSpan = regexp.MustCompile(`\[\s*((?:\d+(?:ms|[smhdwy]))+)\s*[\]:]`)

var promSpanPart = regexp.MustCompile(`(\d+)(ms|[smhdwy])`)

var promSpanUnits = map[string]time.Duration{"ms": time.Millisecond, "s": time.Second, "m": time.Minute, "h": time.Hour,
	"d": 24 * time.Hour, "w": 7 * 24 * time.Hour, "y": 365 * 24 * time.Hour}

// looksBack says whether a selector of the expression already reads at least d back.
func looksBack(promql string, d time.Duration) bool {
	for _, m := range promRangeSpan.FindAllStringSubmatch(stripPromStrings(promql), -1) {
		var span time.Duration
		for _, p := range promSpanPart.FindAllStringSubmatch(m[1], -1) {
			n, _ := strconv.Atoi(p[1])
			span += time.Duration(n) * promSpanUnits[p[2]]
		}
		if span >= d {
			return true
		}
	}
	return false
}

// handlePrometheusQuery runs PromQL through k8s-service: an instant query, or
// a range when range=true or a window (since, since_time, until_time) is given; since alone is an instant query where
// the expression already looks back that far. The cluster's own Prometheus (or the
// external store with the cluster's label) answers; results are capped.
func handlePrometheusQuery(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	promql := strings.TrimSpace(argString(args, "promql", ""))
	if promql == "" {
		return "", wrapBadRequest("promql parameter is required")
	}
	q := url.Values{"query": {promql}}
	path := "/prometheus/query"
	sinceTime, untilTime := argString(args, "since_time", ""), argString(args, "until_time", "")
	asked := argString(args, "since", "")
	isRange := argBool(args, "range") || asked != "" || sinceTime != "" || untilTime != ""
	readAs := ""
	if !argBool(args, "range") && sinceTime == "" && untilTime == "" {
		if d, err := time.ParseDuration(asked); err == nil && d > 0 && looksBack(promql, d) {
			isRange = false
			readAs = "One value at the time of the call: the expression already looks back over since=" + d.String() + " or more. Pass range=true for points over time."
		}
	}
	var since time.Duration
	var start, end time.Time
	step := 0
	if isRange {
		var err error
		if start, end, err = promWindow(argString(args, "since", ""), sinceTime, untilTime, time.Now()); err != nil {
			return "", wrapBadRequest(err.Error())
		}
		since = end.Sub(start)
		step = argInt(args, "step", 0)
		if step <= 0 {
			step = wholeStep(since)
		}
		if step < promMinStepSecond {
			step = promMinStepSecond
		}
		q.Set("start", strconv.FormatInt(start.Unix(), 10))
		q.Set("end", strconv.FormatInt(end.Unix(), 10))
		q.Set("step", strconv.Itoa(step))
		path = "/prometheus/query_range"
	}
	status, body, err := k8sServiceGet(ctx, headers, path, q)
	if err != nil {
		return "", err
	}
	if status != http.StatusOK {
		out, ok, ferr := featureFailure("prometheus", promAlternative, status, body)
		if ok {
			return out, nil
		}
		return "", ferr
	}
	var reply struct {
		Available bool                     `json:"available"`
		Results   []map[string]interface{} `json:"results"`
		// More: the series k8s-service left out of Results (it keeps 200)
		More int `json:"more"`
		// Warnings: what the store said of data it left out (k8s-service keeps five, each cut at 300 characters, and puts its registration line first)
		Warnings []string `json:"warnings"`
		// Infos: the store's remarks on the query (a metric that may not be a counter), not failures
		Infos []string `json:"infos"`
	}
	if err := json.Unmarshal(body, &reply); err != nil {
		return "", fmt.Errorf("prometheus: unreadable reply: %w", err)
	}
	if !reply.Available {
		return unavailableResult("prometheus", "no Prometheus is reachable for this cluster", promAlternative)
	}
	truncated := false
	histogramCut := false
	results := reply.Results
	if len(results) > promSeriesCap {
		results = results[:promSeriesCap]
		truncated = true
	}
	mostPoints := maxPoints(results)
	for _, r := range results {
		if pts, ok := r["points"].([]interface{}); ok && len(pts) > promPointsCap {
			r["points"] = thin(pts, promPointsCap)
			truncated = true
		}
		// k8s-service keeps a native histogram series to promPointsCap samples and each to its busiest buckets
		if _, cut := r["samples_total"]; cut {
			truncated = true
		}
		// buckets merged or histograms left out: the quantiles to read are the server's, by histogram_quantile
		if cut, _ := r["histogram_cut"].(bool); cut {
			truncated = true
			histogramCut = true
		}
	}
	result := map[string]interface{}{
		"promql":  promql,
		"range":   isRange,
		"series":  len(reply.Results) + reply.More,
		"results": results,
	}
	if readAs != "" {
		result["read_as"] = readAs
	}
	if isRange {
		result["since"] = since.String()
		result["start"] = start.UTC().Format(time.RFC3339)
		result["end"] = end.UTC().Format(time.RFC3339)
		result["step_seconds"] = step
	}
	if truncated {
		result["truncated"] = true
		result["hint"] = "The result is cut: do not answer from it. Aggregate (sum by (…), topk(10, …)) or add matchers and query again."
		if histogramCut {
			result["hint"] = result["hint"].(string) + " Native histograms were merged into fewer buckets or left out: ask histogram_quantile(…), histogram_count(…) or histogram_sum(…) instead of reading buckets (sum by (…) does not shrink them)."
		}
	}
	if own := scopedNamespaces(ctx); len(own) > 0 {
		result["only_namespaces"] = "Your grant is limited to " + notedNames(own) + ": sums, counts and rankings cover these alone, not the cluster."
	}
	if len(reply.Results) == 0 {
		result["hint"] = "The query matched no series. Find the metric with metrics_names and its labels with metrics_labels instead of guessing (the cluster may not run the exporter that produces it)."
		if len(scopedNamespaces(ctx)) > 0 {
			result["hint"] = "The query matched no series in your namespaces. Find the metric with metrics_names and its labels with metrics_labels instead of guessing."
		}
	}
	if emptyResultWhy() && len(reply.Results) == 0 {
		result["empty_why"] = promEmptyWhy(ctx, headers, promql, isRange, start, end)
	}
	// what k8s-service warned about the numbers (part of the data, or a store that may hold other clusters' series): with
	// AI_STORE_WARNINGS the capped lines and their note, without it the lines as they came
	numbers := numbersOf(ctx)
	if storeWarningsOn() {
		notice, said := splitStoreNotice(reply.Warnings)
		addStoreWarnings(result, said, numbers)
		if notice != "" {
			result["store_notice"] = notice
		}
	} else if len(reply.Warnings) > 0 {
		result["warnings"] = reply.Warnings
	}
	// apart from the warnings, as the screen keeps them, and in a data field alone: the text is the store's
	if said := capStoreLines(reply.Infos, numbers); len(said) > 0 {
		result["store_infos"], result["store_infos_note"] = said, storeInfosNote
	}
	if resultDetails() {
		window, emptyReason := "", ""
		if isRange {
			window = windowDefault(args, time.Hour, "since", "since_time", "until_time")
		} else if len(reply.Results) == 0 {
			emptyReason = instantEmptyReason
		}
		addDetails(result, seriesCut(len(reply.Results)+reply.More, len(results), false, 0, mostPoints), window, emptyReason)
	}
	// the warnings first: a model reads a long result from its start and only so far
	return marshalOrdered(result, []string{"warnings", "store_notice", "store_warnings", "store_warnings_note", "store_infos", "store_infos_note"}, nil)
}

// wholeStep is the step of a range read that names none: both ends of the window are points, so the window is cut in one
// part fewer than the points kept.
func wholeStep(window time.Duration) int {
	return (int(window.Seconds()) + promPointsCap - 2) / (promPointsCap - 1)
}

// promWindow is a range query's span: since_time (24h, 7d or an RFC3339 time)
// to until_time (RFC3339, default now), else since (a duration, default 1h)
// back from now; at most 7 days.
func promWindow(since, sinceTime, untilTime string, now time.Time) (time.Time, time.Time, error) {
	end := now
	if untilTime != "" {
		t, err := time.Parse(time.RFC3339, untilTime)
		if err != nil {
			return time.Time{}, time.Time{}, fmt.Errorf("until_time must be an RFC3339 time")
		}
		end = t
	}
	var start time.Time
	switch {
	case sinceTime != "":
		t, err := parseFromTime(sinceTime, end)
		if err != nil {
			return time.Time{}, time.Time{}, fmt.Errorf("since_time: %v", err)
		}
		start = t
	default:
		d, _ := time.ParseDuration(since)
		if d <= 0 {
			d = time.Hour
		}
		start = end.Add(-d)
	}
	if !start.Before(end) {
		return time.Time{}, time.Time{}, fmt.Errorf("since_time must be before until_time")
	}
	if end.Sub(start) > 7*24*time.Hour {
		return time.Time{}, time.Time{}, fmt.Errorf("a range of at most 7 days")
	}
	return start, end, nil
}

// thin keeps at most n points of a series, evenly spaced, the last one always.
func thin(points []interface{}, n int) []interface{} {
	if len(points) <= n || n < 2 {
		return points
	}
	out := make([]interface{}, 0, n)
	for i := 0; i < n-1; i++ {
		out = append(out, points[i*len(points)/(n-1)])
	}
	return append(out, points[len(points)-1])
}

// handleLogSearch searches the cluster's log store (structured search, not
// LogQL) through k8s-service, which asks the cluster whether the caller may
// read pod logs there before anything is read.
func handleLogSearch(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	namespace := argString(args, "namespace", "")
	q := url.Values{}
	for arg, param := range map[string]string{"text": "q", "pod": "pod", "container": "container", "workload_kind": "workload_kind", "workload_name": "workload_name"} {
		if v := strings.TrimSpace(argString(args, arg, "")); v != "" {
			q.Set(param, v)
		}
	}
	q.Set("since", argString(args, "since", "1h"))
	limit := argInt(args, "limit", 100)
	if limit <= 0 {
		limit = 100
	}
	if limit > logLinesCap {
		limit = logLinesCap
	}
	q.Set("limit", strconv.Itoa(limit))
	q.Set("ignore_case", "true")
	if argBool(args, "regex") {
		q.Set("match", "regex")
	}
	path := "/logsearch"
	if namespace != "" {
		path = "/namespaces/" + url.PathEscape(namespace) + "/logsearch"
	}
	status, body, err := k8sServiceGet(ctx, headers, path, q)
	if err != nil {
		return "", err
	}
	if status != http.StatusOK {
		out, ok, ferr := featureFailure("logSearch", logAlternative, status, body)
		if ok {
			return out, nil
		}
		return "", ferr
	}
	var reply map[string]interface{}
	if err := json.Unmarshal(body, &reply); err != nil {
		return "", fmt.Errorf("logsearch: unreadable reply: %w", err)
	}
	if lines, ok := reply["lines"].([]interface{}); ok {
		reply["returned"] = len(lines)
		maskLogLines(ctx, lines)
		if len(lines) > limit {
			reply["lines"] = lines[:limit]
			reply["truncated"] = true
		}
		cut := ""
		if reply["truncated"] == true {
			cut = cutUnknown(min(len(lines), limit), "lines, the newest", "the store stops at the limit")
		}
		addDetails(reply, cut, windowDefault(args, time.Hour, "since"), "")
		if len(lines) == 0 {
			reply["hint"] = "No log line matched in the window. Widen since, drop the text filter, or check the pod/workload name with k8s_find_resource."
			if why := logsearchEmpty(ctx, headers, path, q, args); why != "" {
				reply["empty_why"] = why
			}
		}
		if kept, _ := reply["lines"].([]interface{}); causeDiscovery() && len(kept) > 0 {
			addLogShapes(ctx, headers, reply, kept, time.Now())
		}
	}
	reply["namespace"] = namespaceOrAll(namespace)
	return logAnswer(reply)
}

func namespaceOrAll(namespace string) string {
	if namespace == "" {
		return "all namespaces"
	}
	return namespace
}

const issuesNotReadNote = "The lists in not_read could not be read: what they hold is not counted, not zero. counts and total are of the other lists only, so an empty answer does not say that nothing is failing."

// refusedElsewhere says whether an unread list's row names the namespaces it was refused in (a limited grant's) and
// namespace is none of them.
func refusedElsewhere(row map[string]interface{}, namespace string) bool {
	names, _ := row["namespaces"].([]interface{})
	return namespace != "" && len(names) > 0 && !slices.Contains(names, interface{}(namespace))
}

// handleIssues returns the dashboard's issue check — pods, workloads, nodes,
// PVCs and Warning events in one pass — narrowed to a namespace, the caller's
// granted namespaces, or a severity.
func handleIssues(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	namespace := argString(args, "namespace", "")
	severity := strings.ToLower(argString(args, "severity", ""))
	q := url.Values{}
	if w := argInt(args, "window_minutes", 0); w > 0 {
		q.Set("window", strconv.Itoa(w))
	}
	askSince(q)
	askEndpoints(q)
	askDiscovery(q)
	askEnded(q)
	askNamespace(q, namespace)
	if err := askSymptomStart(args, q, time.Now()); err != nil {
		return "", err
	}
	shapeTo := issuesShapeChars(args)
	if shapeTo > 0 {
		q.Set("with_shape", "true")
	}
	status, body, err := k8sServiceGet(ctx, headers, "/issues", q)
	if err != nil {
		return "", err
	}
	if status != http.StatusOK {
		out, ok, ferr := featureFailure("issues", "", status, body)
		if ok {
			return out, nil
		}
		return "", ferr
	}
	var reply struct {
		WindowMinutes int                      `json:"window_minutes"`
		GeneratedAt   string                   `json:"generated_at"`
		Issues        []map[string]interface{} `json:"issues"`
		Created       map[string]string        `json:"namespaces_created"`
	}
	if err := json.Unmarshal(body, &reply); err != nil {
		return "", fmt.Errorf("issues: unreadable reply: %w", err)
	}
	scope := scopedNamespaces(ctx)
	inScope := func(ns string) bool {
		if namespace != "" {
			return ns == namespace
		}
		if len(scope) == 0 {
			return true
		}
		for _, s := range scope {
			if s == ns {
				return true
			}
		}
		return false
	}
	counts := map[string]int{"critical": 0, "warning": 0, "info": 0}
	kept := make([]map[string]interface{}, 0, len(reply.Issues))
	notRead := map[string]string{}
	endedNotChecked := ""
	for _, issue := range reply.Issues {
		ns, _ := issue["namespace"].(string)
		sev, _ := issue["severity"].(string)
		// A list that could not be read holds no object and says the answer is partial, as on the screen: a row where the
		// answer is not narrowed, else its name in not_read. The nodes are no part of a namespace's answer, read or not, nor
		// of a grant's that is limited to namespaces, which never lists them; nor is a list refused in other namespaces only.
		unread := issue["kind"] == "Collector"
		// the rows were read: only whether they are over was not, which is no list and no row
		if unread && issue["reason"] == "EndedNotChecked" {
			if !refusedElsewhere(issue, namespace) {
				endedNotChecked, _ = issue["message"].(string)
			}
			continue
		}
		if unread && (namespace != "" || (severity != "" && sev != severity)) {
			if list, _ := issue["name"].(string); (list != "nodes" || (namespace == "" && len(scope) == 0)) && !refusedElsewhere(issue, namespace) {
				notRead[list], _ = issue["message"].(string)
			}
			continue
		}
		if (!inScope(ns) && !unread) || (severity != "" && sev != severity) {
			continue
		}
		counts[sev]++
		kept = append(kept, issue)
	}
	listedLast := ""
	if pastHints() {
		kept, listedLast = policyViolationsLast(kept, len(notRead) == 0 && severity == "")
	}
	if shapeTo > 0 {
		return shapedIssuesAnswer(reply.WindowMinutes, reply.GeneratedAt, namespace, scope, kept, notRead, endedNotChecked, listedLast, reply.Created, shapeTo)
	}
	total := len(kept)
	truncated := false
	if len(kept) > issuesCap {
		kept = kept[:issuesCap]
		truncated = true
	}
	result := map[string]interface{}{
		"window_minutes": reply.WindowMinutes,
		"generated_at":   reply.GeneratedAt,
		"namespace":      namespaceOrAll(namespace),
		"counts":         counts,
		"total":          total,
		"issues":         kept,
	}
	if len(scope) > 0 && namespace == "" {
		result["namespace"] = scope
	}
	if truncated {
		result["truncated"] = true
	}
	if len(notRead) > 0 {
		result["not_read"] = notRead
		result["not_read_note"] = issuesNotReadNote
	} else if total == 0 {
		result["hint"] = "Nothing is failing in the checked scope right now (pods, workloads, nodes, PVCs, Warning events in the window)."
	}
	if endedNotChecked != "" {
		result["ended_not_checked"] = endedNotChecked
	}
	if listedLast != "" {
		result["listed_last"] = listedLast
	}
	noteBackground(result, kept)
	noteWiring(result, kept)
	noteChanges(result, kept)
	return marshalOrdered(result, []string{"not_read", "not_read_note", "listed_last", "wiring_note", "changes_note"}, nil)
}
