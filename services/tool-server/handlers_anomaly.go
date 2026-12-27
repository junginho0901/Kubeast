// The narrowing as a tool: k8s-service compares a namespace's window with the window of the same length before it and
// ranks what differs (internal/anomaly), as the caller. The answer is kept near anomalyRankChars, half the model's default
// result limit, so it leaves room for the reads it points to: examples go first, then the last findings, each cut said.
// no_baseline, when the window before has no data for most values, comes right after the windows and is never cut.

package main

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const anomalyRankChars = 3000

var (
	anomalyFirstKeys = []string{"namespace", "workload", "window", "compared_with", "no_baseline", "symptom_start", "background_note", "wiring_note", "findings_total", "findings_note", "findings_cut_by_check", "examples_note", "highest_note", "call_order", "warnings", "not_run", "normal", "store_queries"}
	anomalyLastKeys  = []string{"findings"}
)

// handleAnomalyRank answers what differs in one namespace (or one workload's pods) between since_time–until_time
// (default the last hour) and the window before it.
func handleAnomalyRank(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	namespace := strings.TrimSpace(argString(args, "namespace", ""))
	if namespace == "" {
		return "", wrapBadRequest("namespace is required")
	}
	q := url.Values{}
	// k8s-service ends a window it is not given at the minute, so a relative start counts back from there too
	end := time.Now().Truncate(time.Minute)
	if until := argString(args, "until_time", ""); until != "" {
		t, err := time.Parse(time.RFC3339, until)
		if err != nil {
			return "", wrapBadRequest("until_time must be an RFC3339 time")
		}
		q.Set("end", t.UTC().Format(time.RFC3339))
		if t.Before(end) {
			end = t
		}
	}
	if since := argString(args, "since_time", ""); since != "" {
		t, err := parseFromTime(since, end)
		if err != nil {
			return "", wrapBadRequest("since_time: " + err.Error())
		}
		q.Set("start", t.UTC().Format(time.RFC3339))
	}
	kind, name := argString(args, "workload_kind", ""), argString(args, "workload_name", "")
	if (kind == "") != (name == "") {
		return "", wrapBadRequest("workload_kind and workload_name go together")
	}
	if kind != "" {
		q.Set("workload_kind", kind)
		q.Set("workload_name", name)
	}
	askSince(q)
	askDiscovery(q)
	askEndedAcross(q)
	askPeaks(q)
	if err := askSymptomStart(args, q, time.Now()); err != nil {
		return "", err
	}
	status, body, err := k8sServiceGet(ctx, headers, "/namespaces/"+url.PathEscape(namespace)+"/anomalies", q)
	if err != nil {
		return "", err
	}
	reply, out, err := featureReply("anomaly_rank", "issues", status, body)
	if err != nil || out != "" {
		return out, err
	}
	if warnings, ok := reply["warnings"]; ok {
		reply["warnings"] = cappedWarnings(warnings, numbersOf(ctx))
	}
	noteWiringFindings(reply)
	return fitAnomalies(reply)
}

// fitAnomalies writes the answer within anomalyRankChars. With the switch on, findings_cut_by_check is taken out of the
// answer while it is cut, so the findings listed are those that fit without it, and put back, with the checks cut here
// added, after.
func fitAnomalies(reply map[string]interface{}) (string, error) {
	if !anomalyWorkloadPeaks() {
		out, _, _, err := fitAnomaliesCut(reply)
		return out, err
	}
	had, hadField := reply["findings_cut_by_check"]
	delete(reply, "findings_cut_by_check")
	out, listed, findings, err := fitAnomaliesCut(reply)
	if err != nil || (!hadField && listed >= len(findings)) {
		return out, err
	}
	if hadField {
		reply["findings_cut_by_check"] = had
	}
	nameCutChecks(reply, findings[listed:])
	return marshalOrdered(reply, anomalyFirstKeys, anomalyLastKeys)
}

// fitAnomaliesCut cuts the answer to anomalyRankChars: the examples of the last findings go first, then the highest
// values, then the last findings, and the answer says what was cut. One finding always stays. It returns the findings
// before the cut and how many are listed.
func fitAnomaliesCut(reply map[string]interface{}) (string, int, []interface{}, error) {
	out, err := marshalOrdered(reply, anomalyFirstKeys, anomalyLastKeys)
	findings, _ := reply["findings"].([]interface{})
	if err != nil || len(out) <= anomalyRankChars {
		return out, len(findings), findings, err
	}
	for i := len(findings) - 1; i >= 0 && len(out) > anomalyRankChars; i-- {
		f, _ := findings[i].(map[string]interface{})
		if _, ok := f["examples"]; !ok {
			continue
		}
		delete(f, "examples")
		reply["examples_note"] = "Examples were left out of the last findings to keep the answer short; read those objects for them."
		if out, err = marshalOrdered(reply, anomalyFirstKeys, anomalyLastKeys); err != nil {
			return "", 0, nil, err
		}
	}
	if _, ok := reply["highest"]; ok && len(out) > anomalyRankChars {
		delete(reply, "highest")
		reply["highest_note"] = "The highest values of the checks that found nothing were left out to keep the answer short."
		if out, err = marshalOrdered(reply, anomalyFirstKeys, anomalyLastKeys); err != nil {
			return "", 0, nil, err
		}
	}
	listed := len(findings)
	for len(out) > anomalyRankChars && listed > 1 {
		listed--
		reply["findings"] = findings[:listed]
		reply["findings_note"] = fmt.Sprintf("The first %d of the %d findings are listed, the rest cut to keep the answer short; narrow with workload_kind and workload_name or a shorter window.",
			listed, len(findings))
		if out, err = marshalOrdered(reply, anomalyFirstKeys, anomalyLastKeys); err != nil {
			return "", 0, nil, err
		}
	}
	return out, listed, findings, nil
}

// nameCutChecks adds the checks of the findings cut here to findings_cut_by_check, which k8s-service fills with those it
// ranked below its own limit: a check with a finding is not under normal, so a check whose findings are all cut is
// otherwise nowhere in the answer. The field holds names and counts only and is not itself cut.
func nameCutChecks(reply map[string]interface{}, cut []interface{}) {
	counts := map[string]interface{}{}
	if had, ok := reply["findings_cut_by_check"].(map[string]interface{}); ok {
		for check, n := range had {
			counts[check] = n
		}
	}
	for _, c := range cut {
		f, _ := c.(map[string]interface{})
		check, _ := f["check"].(string)
		if check == "" {
			continue
		}
		n, _ := counts[check].(float64)
		counts[check] = n + 1 // featureReply decodes numbers as float64
	}
	if len(counts) > 0 {
		reply["findings_cut_by_check"] = counts
	}
}
