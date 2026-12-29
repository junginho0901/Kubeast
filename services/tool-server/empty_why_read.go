// The second step of the empty-result line, with AI_EMPTY_RESULT_WHY_READ (chart ai.emptyResultWhyRead, which needs
// ai.emptyResultWhy): where the first step says what an empty answer can mean, this reads the store once or twice more
// and says which of the readings holds: the metric name is not there (and which names hold its parts), a selector of
// the query matches nothing now (and which labels the metric has), every selector matches and the filter after them
// removed everything (so the empty answer is the answer), the log selector matches no stream or the line filter removed
// every line, a trace attribute the query uses is not in the window's list. A confirming sentence is written only when
// the counts say it; where a read fails or runs out its two seconds, the line says so and adds nothing. At most two such
// reads of the store for one empty answer, then, for a selector that matched nothing, its label names once and the values
// of two of its labels at most (empty_why_values.go), each as the person and within two seconds. Off, the answers and the reads are as
// they were.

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

	"github.com/junginho0901/kubeast/services/pkg/config"
)

// emptyResultWhyRead is AI_EMPTY_RESULT_WHY_READ by the one switch rule, read at each answer; the first step's switch
// has to be on too.
func emptyResultWhyRead() bool {
	return emptyResultWhy() && config.EnvSwitch("AI_EMPTY_RESULT_WHY_READ")
}

const (
	whyReadMax = 2

	// whyReadFailed is the line when a further read could not be made or did not answer in time.
	whyReadFailed = "A further read of the store failed or took too long, so nothing is said beyond the above."

	whyCandidateMax = 3
	whyLabelMax     = 8
	whySelectorMax  = 2
	whySelectorText = 300

	// whyCountSlack is how far back from the window's end the confirming count starts.
	whyCountSlack = 10 * time.Second
)

// whyReadTimeout is how long one further read may take (a variable so a test can shorten it).
var whyReadTimeout = 2 * time.Second

// whyEmptyTimeout is how long all the further reads of one empty metrics answer may take together.
var whyEmptyTimeout = 6 * time.Second

// whyReads is the budget of further reads for one empty answer.
type whyReads struct {
	ctx     context.Context
	headers http.Header
	left    int
	failed  bool
}

func newWhyReads(ctx context.Context, headers http.Header) *whyReads {
	return &whyReads{ctx: ctx, headers: headers, left: whyReadMax}
}

// get makes one read if the budget has one left: the body of a 200, false for no budget, an error, a timeout or another
// status (the last three mark the line as failed).
func (w *whyReads) get(path string, q url.Values) ([]byte, bool) {
	if w.left <= 0 {
		return nil, false
	}
	w.left--
	ctx, cancel := context.WithTimeout(w.ctx, whyReadTimeout)
	defer cancel()
	status, body, err := k8sServiceGet(ctx, w.headers, path, q)
	if err != nil || status != http.StatusOK {
		w.failed = true
		return nil, false
	}
	return body, true
}

// promSelector is a vector selector of a PromQL text: the metric name before its braces ("" for {__name__=...}), the
// text as written and the label names its matchers use.
type promSelector struct {
	name   string
	text   string
	inside string
	labels []string
}

// skipPromString is the index after the quoted string that starts at i.
func skipPromString(q string, i int) int {
	quote := q[i]
	for j := i + 1; j < len(q); j++ {
		if q[j] == '\\' && quote != '`' {
			j++
			continue
		}
		if q[j] == quote {
			return j + 1
		}
	}
	return len(q)
}

var promMatcherLabel = regexp.MustCompile(`^\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(=~|!~|!=|=)`)

// matcherLabels are the label names of the matchers between the braces of a selector (inside is the text between them).
func matcherLabels(inside string) []string {
	var labels []string
	start := 0
	for i := 0; i <= len(inside); i++ {
		if i < len(inside) && (inside[i] == '"' || inside[i] == '\'' || inside[i] == '`') {
			i = skipPromString(inside, i) - 1
			continue
		}
		if i == len(inside) || inside[i] == ',' {
			if m := promMatcherLabel.FindStringSubmatch(inside[start:i]); m != nil {
				labels = append(labels, m[1])
			}
			start = i + 1
		}
	}
	return labels
}

func isPromNameByte(c byte) bool {
	return c == '_' || c == ':' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
}

// promSelectors are the selectors with braces in a PromQL text, in order, each text once. Braces inside a quoted string
// are not selectors.
func promSelectors(q string) []promSelector {
	var out []promSelector
	seen := map[string]bool{}
	for i := 0; i < len(q); {
		c := q[i]
		if c == '"' || c == '\'' || c == '`' {
			i = skipPromString(q, i)
			continue
		}
		if c != '{' {
			i++
			continue
		}
		end := -1
		for j := i + 1; j < len(q); j++ {
			if q[j] == '"' || q[j] == '\'' || q[j] == '`' {
				j = skipPromString(q, j) - 1
				continue
			}
			if q[j] == '}' {
				end = j
				break
			}
		}
		if end < 0 {
			break
		}
		from := i
		for from > 0 && isPromNameByte(q[from-1]) {
			from--
		}
		text := q[from : end+1]
		if !seen[text] {
			seen[text] = true
			out = append(out, promSelector{name: q[from:i], text: text, inside: q[i+1 : end], labels: matcherLabels(q[i+1 : end])})
		}
		i = end + 1
	}
	return out
}

// nameScore is how many of the parts of a metric name a candidate holds.
func nameScore(candidate string, parts []string) int {
	lower := strings.ToLower(candidate)
	n := 0
	for _, p := range parts {
		if strings.Contains(lower, strings.ToLower(p)) {
			n++
		}
	}
	return n
}

// nameCandidates reads the names that hold the longest part of metric and keeps the three that hold the most of its
// parts (at least two parts, or its one part), never the name itself.
func (w *whyReads) nameCandidates(metric string) ([]string, bool, bool) {
	parts := patternParts(metric)
	if len(parts) == 0 {
		return nil, false, false
	}
	longest := parts[0]
	for _, p := range parts[1:] {
		if len(p) > len(longest) {
			longest = p
		}
	}
	body, ok := w.get("/prometheus/metrics", url.Values{"limit": {strconv.Itoa(promNamesCap)}, "pattern": {longest}})
	if !ok {
		return nil, false, false
	}
	var reply struct {
		Metrics []struct {
			Name string `json:"name"`
		} `json:"metrics"`
		Truncated bool `json:"truncated"`
	}
	if json.Unmarshal(body, &reply) != nil {
		w.failed = true
		return nil, false, false
	}
	need := min(2, len(parts))
	type scored struct {
		name  string
		score int
	}
	var found []scored
	for _, m := range reply.Metrics {
		if m.Name == "" || m.Name == metric || !plainStoreName(m.Name) {
			continue
		}
		if s := nameScore(m.Name, parts); s >= need {
			found = append(found, scored{m.Name, s})
		}
	}
	sort.Slice(found, func(a, b int) bool {
		if found[a].score != found[b].score {
			return found[a].score > found[b].score
		}
		if len(found[a].name) != len(found[b].name) {
			return len(found[a].name) < len(found[b].name)
		}
		return found[a].name < found[b].name
	})
	var names []string
	for _, f := range found {
		names = append(names, f.name)
		if len(names) == whyCandidateMax {
			break
		}
	}
	return names, reply.Truncated, true
}

// selectorCount is the series count of a selector now (count(selector)), -1 when it could not be read.
func (w *whyReads) selectorCount(sel string) int {
	body, ok := w.get("/prometheus/query", url.Values{"query": {"count(" + sel + ")"}})
	if !ok {
		return -1
	}
	return seriesCountOf(body)
}

// labelNames are the label names on the series of a metric, ok false when not read.
func (w *whyReads) labelNames(metric string) ([]string, bool, bool) {
	body, ok := w.get("/prometheus/labels", url.Values{"selector": {metric}, "limit": {strconv.Itoa(promValuesCap)}})
	if !ok {
		return nil, false, false
	}
	var reply struct {
		Names     []string `json:"names"`
		Truncated bool     `json:"truncated"`
	}
	if json.Unmarshal(body, &reply) != nil {
		w.failed = true
		return nil, false, false
	}
	var names []string
	for _, n := range reply.Names {
		if plainStoreName(n) {
			names = append(names, n)
		}
	}
	return names, reply.Truncated, true
}

func clipSelector(s string) string {
	if r := []rune(s); len(r) > whySelectorText {
		return string(r[:whySelectorText]) + "…"
	}
	return s
}

// promMoreWhy is the second step of promEmptyWhy: what to add to its line, with a leading space, or "" when there is
// nothing to add. n is the series count of the first metric by name (metricSeries): -1 gives nothing, since the store
// could not be read once already.
func promMoreWhy(ctx context.Context, headers http.Header, promql string, isRange bool, metric string, n int, window url.Values) string {
	if n < 0 || metric == "" {
		return ""
	}
	w := newWhyReads(ctx, headers)
	var out string
	switch {
	case n == 0:
		names, cut, ok := w.nameCandidates(metric)
		where := "the store"
		if len(scopedNamespaces(ctx)) > 0 {
			where = "those namespaces" // the names are listed from their series alone
		}
		switch {
		case ok && len(names) > 0:
			out = " Names in " + where + " that hold parts of " + metric + " (candidates, not confirmed to be the metric meant): " + strings.Join(names, ", ") + "."
		case ok && cut:
			out = " The list of names holding the longest part of " + metric + " was cut at its limit and none of the names read is a candidate, so " + where + " may hold others."
		case ok:
			out = " No other metric name in " + where + " holds the parts of " + metric + "."
		}
	default:
		sels := promSelectors(promql)
		if len(sels) == 0 || len(sels) > whySelectorMax {
			return ""
		}
		counts := make([]int, len(sels))
		allRead, zero := true, -1
		for i, s := range sels {
			counts[i] = w.selectorCount(s.text)
			if counts[i] < 0 {
				allRead = false
			} else if counts[i] == 0 && zero < 0 {
				zero = i
			}
		}
		switch {
		case zero >= 0:
			out = " The selector " + clipSelector(sels[zero].text) + " matched no series now"
			// a limited grant's reads are of its namespaces alone, and what these sentences say is about those
			there, theirs, in, unseen := "", "its labels", "", ""
			if len(scopedNamespaces(ctx)) > 0 {
				there, theirs, in = " in those namespaces", "their labels", " in them"
				unseen = ", or what matches is outside those namespaces and is not seen"
			}
			out += there
			if sels[zero].name != "" && w.left > 0 && len(sels[zero].labels) > 0 {
				names, truncated, ok := w.labelNames(sels[zero].name)
				if ok && len(names) > 0 {
					have := map[string]bool{}
					for _, nm := range names {
						have[nm] = true
					}
					var missing []string
					for _, l := range sels[zero].labels {
						if !have[l] && l != "__name__" {
							missing = append(missing, l)
						}
					}
					shown := shownNames(askedMatchers(sels[zero].inside), names)
					if len(missing) > 0 && !truncated {
						out += ": " + strings.Join(missing, ", ") + " is not a label of the series of " + sels[zero].name + there + " (" + theirs + ": " + shown + ")."
					} else {
						out += ", although the metric has series: no series matches all of these matchers together now (a label name or value is spelled differently, or nothing is in that state now" + unseen + "; labels of " + sels[zero].name + in + ": " + shown + ")."
					}
					out += promWrongValues(ctx, headers, sels[zero], names, truncated, window)
					break
				}
			}
			out += "." + promWrongValues(ctx, headers, sels[zero], nil, false, window)
		case allRead && !isRange && filtersSeries(promql) && onlyCountedSelectors(promql, sels):
			var each []string
			for i, s := range sels {
				each = append(each, fmt.Sprintf("%s: %d", clipSelector(s.text), counts[i]))
			}
			out = " Every selector matched series now (" + strings.Join(each, "; ") + "), so the matchers fit: the comparison, and/unless or join left none, and the empty answer is the answer."
		}
	}
	if w.failed {
		out += " " + whyReadFailed
	}
	return out
}

// lokiSelectorSpan is where a query's first stream selector opens and closes, a closing brace inside a quoted string
// skipped; closeAt is -1 where the query has none.
func lokiSelectorSpan(logql string) (open, closeAt int) {
	open = strings.Index(logql, "{")
	if open < 0 {
		return open, -1
	}
	for j := open + 1; j < len(logql); j++ {
		if logql[j] == '"' || logql[j] == '`' {
			j = skipPromString(logql, j) - 1
			continue
		}
		if logql[j] == '}' {
			return open, j
		}
	}
	return open, -1
}

// lokiMoreWhy is the second step of lokiEmptyWhy: one count of the streams the selector alone matches over the last hour
// of the window (or the window, if shorter), with a leading space. "" when the query has no selector.
func lokiMoreWhy(ctx context.Context, headers http.Header, namespace, logql string, start, end time.Time) string {
	open, closeAt := lokiSelectorSpan(logql)
	if closeAt < 0 {
		return ""
	}
	selector := logql[open : closeAt+1]
	after := strings.TrimSpace(logql[closeAt+1:])
	hasFilter := strings.ContainsAny(after, "|!")
	// Asked for the last few seconds of the window at a step of one second, with the range ending at each point. A window
	// end still to come is the present (k8s-service cuts it there, and a start after the cut end is refused), and the
	// last hour is counted back from that end, not from the one to come. The range is the span less the slack, so that
	// the points, each a few seconds apart in the slack, together count the span and no more; the ten seconds also leave
	// room for the clocks' difference.
	read := end
	if now := time.Now(); read.After(now) {
		read = now
	}
	span := min(read.Sub(start), time.Hour)
	secs := max(int(span.Seconds()), int(whyCountSlack/time.Second)+1) // the least range that stays above zero; the text says the span counted
	rangeSecs := secs - int(whyCountSlack/time.Second)
	q := url.Values{
		"q":     {fmt.Sprintf("count(count_over_time(%s[%ds]))", selector, rangeSecs)},
		"start": {read.Add(-whyCountSlack).UTC().Format(time.RFC3339)},
		"end":   {read.UTC().Format(time.RFC3339)},
		"step":  {"1"},
		"limit": {"1"},
	}
	path := "/logsearch/logql"
	if namespace != "" {
		path = "/namespaces/" + url.PathEscape(namespace) + path
	}
	w := newWhyReads(ctx, headers)
	body, ok := w.get(path, q)
	if !ok {
		return " " + whyReadFailed
	}
	var reply struct {
		Series []struct {
			Points []struct {
				T float64 `json:"t"`
				V float64 `json:"v"`
			} `json:"points"`
		} `json:"series"`
	}
	if json.Unmarshal(body, &reply) != nil {
		return " " + whyReadFailed
	}
	// The most of the points speaks for the span: each counts its range back from its own second, all within the slack of
	// the end. A point timed before that is not read.
	streams, seen, read1 := 0.0, false, false
	for _, s := range reply.Series {
		for _, p := range s.Points {
			seen = true
			if p.T < float64(read.Add(-2*whyCountSlack).Unix()) {
				continue
			}
			read1 = true
			streams = max(streams, p.V)
		}
	}
	if seen && !read1 {
		return ""
	}
	window := fmt.Sprintf("the last %s of the window", max(span, time.Duration(secs)*time.Second).Round(time.Second))
	switch {
	case streams == 0:
		return " The selector alone matched no stream with a line in " + window + ": a label name or value differs, or nothing was logged then (logs_labels lists the labels)." +
			logWrongLabels(ctx, headers, namespace, logql, false, start.UTC().Format(time.RFC3339), end.UTC().Format(time.RFC3339))
	case hasFilter:
		return fmt.Sprintf(" The selector alone matched %d streams with lines in %s, so the filter or pipeline after it removed every line: the empty answer is the answer for that filter.", int(streams), window)
	}
	return ""
}

var traceAttribute = regexp.MustCompile(`\b(resource|span)\.([A-Za-z0-9_][A-Za-z0-9_.\-]*)`)

// tracesMoreWhy is the second step for an empty traces_search or traces_metrics: one read of the attribute names in the
// window, then which attributes the query uses are not in it. With the window q (start and end already set) as the
// search used.
func tracesMoreWhy(ctx context.Context, headers http.Header, namespace, traceql string, window url.Values) string {
	var used [][2]string
	seen := map[string]bool{}
	for _, m := range traceAttribute.FindAllStringSubmatch(stripPromStrings(traceql), -1) {
		key := m[1] + "." + m[2]
		if !seen[key] {
			seen[key] = true
			used = append(used, [2]string{m[1], m[2]})
		}
	}
	if len(used) == 0 {
		return ""
	}
	q := url.Values{"fixed": {"1"}}
	for _, k := range []string{"start", "end"} {
		if v := window.Get(k); v != "" {
			q.Set(k, v)
		}
	}
	// the one read of the trace store goes through tracesGet, the only door that hides what a span says a model was asked
	var reply struct {
		Scopes    map[string][]string `json:"scopes"`
		Truncated bool                `json:"truncated"`
		FixedList bool                `json:"fixed_list"`
	}
	rctx, cancel := context.WithTimeout(ctx, whyReadTimeout)
	defer cancel()
	if _, done, err := tracesGet(rctx, headers, namespace, "/traces/tags", q, &reply); done || err != nil {
		return " " + whyReadFailed
	}
	if reply.FixedList {
		// the store gives these names whatever it holds (Jaeger's API): a name is not in the list says nothing of the spans
		return ""
	}
	var missing []string
	for _, u := range used {
		found := false
		for _, n := range reply.Scopes[u[0]] {
			if n == u[1] {
				found = true
				break
			}
		}
		if !found {
			missing = append(missing, u[0]+"."+u[1])
		}
	}
	switch {
	case len(missing) > 0 && !reply.Truncated:
		return " The attributes " + strings.Join(missing, ", ") + " are not in the window's attribute list: a name differs (traces_tags lists them)."
	case len(missing) == 0:
		return " Every resource. and span. attribute the query uses is in the window's attribute list (other attributes of it were not checked)."
	}
	return ""
}

// logsearchEmptyWhy is the line for an empty logsearch with a text filter: the same search without the text, one line
// asked for. Lines there mean the text filter removed everything; none means the pod, workload and namespace filters
// match nothing in the window.
func logsearchEmptyWhy(ctx context.Context, headers http.Header, path string, q url.Values) string {
	const base = "No log line matched in the window."
	without := url.Values{}
	for k, v := range q {
		without[k] = v
	}
	without.Del("q")
	without.Set("limit", "1")
	w := newWhyReads(ctx, headers)
	body, ok := w.get(path, without)
	if !ok {
		return base + " " + whyReadFailed
	}
	var reply struct {
		Lines []interface{} `json:"lines"`
	}
	if json.Unmarshal(body, &reply) != nil {
		return base + " " + whyReadFailed
	}
	if len(reply.Lines) > 0 {
		return base + " The same search without the text filter found lines, so the text filter removed every line: the empty answer is the answer for that filter."
	}
	return base + " The same search without the text filter found no line either: a pod, workload or namespace name differs, or nothing was logged then (k8s_find_resource finds names)."
}

var (
	promGroupList  = regexp.MustCompile(`\b(?:by|without|on|ignoring|group_left|group_right)\s*\([^)]*\)`)
	promRangeBrack = regexp.MustCompile(`\[[^\]]*\]`)
	promIdentifier = regexp.MustCompile(`[a-zA-Z_:][a-zA-Z0-9_:]*(\s*\()?`)
	promWordsAlone = map[string]bool{"and": true, "or": true, "unless": true, "bool": true, "inf": true, "nan": true, "by": true, "without": true,
		"on": true, "ignoring": true, "group_left": true, "group_right": true}
)

// onlyCountedSelectors says whether every metric the query reads is one of the counted selectors: a name written with no
// braces (kube_x * on(pod) kube_y) is a selector that was not counted, and `offset` and `@` read another time than the
// count does, so with any of them no confirming sentence is true. Quoted strings, the label lists of by, on, ignoring and
// group_left, range brackets and function names are not metrics.
func onlyCountedSelectors(promql string, counted []promSelector) bool {
	text := promql
	for _, s := range counted {
		text = strings.ReplaceAll(text, s.text, " ")
	}
	text = stripPromStrings(text)
	if strings.Contains(text, "@") || regexp.MustCompile(`\boffset\b`).MatchString(text) {
		return false
	}
	text = promRangeBrack.ReplaceAllString(text, " ")
	text = promGroupList.ReplaceAllString(text, " ")
	for _, id := range promIdentifier.FindAllString(text, -1) {
		if strings.HasSuffix(strings.TrimSpace(id), "(") {
			continue // a function call
		}
		if !promWordsAlone[strings.ToLower(strings.TrimSpace(id))] {
			return false
		}
	}
	return true
}

var plainStoreNameRe = regexp.MustCompile(`^[A-Za-z_:][A-Za-z0-9_:.]{0,199}$`)

// plainStoreName says a metric or label name the store gave is plain enough to put in a sentence the model reads: a name
// of letters, digits, underscore, colon and dot, 200 characters at most (a name with spaces, quotes or a sentence in it
// is left out).
func plainStoreName(s string) bool { return plainStoreNameRe.MatchString(s) }

// promWrongValues is wrongLabels of one selector of a PromQL query, its names and values read on the metric's series.
// names and namesCut are the label names when already read (nil: read them here). window is the query's, as the label
// route takes it (start and end, or since; empty: the route's last hour), so names already read are read again in it.
func promWrongValues(ctx context.Context, headers http.Header, sel promSelector, names []string, namesCut bool, window url.Values) string {
	matchers := askedMatchers(sel.inside)
	if len(matchers) == 0 {
		return ""
	}
	q := url.Values{"limit": {strconv.Itoa(promValuesCap)}}
	if sel.name != "" {
		q.Set("selector", sel.name)
	}
	for k, v := range window {
		q[k] = v
	}
	read := storeLabels(ctx, headers, "/prometheus/labels", q)
	if names == nil || len(window) > 0 {
		var ok bool
		if names, namesCut, ok = read(""); !ok {
			return ""
		}
	}
	said := wrongLabels(matchers, names, namesCut, read)
	if bare := stripPromStrings(sel.inside); strings.Contains(bare, "!=") || strings.Contains(bare, "!~") {
		said = strings.TrimSuffix(said, eachThereAlone) // what the negation left out can be all there was
	}
	return said
}
