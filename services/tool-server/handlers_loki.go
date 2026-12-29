// LogQL on the cluster's log store: a query (lines, or series for a metric
// query), label names and values, and log patterns — through k8s-service with
// the structured search's door (the caller's pods/log, the cluster and
// namespace matchers added to every selector).

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	lokiPatternsCap     = 20
	lokiPatternTextCap  = 300
	patternsAlternative = "This log store keeps no patterns (Loki needs pattern_ingester.enabled). Count line shapes with logs_query instead, e.g. sum by (<label>) (count_over_time({<namespace label>=\"<ns>\"} <level filter> [5m])), with the names and the level filter logs_labels gives."
)

// lokiGet calls a k8s-service log store path (namespaced when namespace is
// set) and decodes the reply, or returns the result the model gets when log
// search is missing or refuses.
func lokiGet(ctx context.Context, headers http.Header, namespace, path string, q url.Values, alternative string, into interface{}) (string, bool, error) {
	if namespace != "" {
		path = "/namespaces/" + url.PathEscape(namespace) + path
	}
	status, body, err := k8sServiceGet(ctx, headers, path, q)
	if err != nil {
		return "", true, err
	}
	if status != http.StatusOK {
		out, ok, ferr := featureFailure("logSearch", alternative, status, body)
		if ok {
			return out, true, nil
		}
		return "", true, ferr
	}
	if err := json.Unmarshal(body, into); err != nil {
		return "", true, fmt.Errorf("log store: unreadable reply: %w", err)
	}
	return "", false, nil
}

// ranSaid ends the note of a result that is of the query written again: without it the person is given the one as
// written, which names a label the store does not keep.
func ranSaid(field, label string) string {
	return fmt.Sprintf(" `%s` here is the query that ran. Give the person that one, with %s, not the one you wrote (also for alerts and dashboards), and say the name was changed.", field, label)
}

// lokiWindow sets start and end on q from since / since_time / until_time
// (the metrics_query rules: default 1h, at most 7 days — the log store's
// own limit, 24h by default, refuses more).
func lokiWindow(args map[string]interface{}, q url.Values) (time.Time, time.Time, error) {
	start, end, err := promWindow(argString(args, "since", ""), argString(args, "since_time", ""), argString(args, "until_time", ""), time.Now())
	if err != nil {
		return start, end, err
	}
	q.Set("start", start.UTC().Format(time.RFC3339))
	q.Set("end", end.UTC().Format(time.RFC3339))
	return start, end, nil
}

// handleLokiQuery runs LogQL: a log query returns the newest lines, a metric
// query (count_over_time, rate, sum by …) one series per label set.
func handleLokiQuery(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	logql := strings.TrimSpace(argString(args, "logql", ""))
	if logql == "" {
		return "", wrapBadRequest("logql parameter is required")
	}
	namespace := argString(args, "namespace", "")
	q := url.Values{"q": {logql}}
	start, end, err := lokiWindow(args, q)
	if err != nil {
		return "", wrapBadRequest(err.Error())
	}
	step := argInt(args, "step", 0)
	if step <= 0 {
		step = wholeStep(end.Sub(start))
	}
	step = max(step, promMinStepSecond)
	q.Set("step", strconv.Itoa(step))
	limit := argInt(args, "limit", 100)
	if limit <= 0 || limit > logLinesCap {
		limit = min(max(limit, 100), logLinesCap)
	}
	q.Set("limit", strconv.Itoa(limit))

	type queryReply struct {
		ResultType     string                   `json:"resultType"`
		EffectiveQuery string                   `json:"effectiveQuery"`
		Lines          []interface{}            `json:"lines"`
		Series         []map[string]interface{} `json:"series"`
		Truncated      bool                     `json:"truncated"`
		SeriesTotal    int                      `json:"seriesTotal"`
		Oldest         string                   `json:"oldest"`
		Newest         string                   `json:"newest"`
		Backend        string                   `json:"backend"`
		Warnings       []string                 `json:"warnings"`
		NamespaceLabel string                   `json:"namespaceLabel"`
	}
	var reply queryReply
	if out, done, err := lokiGet(ctx, headers, namespace, "/logsearch/logql", q, logAlternative, &reply); done {
		return out, err
	}
	// a query that names the namespace as another store would, and found nothing or grouped by nothing, is run once
	// more with the name this store keeps it under
	labelNote := ""
	if renamed, was, grouped := asNamespaceLabel(logql, reply.NamespaceLabel, logStoreKindIsVictoriaLogs(reply.Backend)); len(was) > 0 {
		nothing := len(reply.Lines) == 0 && len(reply.Series) == 0
		if nothing || (grouped && noneCarries(reply.Series, was)) {
			again := url.Values{}
			for k, v := range q {
				again[k] = v
			}
			again.Set("q", renamed)
			var second queryReply
			_, done, err := lokiGet(ctx, headers, namespace, "/logsearch/logql", again, logAlternative, &second)
			switch {
			case done || err != nil:
				labelNote = fmt.Sprintf("Kubeast is set to read the namespace from %s in this cluster's log store, and the query writes %s. The query with %s gave no answer, so this result is of the query as written: do not read it as none.", reply.NamespaceLabel, strings.Join(was, ", "), reply.NamespaceLabel)
			case len(second.Lines) == 0 && len(second.Series) == 0:
				labelNote = fmt.Sprintf("Kubeast is set to read the namespace from %s in this cluster's log store, and the query writes %s. With %s it matches nothing either.", reply.NamespaceLabel, strings.Join(was, ", "), reply.NamespaceLabel)
				reply, logql = second, renamed
			default:
				labelNote = fmt.Sprintf("This cluster's log store keeps the namespace in %s, not %s: the query was run again with that name, and this is its result.", reply.NamespaceLabel, strings.Join(was, ", ")) + ranSaid("logql", reply.NamespaceLabel)
				reply, logql = second, renamed
			}
		}
	}
	if renamed, was, _ := asNamespaceLabel(logql, reply.NamespaceLabel, logStoreKindIsVictoriaLogs(reply.Backend)); labelNote == "" && renamed != logql && countsWhatItLeavesOut(logql, was) {
		labelNote = fmt.Sprintf("Kubeast is set to read the namespace from %s in this cluster's log store, and the query writes %s: this result may count what the query means to leave out, or give 0 where nothing was looked at. Write %s.", reply.NamespaceLabel, strings.Join(was, ", "), reply.NamespaceLabel)
	}
	result := map[string]interface{}{
		"logql":           logql,
		"effective_query": reply.EffectiveQuery,
		"namespace":       namespaceOrAll(namespace),
		"start":           start.UTC().Format(time.RFC3339),
		"end":             end.UTC().Format(time.RFC3339),
	}
	nothing := foundNoLine(reply.Lines, reply.Series) // before the series are thinned
	truncated := reply.Truncated
	cut := ""
	if reply.ResultType == "matrix" {
		results := reply.Series
		if len(results) > promSeriesCap {
			results, truncated = results[:promSeriesCap], true
		}
		cut = seriesCut(len(reply.Series), len(results), reply.Truncated, reply.SeriesTotal, maxPoints(results))
		for _, r := range results {
			if pts, ok := r["points"].([]interface{}); ok && len(pts) > promPointsCap {
				r["points"], truncated = thin(pts, promPointsCap), true
			}
		}
		result["kind"], result["range"], result["series"], result["results"], result["step_seconds"] = "metric", true, len(reply.Series), results, step
		switch {
		case len(reply.Series) == 0:
			result["hint"] = logWordsFor(reply.Backend, "No series: no line matched. Check the label names and values with logs_labels, or widen the window.", victoriaLogsNoSeriesHint)
		case !truncated:
			result["note"] = "A step has no point when no line matched there (a count or rate of 0) or when its value is not a number (a division by zero); a ratio's missing point is not 0."
		}
	} else {
		lines := reply.Lines
		maskLogLines(ctx, lines)
		if len(lines) > limit {
			lines, truncated = lines[:limit], true
		}
		if truncated {
			cut = cutUnknown(len(lines), "lines, the newest", "the store stops at the limit")
		}
		result["kind"], result["returned"], result["lines"] = "log", len(lines), lines
		if reply.Oldest != "" {
			result["oldest"], result["newest"] = reply.Oldest, reply.Newest
		}
		if len(lines) == 0 {
			result["hint"] = logWordsFor(reply.Backend, "No line matched. Check the label names and values with logs_labels, loosen the line filter, or widen the window.", victoriaLogsNoLineHint)
		}
		if causeDiscovery() && len(lines) > 0 {
			addLogShapes(ctx, headers, result, lines, end)
		}
	}
	if emptyResultWhy() && ((reply.ResultType == "matrix" && len(reply.Series) == 0) || (reply.ResultType != "matrix" && len(reply.Lines) == 0)) {
		result["empty_why"] = lokiEmptyWhy(logql, start, end, time.Duration(step)*time.Second)
		switch {
		case !emptyResultWhyRead():
		case logStoreKindIsVictoriaLogs(reply.Backend): // the count read asks for series, which a VictoriaLogs answer has none of
			result["empty_why"] = result["empty_why"].(string) + logWrongLabels(ctx, headers, namespace, logql, true, start.UTC().Format(time.RFC3339), end.UTC().Format(time.RFC3339))
		default:
			result["empty_why"] = result["empty_why"].(string) + lokiMoreWhy(ctx, headers, namespace, logql, start, end)
		}
		if emptyResultWhyKube() {
			result["empty_why"] = result["empty_why"].(string) + kubeWhy(ctx, headers, kubeInputFromLogQL(logql, namespace, kubeWindow(start, end)))
		}
	}
	if labelNote != "" {
		result["namespace_label_note"] = labelNote
	}
	counted := reply.ResultType == "matrix" && len(reply.Series) > 0 // only a count that found something is worth the read
	if said := wordCount(ctx, headers, namespace, logql, start, end, logStoreKindIsVictoriaLogs(reply.Backend), counted); said != "" {
		result["counted_by"] = said
	}
	if truncated {
		result["truncated"] = true
		result["hint"] = logWordsFor(reply.Backend, "The result is cut: do not answer from it. Aggregate (sum by (…), topk(10, …)), add matchers or narrow the window, then query again.", victoriaLogsCutHint)
	}
	if nothing {
		if check := emptyLevelCheck(ctx, headers, namespace, logql, start, end); check != "" {
			result["level_check"] = check
		}
	}
	if len(reply.Warnings) > 0 {
		result["warnings"] = reply.Warnings
		if len(reply.Lines) == 0 && len(reply.Series) == 0 {
			result["hint"] = "Nothing came back, but the answer may not be whole (see warnings): do not say there is no log."
		}
	}
	addDetails(result, cut, windowDefault(args, time.Hour, "since", "since_time", "until_time"), "")
	return logAnswer(result)
}

// handleLokiLabels lists the label names on the cluster's (namespace's)
// streams, or one label's values.
func handleLokiLabels(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	namespace := argString(args, "namespace", "")
	q := url.Values{}
	label := strings.TrimSpace(argString(args, "label", ""))
	if label != "" {
		q.Set("label", label)
	} else {
		q.Set("levels", "true") // one more read in k8s-service: the level of the newest lines
	}
	if _, _, err := lokiWindow(args, q); err != nil {
		return "", wrapBadRequest(err.Error())
	}
	var reply struct {
		Values    []string `json:"values"`
		Truncated bool     `json:"truncated"`
		Backend   string   `json:"backend"`

		NamespaceLabel string `json:"namespaceLabel"`
		ServiceLabel   string `json:"serviceLabel"`

		Levels *lokiLevels `json:"levels"`
	}
	if out, done, err := lokiGet(ctx, headers, namespace, "/logsearch/labels", q, logAlternative, &reply); done {
		if err != nil && label == "" {
			err = fmt.Errorf("%w. The names and the level were not read. For errors or warnings still try logs_query once with one level filter on the usual level name after the selector, taking the other names from the person's words; count words only if that fails, and say it is a word count, not a count by level", err)
		}
		return out, err
	}
	result := map[string]interface{}{"namespace": namespaceOrAll(namespace), "values": reply.Values}
	if label != "" {
		result["label"] = label
	}
	if len(reply.Values) > 0 {
		addLevels(result, reply.Levels, logStoreKindIsVictoriaLogs(reply.Backend))
	}
	switch {
	case reply.Truncated && label == "":
		result["truncated"] = true
		result["hint"] = "More names than listed: the namespace, pod, service, app and level names are kept, and a name not listed may still exist."
	case reply.Truncated:
		result["truncated"] = true
		result["hint"] = logWordsFor(reply.Backend, "More values than listed: match the ones you need with a regex matcher (label=~\"web-.*\") instead of listing them.", victoriaLogsValuesCutHint)
	case len(reply.Values) == 0:
		result["hint"] = "Nothing in the window: widen since, or check the namespace."
		if namespace != "" && reply.Backend != "victorialogs" { // Loki, also a Loki cluster in an install whose default store is VictoriaLogs (its tag is "loki")
			addStreamCandidates(ctx, headers, q, result, namespace, reply.NamespaceLabel, reply.ServiceLabel)
		}
		if label != "" && emptyResultWhyRead() {
			if said := noSuchLogLabel(ctx, headers, namespace, label, q); said != "" {
				result["empty_why"] = said
			}
		}
	}
	cut := ""
	if reply.Truncated {
		cut = cutUnknown(len(reply.Values), "values", "the store stops at the limit")
	}
	addDetails(result, cut, windowDefault(args, time.Hour, "since"), "")
	return marshalJSON(result)
}

// streamCandidatesCap is how many namespaces and service names an empty answer for a named namespace lists.
const streamCandidatesCap = 10

const streamCandidatesWindow = time.Hour

// streamCandidatesTimeout bounds each candidate read (a variable so a test can shorten it).
var streamCandidatesTimeout = 5 * time.Second

// addStreamCandidates adds, to an empty answer for a named namespace in a Loki store, the namespaces that have log
// streams and the service names there: two more reads, once, only when the answer was empty, of the label names this
// install uses (the first answer names them; without them nothing is read), over at most the last hour of the
// window, each within 5 s; a read that fails or answers nothing adds nothing. The store itself keeps a label's values
// to its own cap (logsearch.MaxLabelValues) and Loki's label API takes no limit, so the answer is cut here to ten.
// Cost: the two reads go through k8s-service's door like any log read, so one empty answer uses three of the
// person's reads of the minute (LOG_SEARCH_PER_USER_PER_MINUTE, 20); a candidate read refused for the limit adds
// nothing and the empty answer stands. They are not exempted: a mark on the request that skips the limit would let
// any caller skip it, and a limit kept apart for them is a change of the door.
func addStreamCandidates(ctx context.Context, headers http.Header, window url.Values, result map[string]interface{}, namespace, namespaceLabel, serviceLabel string) {
	end, errEnd := time.Parse(time.RFC3339, window.Get("end"))
	start, errStart := time.Parse(time.RFC3339, window.Get("start"))
	asApp := false // the asked namespace is, as it is written, one of the service names
	for _, one := range []struct{ label, key string }{{namespaceLabel, "namespaces_with_streams"}, {serviceLabel, "service_names"}} {
		if one.label == "" {
			continue
		}
		q := url.Values{}
		for k, v := range window {
			q[k] = v
		}
		if errEnd == nil && errStart == nil && end.Sub(start) > streamCandidatesWindow {
			q.Set("start", end.Add(-streamCandidatesWindow).UTC().Format(time.RFC3339))
		}
		q.Set("label", one.label)
		var reply struct {
			Values []string `json:"values"`
		}
		readCtx, cancel := context.WithTimeout(ctx, streamCandidatesTimeout)
		_, done, err := lokiGet(readCtx, headers, "", "/logsearch/labels", q, "", &reply)
		cancel()
		if done || err != nil || len(reply.Values) == 0 {
			continue
		}
		values := reply.Values
		if len(values) > streamCandidatesCap {
			values = values[:streamCandidatesCap]
		}
		result[one.key] = values
		if one.key == "service_names" {
			for _, v := range reply.Values {
				asApp = asApp || v == namespace
			}
		}
	}
	_, hasNamespaces := result["namespaces_with_streams"]
	_, hasServices := result["service_names"]
	switch {
	case asApp:
		result["hint"] = fmt.Sprintf("Nothing in this namespace in the window: widen since first. `%s` is a service_name in this window, not a namespace: read it with %s=\"%s\" in the namespace the person named.", namespace, serviceLabel, namespace)
	case hasNamespaces && hasServices:
		result["hint"] = "Nothing in this namespace in the window: widen since first. The name asked may be an app, so check service_names too. namespaces_with_streams only lists which namespaces have logs: do not swap the person's namespace for another one."
	case hasNamespaces:
		result["hint"] = "Nothing in this namespace in the window: widen since first. namespaces_with_streams only lists which namespaces have logs: do not swap the person's namespace for another one."
	case hasServices:
		result["hint"] = "Nothing in this namespace in the window: widen since first. The name asked may be an app, so check service_names."
	}
}

// handleLokiPatterns groups the selected streams' lines into patterns (the
// variable parts as <_>), most lines first.
func handleLokiPatterns(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	selector := strings.TrimSpace(argString(args, "selector", ""))
	if selector == "" {
		return "", wrapBadRequest("selector parameter is required (a stream selector such as {<label>=\"<value>\"})")
	}
	namespace := argString(args, "namespace", "")
	q := url.Values{"q": {selector}}
	start, end, err := lokiWindow(args, q)
	if err != nil {
		return "", wrapBadRequest(err.Error())
	}
	type patternsReply struct {
		Patterns       []map[string]interface{} `json:"patterns"`
		Total          int                      `json:"total"`
		EffectiveQuery string                   `json:"effectiveQuery"`
		Backend        string                   `json:"backend"`
		NamespaceLabel string                   `json:"namespaceLabel"`
	}
	var reply patternsReply
	if out, done, err := lokiGet(ctx, headers, namespace, "/logsearch/patterns", q, logWords(patternsAlternative, victoriaLogsPatternsAlternative), &reply); done {
		return out, err
	}
	// as logs_query: a selector with another store's namespace label that matched nothing is run again with this one's
	labelNote := ""
	if renamed, was, _ := asNamespaceLabel(selector, reply.NamespaceLabel, logStoreKindIsVictoriaLogs(reply.Backend)); len(was) > 0 && reply.Total == 0 {
		again := url.Values{}
		for k, v := range q {
			again[k] = v
		}
		again.Set("q", renamed)
		var second patternsReply
		_, done, err := lokiGet(ctx, headers, namespace, "/logsearch/patterns", again, logWords(patternsAlternative, victoriaLogsPatternsAlternative), &second)
		switch {
		case done || err != nil:
			labelNote = fmt.Sprintf("Kubeast is set to read the namespace from %s in this cluster's log store, and the selector writes %s. The read with %s gave no answer: do not read this as no patterns.", reply.NamespaceLabel, strings.Join(was, ", "), reply.NamespaceLabel)
		case second.Total == 0:
			labelNote = fmt.Sprintf("Kubeast is set to read the namespace from %s in this cluster's log store, and the selector writes %s. With %s it matches nothing either.", reply.NamespaceLabel, strings.Join(was, ", "), reply.NamespaceLabel)
			reply, selector = second, renamed
		default:
			labelNote = fmt.Sprintf("This cluster's log store keeps the namespace in %s, not %s: the selector was run again with that name, and these are its patterns.", reply.NamespaceLabel, strings.Join(was, ", ")) + ranSaid("selector", reply.NamespaceLabel)
			reply, selector = second, renamed
		}
	}
	patterns := reply.Patterns
	if len(patterns) > lokiPatternsCap {
		patterns = patterns[:lokiPatternsCap]
	}
	for _, p := range patterns {
		if s, ok := p["pattern"].(string); ok {
			if len([]rune(s)) > lokiPatternTextCap {
				r := []rune(beforeCut(s))
				p["pattern"] = string(r[:min(len(r), lokiPatternTextCap)]) + "…"
			}
		}
	}
	result := map[string]interface{}{
		"selector": selector, "effective_query": reply.EffectiveQuery, "namespace": namespaceOrAll(namespace),
		"total": reply.Total, "patterns": patterns,
	}
	if reply.Total == 0 {
		if check := emptyLevelCheck(ctx, headers, namespace, selector, start, end); check != "" {
			result["level_check"] = check
		}
	}
	switch {
	case reply.Total > len(patterns):
		result["hint"] = fmt.Sprintf("The %d most frequent of %d patterns. To see the lines of one, logs_query with a line filter on its fixed text.", len(patterns), reply.Total)
	case reply.Total == 0:
		result["hint"] = logWordsFor(reply.Backend, "No patterns in the window: Loki lists a pattern only once 30 lines have it, keeps recent lines only (3h by default), or no line matched. Widen since, or count lines with logs_query.", victoriaLogsNoPatternsHint)
	}
	if labelNote != "" {
		result["namespace_label_note"] = labelNote
	}
	addDetails(result, "", windowDefault(args, time.Hour, "since", "since_time", "until_time"), "")
	return logAnswer(result)
}
