// The empty-result line that knows Kubernetes, with AI_EMPTY_RESULT_KUBE (chart ai.emptyResultKube, which needs
// ai.emptyResultWhy): a metric, log or trace query that names a namespace or a pod gets that name held against the
// cluster, as the person who asked. A namespace the cluster does not have is said with the readable namespaces whose
// names are alike; a pod that is not there is said with the pods of the same workload that are (a rollout, a restart
// or a scale gives pods new names, and what was recorded under the old name stays under it); a log store that labels
// its streams k8s_namespace_name, k8s_pod_name or k8s_container_name is said to when the selector wrote namespace, pod
// or container. A namespace the person may not read is never named, and nothing is said of it. Two reads at most for
// one empty answer, a failed one adds nothing. Off, the answers and the reads are as they were.

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/config"
)

// emptyResultWhyKube is AI_EMPTY_RESULT_KUBE by the one switch rule, read at each answer; the first step's switch has to
// be on too.
func emptyResultWhyKube() bool {
	return emptyResultWhy() && config.EnvSwitch("AI_EMPTY_RESULT_KUBE")
}

const (
	kubePodsShown = 3
	kubeNamespace = 3
)

// kubeInput is what a query names of the cluster: a namespace and a pod by exact name, and the label names a log
// selector wrote that a store may spell another way (namespace for k8s_namespace_name).
type kubeInput struct {
	namespace string
	pod       string
	// synonyms are the labels written as namespace, pod or container in a log selector.
	synonyms []string
	// labelsPath and window read the log store's label names (set for a log query only).
	labelsPath string
	window     url.Values
}

var promEquality = regexp.MustCompile(`^\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*"((?:[^"\\]|\\.)*)"\s*$`)

// selectorEqualities are the label = "value" matchers of a selector text (exact matches only).
func selectorEqualities(text string) map[string]string {
	open, closeAt := strings.Index(text, "{"), strings.LastIndex(text, "}")
	if open < 0 || closeAt < open {
		return nil
	}
	inside := text[open+1 : closeAt]
	out := map[string]string{}
	start := 0
	for i := 0; i <= len(inside); i++ {
		if i < len(inside) && (inside[i] == '"' || inside[i] == '\'' || inside[i] == '`') {
			i = skipPromString(inside, i) - 1
			continue
		}
		if i == len(inside) || inside[i] == ',' {
			if m := promEquality.FindStringSubmatch(inside[start:i]); m != nil {
				out[m[1]] = m[2]
			}
			start = i + 1
		}
	}
	return out
}

var (
	kubeNamespaceLabels = []string{"namespace", "exported_namespace", "k8s_namespace_name"}
	kubePodLabels       = []string{"pod", "pod_name", "exported_pod", "k8s_pod_name"}
	// logStoreLabelOf maps a short label name to the one a log store of OpenTelemetry's naming uses.
	logStoreLabelOf = map[string]string{"namespace": "k8s_namespace_name", "pod": "k8s_pod_name", "container": "k8s_container_name"}
)

func firstEquality(eq map[string]string, labels []string) string {
	for _, l := range labels {
		if v := eq[l]; v != "" {
			return v
		}
	}
	return ""
}

// kubeInputFromPromQL reads the namespace and the pod a PromQL text names exactly: the pod with the namespace of its own
// selector, else the first namespace named (a pod in the namespace of another selector is no pod named there).
func kubeInputFromPromQL(promql string) kubeInput {
	var in kubeInput
	for _, s := range promSelectors(promql) {
		eq := selectorEqualities(s.text)
		if pod := firstEquality(eq, kubePodLabels); pod != "" {
			return kubeInput{namespace: firstEquality(eq, kubeNamespaceLabels), pod: pod}
		}
		if in.namespace == "" {
			in.namespace = firstEquality(eq, kubeNamespaceLabels)
		}
	}
	return in
}

// kubeInputFromLogQL reads the same from a log selector, with the tool's namespace argument as the fallback, and
// notes the short label names the selector wrote.
func kubeInputFromLogQL(logql, namespaceArg string, window url.Values) kubeInput {
	in := kubeInputFromPromQL(logql)
	if in.namespace == "" {
		in.namespace = namespaceArg
	}
	for _, s := range promSelectors(logql) {
		for _, l := range s.labels {
			if _, ok := logStoreLabelOf[l]; ok {
				in.synonyms = append(in.synonyms, l)
			}
		}
	}
	in.labelsPath = "/logsearch/labels"
	if namespaceArg != "" {
		in.labelsPath = "/namespaces/" + url.PathEscape(namespaceArg) + in.labelsPath
	}
	in.window = window
	return in
}

var (
	traceNamespaceAttr = regexp.MustCompile(`resource\.k8s\.namespace\.name\s*=\s*"([^"]+)"`)
	tracePodAttr       = regexp.MustCompile(`resource\.k8s\.pod\.name\s*=\s*"([^"]+)"`)
)

// kubeInputFromTraceQL reads the namespace and the pod a TraceQL text names by resource attribute.
func kubeInputFromTraceQL(traceql, namespaceArg string) kubeInput {
	in := kubeInput{namespace: namespaceArg}
	if m := traceNamespaceAttr.FindStringSubmatch(traceql); m != nil && in.namespace == "" {
		in.namespace = m[1]
	}
	if m := tracePodAttr.FindStringSubmatch(traceql); m != nil {
		in.pod = m[1]
	}
	return in
}

// namespaceState says whether the person's own read of a namespace found it, found it absent ("NotFound" from the API
// server) or was refused or failed (neither, and nothing is then said of it).
func namespaceState(ctx context.Context, headers http.Header, namespace string) (exists, notFound bool) {
	ctx, cancel := context.WithTimeout(ctx, whyReadTimeout)
	defer cancel()
	_, err := runKubectl(ctx, headers, "get", "namespace", namespace, "-o", "name")
	switch {
	case err == nil:
		return true, false
	case strings.Contains(err.Error(), "NotFound") && !strings.Contains(err.Error(), "forbidden"):
		return false, true
	}
	return false, false
}

// longestWord is the longest dash-separated word of a name, for a search by part.
func longestWord(name string) string {
	best := ""
	for _, p := range strings.FieldsFunc(strings.ToLower(name), func(r rune) bool { return r == '-' || r == '_' || r == '.' }) {
		if len(p) > len(best) {
			best = p
		}
	}
	return best
}

type kubePod struct {
	name    string
	created string
}

// podsOfStem reads the pod rows whose name holds the stem (limited to a namespace when given), within the read time.
// ok is false when the pods could not be read. exact says a row has the name asked for, found among all the rows read
// before any is left out; cut says the store held more rows than were read, so the absence of a name proves nothing;
// newest are the kubePodsShown rows made last.
func podsOfStem(ctx context.Context, headers http.Header, namespace, stem, name string) (newest []kubePod, exact, cut, ok bool) {
	ctx, cancel := context.WithTimeout(ctx, whyReadTimeout)
	defer cancel()
	q := url.Values{"q": {stem}, "limit": {"50"}, "sort": {"age"}}
	if namespace != "" {
		q.Set("namespace", namespace)
	}
	p, refusal, err := podPage(ctx, headers, q)
	if err != nil || refusal != "" {
		return nil, false, false, false
	}
	for _, it := range p.Items {
		if it.Name == name {
			exact = true
		}
		// the search matches a row's namespace, node and address too: only a name that holds the stem is one of its pods
		if !strings.Contains(strings.ToLower(it.Name), strings.ToLower(stem)) {
			continue
		}
		newest = append(newest, kubePod{name: it.Name, created: it.CreatedAt})
	}
	sort.SliceStable(newest, func(i, j int) bool { return newest[i].created > newest[j].created })
	if len(newest) > kubePodsShown {
		newest = newest[:kubePodsShown]
	}
	return newest, exact, p.Total > len(p.Items), true
}

// mayReadNamespaces is the gate of the screen's namespace list (resource.objects.read) as the person holds it in this
// cluster; a call with no person to ask is not let through.
func mayReadNamespaces(ctx context.Context) bool {
	payload, ok := auth.FromContext(ctx)
	return ok && holdsForTool(payload, auth.PermObjectsRead, clusterIDFromCtx(ctx))
}

// kubeWhy is the line for the names a query holds against the cluster, with a leading space ("" when nothing is
// said). Reads (two at most): the log store's label names, the namespace, the pods.
func kubeWhy(ctx context.Context, headers http.Header, in kubeInput) string {
	// the names come from the text of a query, and a namespace goes to kubectl as an argument: only names of the shape
	// Kubernetes gives them are held against the cluster (argcheck.go), anything else is left unsaid
	if in.namespace != "" && checkDNSLabel("namespace", in.namespace) != nil {
		in.namespace = ""
		in.pod = "" // a pod of a namespace that could not be named is not looked for in all of them
	}
	if in.pod != "" && (len(in.pod) > dns1123SubdomainMaxLength || !dns1123SubdomainRe.MatchString(in.pod)) {
		in.pod = ""
	}
	w := newWhyReads(ctx, headers)
	var out []string

	if len(in.synonyms) > 0 && in.labelsPath != "" {
		if body, ok := w.get(in.labelsPath, in.window); ok {
			var reply struct {
				Values []string `json:"values"`
			}
			if json.Unmarshal(body, &reply) == nil {
				have := map[string]bool{}
				for _, v := range reply.Values {
					have[v] = true
				}
				seen := map[string]bool{}
				for _, s := range in.synonyms {
					target := logStoreLabelOf[s]
					if !seen[s] && have[target] && !have[s] {
						seen[s] = true
						out = append(out, "This log store labels its streams "+target+", not "+s+": write "+target+" in the selector.")
					}
				}
			}
		}
	}

	nsOK := in.namespace == ""
	if in.namespace != "" && !mayReadNamespaces(ctx) {
		out = append(out, "Whether the namespace "+in.namespace+" is in the cluster could not be checked.")
	} else if in.namespace != "" && w.left > 0 {
		w.left--
		exists, notFound := namespaceState(ctx, headers, in.namespace)
		switch {
		case exists:
			nsOK = true
		case notFound:
			line := "The namespace " + in.namespace + " is not in the cluster."
			// the search for similar names is a read of the budget: one kubectl run, or one for each namespace of a
			// limited grant (at most as many as the budget has left), each within the read time
			if needle := longestWord(in.namespace); len(needle) >= 3 && w.left > 0 {
				grant := scopedNamespaces(ctx)
				most := kubeNamespace
				if len(grant) > 0 {
					most = min(most, w.left)
					w.left = 0
				} else {
					w.left--
				}
				rctx, cancel := context.WithTimeout(ctx, whyReadTimeout)
				names, _ := namespacesNamed(rctx, headers, needle, grant, most)
				cancel()
				if len(names) > 0 {
					line += " Namespaces you can read with a similar name: " + strings.Join(names, ", ") + "."
				}
			}
			out = append(out, line)
		}
	}

	if in.pod != "" && nsOK && w.left > 0 {
		w.left--
		stem := stripHash(in.pod)
		if pods, exact, cut, ok := podsOfStem(ctx, headers, in.namespace, stem, in.pod); ok {
			if !exact && !cut {
				where := "the namespaces you can read"
				if in.namespace != "" {
					where = "the namespace " + in.namespace
				}
				line := "There is no pod named " + in.pod + " in " + where + " now."
				if len(pods) > 0 {
					var each []string
					for _, p := range pods {
						each = append(each, fmt.Sprintf("%s (created %s)", p.name, p.created))
					}
					line += " Pods whose name holds " + stem + ": " + strings.Join(each, ", ") + "; a rollout, restart or scale gives pods new names, and what was recorded under the old name stays under it."
				} else {
					line += " No pod name holds " + stem + "."
				}
				out = append(out, line)
			}
		}
	}

	if len(out) == 0 {
		return ""
	}
	return " Kubernetes: " + strings.Join(out, " ")
}

// kubeWindow is a log query's window as a read of the store's labels takes it.
func kubeWindow(start, end time.Time) url.Values {
	return url.Values{"start": {start.UTC().Format(time.RFC3339)}, "end": {end.UTC().Format(time.RFC3339)}, "limit": {strconv.Itoa(promValuesCap)}}
}

// tracesEmptyWhy is the empty_why of an empty traces_search or traces_metrics: what the window's attribute list says
// (ai.emptyResultWhyRead) and what the cluster says of the namespace and the pod the query names (ai.emptyResultKube),
// "" when both are off or neither says anything.
func tracesEmptyWhy(ctx context.Context, headers http.Header, namespace, traceql string, window url.Values) string {
	why := ""
	if emptyResultWhyRead() {
		why += tracesMoreWhy(ctx, headers, namespace, traceql, window)
	}
	if emptyResultWhyKube() {
		why += kubeWhy(ctx, headers, kubeInputFromTraceQL(traceql, namespace))
	}
	return why
}

// logsearchEmpty is the empty_why of an empty logsearch: the search again without its text filter
// (ai.emptyResultWhyRead, only when a text filter was given) and what the cluster says of the namespace and the pod
// the search names (ai.emptyResultKube).
func logsearchEmpty(ctx context.Context, headers http.Header, path string, q url.Values, args map[string]interface{}) string {
	why := ""
	if emptyResultWhyRead() && q.Get("q") != "" {
		why = logsearchEmptyWhy(ctx, headers, path, q)
	}
	if emptyResultWhyKube() {
		in := kubeInput{namespace: argString(args, "namespace", ""), pod: argString(args, "pod", "")}
		if more := kubeWhy(ctx, headers, in); more != "" {
			if why == "" {
				why = "No log line matched in the window."
			}
			why += more
		}
	}
	return why
}
