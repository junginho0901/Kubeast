// kubectl failures the model can act on come back as a JSON result
// ({"status": "not_found", ...}) instead of an error string. The cheap
// follow-up — does the namespace exist, which names are close — is done here
// in one extra kubectl call, so the model does not spend two or three rounds
// guessing namespaces and spellings. A caller whose grant is limited to
// namespaces only sees names from those namespaces.

package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/config"
)

var (
	// kubectl get/describe print "Error from server (NotFound): pods "x" not found";
	// kubectl logs prints "error: error from server (NotFound): pods "x" not found in namespace "ns"".
	reNotFound        = regexp.MustCompile(`(?i)error from server \(NotFound\): ([a-z0-9.-]+) "([^"]+)" not found`)
	reUnknownKind     = regexp.MustCompile(`the server doesn't have a resource type "([^"]+)"`)
	reNoPrevious      = regexp.MustCompile(`previous terminated container "([^"]+)" in pod "([^"]+)" not found`)
	reChooseContainer = regexp.MustCompile(`a container name must be specified for pod ([^,]+), choose one of: \[([^\]]*)\]`)
	reMetricsMissing  = regexp.MustCompile(`Metrics API not available|metrics\.k8s\.io`)
	reForbidden       = regexp.MustCompile(`(?i)error from server \(Forbidden\): (.*)`)
	// The kubelet's own words in place of a container's log. It has answered 200 before it looks for the log, so what then
	// keeps it from one is the answer's text: the errors of its GetContainerLogs and of ReadLogs (k8s.io/cri-client/pkg/logs),
	// the same from Kubernetes 1.24 to 1.37 whatever the container runtime, whose own error they leave out. The second are of
	// the pod's own log file, <namespace>_<pod>_<uid>/<container>/<restart>.log.
	reNoContainer = regexp.MustCompile(`^unable to retrieve container logs for [\w.+-]+://[0-9a-f]{64}$`)
	reNoLogFile   = regexp.MustCompile(`^failed to (?:try resolving symlinks in path|open log file|tail -?\d+ lines of log file|seek -?\d+ in log file|read log file) ` +
		`"[^"]*[/\\]([a-z0-9-]+_[a-z0-9.-]+)_[0-9a-f-]{32,36}[/\\]+[a-z0-9-]+[/\\]+\d+\.log": .+$`)
	// What kubectl logs says first, on stderr, when no container was named, and what --prefix puts before a container's line.
	reDefaulted = regexp.MustCompile(`^(?:Default container name "[^"\n]*" not found in pod [^\n]*\n)?(?:Defaulted container "([^"\n]+)" out of: [^\n]*\n)?`)
	reLogPrefix = regexp.MustCompile(`\[pod/[^/\]\s]+/([^\]\s]+)\] `)
	// What ends kubectl logs at a container without a previous run, what --ignore-errors prints of it instead (after the
	// text of a line too), and the time --timestamps puts before a line.
	reEndsNoPrevious  = regexp.MustCompile(noPrevious + `$`)
	reNoPreviousLine  = regexp.MustCompile(`error: ` + noPrevious + `\n$`)
	reNoPreviousAfter = regexp.MustCompile(`[^\n]error: ` + noPrevious + `\n`)
	// The same of a container the kubelet has no log of yet.
	reEndsNoLogYet  = regexp.MustCompile(noLogYet + `$`)
	reNoLogYetLine  = regexp.MustCompile(`error: ` + noLogYet + `\n$`)
	reNoLogYetAfter = regexp.MustCompile(`[^\n]error: ` + noLogYet + `\n`)
	reLineTime      = regexp.MustCompile(`(^|\n|\[pod/[^/\]\s]+/[^\]\s]+\] )\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+(?:Z|[+-]\d\d:\d\d) `)
	// The lines of podContainers' output: a container, and one that has the log asked for.
	rePodContainer = regexp.MustCompile(`(?m)^container/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)$`)
	rePodLogged    = regexp.MustCompile(`(?m)^logged/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)/.`)
	// A ReplicaSet pod template hash or a pod's random suffix: 5–10 characters
	// from Kubernetes' safe-encoding alphabet (no vowels, so "cache" or "redis"
	// are not stripped).
	reHashSuffix = regexp.MustCompile(`-[bcdfghjklmnpqrstvwxz2456789]{5,10}$`)
)

// What the kubelet says of a container it has no previous log of, and of one it has no log of yet (kubelet_pods.go
// validateContainerLogStatus): the container, the pod, and why, whose reason is one word of its own but for the two it spells out.
const (
	containerInPod = `container "([a-z0-9-]{1,63})" in pod "([a-z0-9.-]{1,253})"`
	noPrevious     = `previous terminated ` + containerInPod + ` not found`
	noLogYet       = containerInPod + ` is (waiting to start(?:: ?(?:image can't be pulled|trying and failing to pull image|[A-Za-z0-9]{0,64})| - no logs yet)|not available|terminated)`
)

// candidateListCap bounds the names scanned for suggestions.
const candidateListCap = 5000

// kubectlFailure is a kubectl error the model can act on.
type kubectlFailure struct {
	Status     string
	Kind       string
	Name       string
	Containers []string
}

// classifyKubectlFailure reads the kubectl error text.
func classifyKubectlFailure(err error) (kubectlFailure, bool) {
	if err == nil {
		return kubectlFailure{}, false
	}
	text := err.Error()
	if m := reNoPrevious.FindStringSubmatch(text); m != nil {
		return kubectlFailure{Status: "no_previous", Kind: "pods", Name: m[2], Containers: []string{m[1]}}, true
	}
	if m := reChooseContainer.FindStringSubmatch(text); m != nil {
		return kubectlFailure{Status: "container_required", Kind: "pods", Name: strings.TrimSpace(m[1]), Containers: strings.Fields(m[2])}, true
	}
	if m := reNotFound.FindStringSubmatch(text); m != nil {
		return kubectlFailure{Status: "not_found", Kind: m[1], Name: m[2]}, true
	}
	if m := reUnknownKind.FindStringSubmatch(text); m != nil {
		return kubectlFailure{Status: "unknown_kind", Kind: m[1]}, true
	}
	if reMetricsMissing.MatchString(text) {
		return kubectlFailure{Status: "unavailable", Kind: "metrics-server"}, true
	}
	if m := reForbidden.FindStringSubmatch(text); m != nil {
		return kubectlFailure{Status: "forbidden", Name: strings.TrimSpace(m[1])}, true
	}
	return kubectlFailure{}, false
}

// reKubectlSays is how what kubectl fails with begins (kubectl util.StandardErrorMessage and its default).
var reKubectlSays = regexp.MustCompile(`Error from server(?: \([A-Za-z]+\))?: |error: |Unable to connect to the server|The connection to the server `)

// reLogBroke is how kubectl logs ends when the connection does in the middle of a log, whose lines come before it.
var reLogBroke = regexp.MustCompile(`error: (?:unexpected EOF|context (?:canceled|deadline exceeded)|(?:stream error|http2|net/http|http): .*|read tcp .*)$`)

// logFailure is a failed kubectl logs without the lines of the containers it read before it failed, which are no failure:
// what it failed with comes last, on the line of a log's last line where that has no end.
func logFailure(err error) error {
	text, ran := strings.CutPrefix(err.Error(), "kubectl failed: ")
	if !ran {
		return err
	}
	if i := strings.LastIndex(text, truncatedMarkerLead); i >= 0 {
		text = text[:i]
	}
	text = text[len(reDefaulted.FindString(text)):]
	last := text[strings.LastIndex(text, "\n")+1:]
	lead, says := reKubectlSays.FindStringIndex(text), reKubectlSays.FindAllStringIndex(last, -1)
	switch begins := lead != nil && lead[0] == 0 && !reLogBroke.MatchString(last); {
	case begins && len(says) > 0 && says[0][0] == 0:
		text = last
	case begins: // it says it in several lines, with no log before them
	case len(says) > 0:
		text = last[says[len(says)-1][0]:]
	default:
		text = "" // it was stopped
	}
	return errors.New("kubectl failed: " + text)
}

// metricsAbsentWithPrometheus is the alternative of a metrics-server that is not there, where the cluster has a Prometheus
// (AI_METRICS_ABSENT_PROMETHEUS): no metric name or number in it, the model finds the names itself.
const metricsAbsentWithPrometheus = "This cluster has no metrics-server. Prometheus is connected: read container CPU, memory and throttling from its container series with prometheus_query (find names with prometheus_metrics). Use k8s_describe_resource for requests and limits."

// metricsAbsentPrometheus is AI_METRICS_ABSENT_PROMETHEUS by the one switch rule (chart ai.metricsAbsentPrometheus), read at each call.
func metricsAbsentPrometheus() bool { return config.EnvSwitch("AI_METRICS_ABSENT_PROMETHEUS") }

// prometheusConnected asks k8s-service whether this cluster has a Prometheus that answers (the status route of the
// Prometheus screens, as the caller): only a clear yes counts, a refusal or a failure reads as none.
func prometheusConnected(ctx context.Context, headers http.Header) bool {
	if len(scopedNamespaces(ctx)) > 0 && !config.EnvSwitch(promNamespaceScopedReadsEnv) {
		return false // prometheus_query is refused to such a grant, so it is not the way to read usage for it
	}
	status, body, err := k8sServiceGet(ctx, headers, "/prometheus/status", nil)
	if err != nil || status != http.StatusOK {
		return false
	}
	var reply struct {
		Available  bool `json:"available"`
		Unanswered bool `json:"unanswered"` // kept although it did not answer
	}
	return json.Unmarshal(body, &reply) == nil && reply.Available && !reply.Unanswered
}

// defaultOnlyNote: kubectl given no -n reads "default" alone, which "not found" must not hide.
const defaultOnlyNote = "no namespace was given, so only default was looked in: it may be in another namespace"

// failureResult turns a classified kubectl failure into the tool's JSON
// result. ok is false when the error is not one the model can act on.
func failureResult(ctx context.Context, headers http.Header, err error, kind, name, namespace string) (string, bool) {
	f, ok := classifyKubectlFailure(err)
	if !ok {
		return "", false
	}
	var result map[string]interface{}
	switch f.Status {
	case "not_found":
		if kind == "" {
			kind = f.Kind
		}
		if name == "" {
			name = f.Name
		}
		result = map[string]interface{}{
			"status":    "not_found",
			"kind":      f.Kind,
			"name":      name,
			"namespace": namespace,
		}
		if namespace != "" {
			setNamespaceExists(ctx, headers, result, namespace)
		}
		candidates, scope, truncated, unread := listNames(ctx, headers, kind, scopedNamespaces(ctx), name)
		result["similar"] = similarNames(name, candidates)
		setSearched(result, scope, truncated, unread)
		if namespace == "" && typeScope(kind) == scopeNamespaced {
			switch {
			case slices.ContainsFunc(candidates, func(c namedObject) bool { return c.Name == name && c.Namespace != "default" }):
				result["namespace"], result["note"] = "default", otherNamespaceNote
			case unread == "" && !truncated && !slices.ContainsFunc(candidates, func(c namedObject) bool { return c.Name == name }):
				result["note"] = nowhereNote
			default:
				result["namespace"], result["note"] = "default", defaultOnlyNote
			}
		}
		result["hint"] = notFoundHint(kind, result["similar"].([]map[string]string))
	case "unknown_kind":
		result = map[string]interface{}{
			"status":        "unknown_kind",
			"kind":          f.Kind,
			"similar_kinds": similarKinds(ctx, headers, f.Kind),
			"hint":          "The cluster has no such resource type. Use one of similar_kinds, or call k8s_get_available_api_resources for the full list.",
		}
	case "no_previous":
		result = map[string]interface{}{
			"status":    "no_previous",
			"pod":       name,
			"namespace": namespace,
			"container": f.Containers[0],
			"hint":      "The container has not restarted, so there is no previous log. Read the current log (previous=false) and the pod's events instead.",
		}
	case "container_required":
		result = map[string]interface{}{
			"status":     "container_required",
			"pod":        name,
			"namespace":  namespace,
			"containers": f.Containers,
			"hint":       "The pod has several containers. Call again with container=<one of containers>, or all_containers=true.",
		}
	case "unavailable":
		result = map[string]interface{}{
			"status":      "unavailable",
			"feature":     f.Kind,
			"reason":      strings.TrimPrefix(err.Error(), "kubectl failed: "),
			"alternative": "This cluster has no metrics-server, so CPU/memory usage is not available. Use k8s_describe_resource (requests, limits, restarts) and k8s_get_events instead, and say that usage figures are unavailable here.",
		}
		if metricsAbsentPrometheus() && prometheusConnected(ctx, headers) {
			result["alternative"] = metricsAbsentWithPrometheus
		}
	case "forbidden":
		result = map[string]interface{}{
			"status": "forbidden",
			"reason": f.Name,
			"hint":   "The cluster refused this for the signed-in user (RBAC). Tell the user what was refused; do not try another way around it.",
		}
		if strings.Contains(f.Name, cannotBeSeen) {
			result["hint"] = "Tell the user this cannot be seen in this scope. Do not say that it does not exist, and do not try another way around it. What this namespace's own objects and events say of it may be read and told."
		}
	default:
		return "", false
	}
	out, mErr := marshalJSON(result)
	if mErr != nil {
		return "", false
	}
	return out, true
}

// The other two things an exact read without a namespace can say, by what the lists of names held.
const (
	otherNamespaceNote = "no namespace was given, so only default was read; an object of this name is in another namespace (similar)"
	nowhereNote        = "no namespace was given: there is no object of this name in the searched namespaces"
)

// setSearched puts what listNames looked through in a result: nothing where nothing could be listed.
func setSearched(result map[string]interface{}, scope interface{}, truncated bool, unread string) {
	if scope != nil {
		result["searched"] = scope
	}
	if truncated {
		result["searched_truncated"] = true
	}
	if unread != "" {
		result["similar_unread"] = "names could not be listed, so similar says nothing of those not read: " + unread
	}
}

// setNamespaceExists says whether the namespace is there, and nothing of that where it could not be read.
func setNamespaceExists(ctx context.Context, headers http.Header, result map[string]interface{}, namespace string) {
	_, err := runKubectl(ctx, headers, "get", "namespace", namespace, "-o", "name")
	if err == nil {
		result["namespace_exists"] = true
		return
	}
	if f, ok := classifyKubectlFailure(err); ok && f.Status == "not_found" {
		result["namespace_exists"] = false
		return
	}
	result["namespace_unread"] = "whether the namespace exists could not be read: " + strings.TrimPrefix(err.Error(), "kubectl failed: ")
}

// scopedNamespaces returns the namespaces the caller's grant on this cluster
// is limited to; nil means the whole cluster.
func scopedNamespaces(ctx context.Context) []string {
	p, ok := auth.FromContext(ctx)
	if !ok {
		return nil
	}
	return p.Namespaces[clusterIDFromCtx(ctx)]
}

type namedObject struct {
	Namespace string
	Name      string
}

// listNames lists kind across the scope (all namespaces, or the granted ones)
// as namespace/name pairs, for pods only the ones near the name looked for.
// scope is what the result reports as searched (nil: nothing), unread why a list could not be read.
func listNames(ctx context.Context, headers http.Header, kind string, namespaces []string, near string) ([]namedObject, interface{}, bool, string) {
	var scope interface{} = "all namespaces"
	if len(namespaces) > 0 {
		scope = namespaces
	}
	// pods from the pod rows: listing every pod with kubectl does not fit tool-server's memory on a large cluster
	if isPodsKind(kind) && near != "" {
		if out, truncated, ok := podNameCandidates(ctx, headers, near); ok {
			return out, scope, truncated, ""
		}
	}
	var out []namedObject
	truncated := false
	var failed []string // the namespaces whose list failed
	why := ""
	collect := func(namespace string, args ...string) {
		if len(out) >= candidateListCap {
			truncated = true // this namespace is not read
			return
		}
		cmd := append([]string{"get", kind}, args...)
		cmd = append(cmd, "-o", "custom-columns=NS:.metadata.namespace,NAME:.metadata.name", "--no-headers")
		text, err := runKubectl(ctx, headers, cmd...)
		if err != nil {
			failed = append(failed, namespace)
			if why == "" {
				why = strings.TrimPrefix(err.Error(), "kubectl failed: ")
			}
			return
		}
		// a list over the output limit: its last line may be a part
		if at := strings.Index(text, truncatedMarkerLead); at >= 0 {
			text = text[:strings.LastIndexByte(text[:at], '\n')+1]
			truncated = true
		}
		for _, line := range strings.Split(text, "\n") {
			fields := strings.Fields(line)
			if len(fields) < 2 {
				continue
			}
			if len(out) >= candidateListCap {
				truncated = true
				return
			}
			ns := fields[0]
			if ns == "<none>" {
				ns = ""
			}
			out = append(out, namedObject{Namespace: ns, Name: fields[1]})
		}
	}
	if len(namespaces) == 0 {
		collect("", "--all-namespaces")
		if len(failed) > 0 {
			return out, nil, truncated, why
		}
		return out, "all namespaces", truncated, ""
	}
	for _, ns := range namespaces {
		collect(ns, "-n", ns)
	}
	if len(failed) == 0 {
		return out, namespaces, truncated, ""
	}
	why = notedNames(failed) + ": " + why
	read := slices.DeleteFunc(slices.Clone(namespaces), func(ns string) bool { return slices.Contains(failed, ns) })
	if len(read) == 0 {
		return out, nil, truncated, why
	}
	return out, read, truncated, why
}

// stripHash removes a pod's ReplicaSet hash and random suffix (web-7d9f8c6b5-abcde → web).
func stripHash(name string) string {
	for i := 0; i < 2; i++ {
		next := reHashSuffix.ReplaceAllString(name, "")
		if next == "" || next == name {
			break
		}
		name = next
	}
	return name
}

// similarNames ranks candidates against the name the model asked for: same
// stem, prefix, substring, shared token, then edit distance ≤ 2. At most ten.
func similarNames(target string, candidates []namedObject) []map[string]string {
	t := strings.ToLower(stripHash(target))
	type scored struct {
		obj   namedObject
		score int
	}
	var picked []scored
	for _, c := range candidates {
		name := strings.ToLower(c.Name)
		stem := strings.ToLower(stripHash(c.Name))
		score := -1
		switch {
		case name == strings.ToLower(target) || stem == t:
			score = 0
		case strings.HasPrefix(stem, t) || strings.HasPrefix(t, stem):
			score = 1
		case strings.Contains(stem, t) || strings.Contains(t, stem):
			score = 2
		case sharesToken(stem, t):
			score = 3
		case editDistanceAtMost(stem, t, 2):
			score = 4
		}
		if score >= 0 {
			picked = append(picked, scored{c, score})
		}
	}
	sort.Slice(picked, func(i, j int) bool {
		if picked[i].score != picked[j].score {
			return picked[i].score < picked[j].score
		}
		if picked[i].obj.Namespace != picked[j].obj.Namespace {
			return picked[i].obj.Namespace < picked[j].obj.Namespace
		}
		return picked[i].obj.Name < picked[j].obj.Name
	})
	out := make([]map[string]string, 0, 10)
	for _, p := range picked {
		if len(out) == 10 {
			break
		}
		entry := map[string]string{"name": p.obj.Name}
		if p.obj.Namespace != "" {
			entry["namespace"] = p.obj.Namespace
		}
		out = append(out, entry)
	}
	return out
}

func tokens(s string) []string {
	return strings.FieldsFunc(s, func(r rune) bool { return r == '-' || r == '.' || r == '_' })
}

// sharesToken: the two names have a token of three or more characters in common.
func sharesToken(a, b string) bool {
	seen := map[string]bool{}
	for _, t := range tokens(a) {
		if len(t) >= 3 {
			seen[t] = true
		}
	}
	for _, t := range tokens(b) {
		if len(t) >= 3 && seen[t] {
			return true
		}
	}
	return false
}

// editDistanceAtMost reports whether the Levenshtein distance is ≤ limit.
func editDistanceAtMost(a, b string, limit int) bool {
	if a == "" || b == "" {
		return false
	}
	if d := len(a) - len(b); d > limit || d < -limit {
		return false
	}
	prev := make([]int, len(b)+1)
	cur := make([]int, len(b)+1)
	for j := range prev {
		prev[j] = j
	}
	for i := 1; i <= len(a); i++ {
		cur[0] = i
		rowMin := cur[0]
		for j := 1; j <= len(b); j++ {
			cost := 1
			if a[i-1] == b[j-1] {
				cost = 0
			}
			cur[j] = min(prev[j]+1, cur[j-1]+1, prev[j-1]+cost)
			rowMin = min(rowMin, cur[j])
		}
		if rowMin > limit {
			return false
		}
		prev, cur = cur, prev
	}
	return prev[len(b)] <= limit
}

// isNoLog reports whether what kubectl printed of one container is the kubelet's own words in place of its log: they have
// no line end, and a file they name is the pod's own. A log's last line may have no end either (podLogRead.wrote).
func isNoLog(text, namespace, pod string) bool {
	if reNoContainer.MatchString(text) {
		return true
	}
	m := reNoLogFile.FindStringSubmatch(text)
	return m != nil && m[1] == namespace+"_"+pod
}

// noLogOf reads what kubectl logs printed as the kubelet's own words in place of a log and nothing else: the containers
// ("" where none was named) and the first one's words. ok is false of an answer that holds a line of any container.
func noLogOf(out, namespace, pod, container string, allContainers bool) (containers []string, words string, ok bool) {
	if strings.Contains(out, "\n") {
		return nil, "", false
	}
	if !allContainers {
		return []string{container}, out, isNoLog(out, namespace, pod)
	}
	marks := reLogPrefix.FindAllStringSubmatchIndex(out, -1)
	if len(marks) == 0 || marks[0][0] != 0 {
		return nil, "", false
	}
	wordsOf := map[string]string{}
	for i, m := range marks {
		end := len(out)
		if i+1 < len(marks) {
			end = marks[i+1][0]
		}
		if !isNoLog(out[m[1]:end], namespace, pod) {
			return nil, "", false
		}
		wordsOf[out[m[2]:m[3]]] = out[m[1]:end]
	}
	for name := range wordsOf {
		containers = append(containers, name)
	}
	sort.Strings(containers)
	return containers, wordsOf[containers[0]], true
}

// noLogResult is the answer of a log read that noLogOf read as none: kubectl ended with 0, and no line was read. known is
// false where the pod's other containers, which left nothing in what kubectl printed, are not known.
func (l *podLogRead) noLogResult(containers []string, words string, known bool) (string, error) {
	result := map[string]interface{}{"status": "no_log", "pod": l.pod, "namespace": l.namespace, "reason": words}
	log := "This container's log is gone"
	switch {
	case l.allContainers && l.previous:
		log = "The previous log of each container listed is gone"
	case l.allContainers:
		log = "The log of each container listed is gone"
	case l.previous:
		log = "The previous container's log is gone"
	}
	if l.allContainers {
		result["containers"] = containers
	} else if containers[0] != "" {
		result["container"] = containers[0]
	}
	hint := log + " or cannot be read: the kubelet answered with reason in its place, so no line was read. " + l.goneElsewhere()
	if len(l.past) > 0 {
		hint += " " + l.noLogOfPast()
	}
	if !known {
		hint += " Any other container of the pod gave no line."
	}
	result["hint"] = hint
	return marshalJSON(result)
}

// goneElsewhere says what to read in place of a log that is gone.
func (l *podLogRead) goneElsewhere() string {
	instead := "the pod's events and its state (k8s_describe_resource: reason, exit code) instead, or the run before a restart (previous=true)"
	if l.previous {
		instead = "the current log (previous=false), the pod's events and its last state (k8s_describe_resource: reason, exit code) instead"
	}
	return "Read " + instead + "; a log store's tools (where offered) may still hold its lines."
}

// noLogOfPast names the containers kubectl was run past.
func (l *podLogRead) noLogOfPast() string {
	if l.previous {
		return "No previous log of " + strings.Join(l.past, ", ") + " (not restarted)."
	}
	each := make([]string, len(l.past))
	for i, name := range l.past {
		each[i] = name + " (" + l.why[name] + ")"
	}
	return "No log of " + strings.Join(each, ", ") + "."
}

func notFoundHint(kind string, similar []map[string]string) string {
	base := "No object with that exact name"
	if len(similar) > 0 {
		base += "; similar lists the closest names in the searched namespaces"
	}
	if strings.HasPrefix(kind, "pod") {
		return base + ". Pod names carry a ReplicaSet hash suffix, so use the owner (Deployment/StatefulSet) name, a label selector, or k8s_find_resource with a name fragment."
	}
	return base + ". Check the namespace and spelling, or call k8s_find_resource with a name fragment or label (it searches several kinds across namespaces)."
}

// similarKinds suggests resource types close to an unknown one from kubectl api-resources.
func similarKinds(ctx context.Context, headers http.Header, kind string) []string {
	text, err := runKubectl(ctx, headers, "api-resources", "--no-headers", "-o", "name")
	if err != nil {
		return []string{}
	}
	var names []namedObject
	for _, line := range strings.Split(text, "\n") {
		if n := strings.TrimSpace(line); n != "" {
			names = append(names, namedObject{Name: n})
		}
	}
	// api-resources prints plural.group; match on the plural alone too.
	want := strings.ToLower(strings.TrimSuffix(kind, "s"))
	out := []string{}
	for _, m := range similarNames(kind, names) {
		out = append(out, m["name"])
	}
	if len(out) == 0 {
		for _, n := range names {
			plural := strings.SplitN(n.Name, ".", 2)[0]
			if editDistanceAtMost(strings.TrimSuffix(plural, "s"), want, 2) {
				out = append(out, n.Name)
			}
		}
	}
	if len(out) > 10 {
		out = out[:10]
	}
	return out
}

// explainFailure is failureResult for handlers that know the object they asked for.
func explainFailure(ctx context.Context, headers http.Header, err error, kind, name, namespace string) (string, error) {
	if res, ok := failureResult(ctx, headers, err, kind, name, namespace); ok {
		return res, nil
	}
	return "", err
}
