package main

import (
	"errors"
	"fmt"
	"math/rand"
	"net/http"
	"strings"
	"testing"
	"time"
)

func anomalyFinding(i int, examples bool) string {
	ex := ""
	if examples {
		ex = fmt.Sprintf(`,"examples":["web-%d-a/app exit 137 at 2026-11-15T01:2%d:00Z","web-%d-b/app exit 137 at 2026-11-15T01:1%d:00Z","web-%d-c/app exit 137 at 2026-11-15T01:0%d:00Z"]`, i, i%10, i, i%10, i, i%10)
	}
	return fmt.Sprintf(`{"check":"restarts","target":"Pod/web-%d-a-with-a-rather-long-generated-name","verdict":"anomalous","summary":"%d restarts in the window, 1 in the window before and some more words to fill the line","before":1,"now":%d,"ratio":%d%s}`, i, i+2, i+2, i+2, ex)
}

func anomalyReply(findings []string) string {
	return `{"namespace":"shop","window":{"start":"2026-11-15T00:30:00Z","end":"2026-11-15T01:30:00Z"},"compared_with":{"start":"2026-11-14T23:30:00Z","end":"2026-11-15T00:30:00Z"},` +
		`"findings":[` + strings.Join(findings, ",") + `],"findings_total":` + fmt.Sprint(len(findings)) + `,"normal":["memory_near_limit"],` +
		`"not_run":[{"check":"node_conditions_not_cpu","reason":"the nodes could not be listed: forbidden"}],"store_queries":6}`
}

func TestAnomalyRank_AsksTheNamespacesWindowAndWorkload(t *testing.T) {
	seen := fakeK8sService(t, func(r *http.Request) (int, string) { return 200, anomalyReply([]string{anomalyFinding(1, true)}) })
	args := map[string]interface{}{"namespace": "shop", "since_time": "2026-11-15T00:30:00Z", "until_time": "2026-11-15T01:30:00Z", "workload_kind": "Deployment", "workload_name": "web"}
	if err := validateToolArgs(args); err != nil {
		t.Fatal(err)
	}
	out, err := handleAnomalyRank(ctxFor("c1"), args, bearer())
	if err != nil {
		t.Fatal(err)
	}
	q := (*seen)[0].URL.Query()
	if (*seen)[0].URL.Path != "/api/v1/namespaces/shop/anomalies" || q.Get("start") != "2026-11-15T00:30:00Z" || q.Get("end") != "2026-11-15T01:30:00Z" ||
		q.Get("workload_kind") != "Deployment" || q.Get("workload_name") != "web" || q.Get("cluster") != "c1" {
		t.Fatalf("request %s %s", (*seen)[0].URL.Path, (*seen)[0].URL.RawQuery)
	}
	// what the model needs first comes first, the findings last
	if !strings.HasPrefix(out, `{"namespace":"shop","window":`) || strings.Index(out, `"not_run"`) > strings.Index(out, `"findings":[`) {
		t.Fatalf("order: %s", out)
	}
	m := decode(t, out)
	if len(m["findings"].([]interface{})) != 1 || m["examples_note"] != nil || m["findings_note"] != nil {
		t.Fatalf("a short answer was cut: %s", out)
	}
}

// since_time 2h counts back from the minute k8s-service ends a window it is not given.
func TestAnomalyRank_ARelativeStartCountsBackFromTheMinute(t *testing.T) {
	seen := fakeK8sService(t, func(r *http.Request) (int, string) { return 200, anomalyReply(nil) })
	if _, err := handleAnomalyRank(ctxFor("c1"), map[string]interface{}{"namespace": "shop", "since_time": "2h"}, bearer()); err != nil {
		t.Fatal(err)
	}
	q := (*seen)[0].URL.Query()
	start, err := time.Parse(time.RFC3339, q.Get("start"))
	if err != nil || start.Second() != 0 || q.Get("end") != "" {
		t.Fatalf("start %q end %q", q.Get("start"), q.Get("end"))
	}
	if d := time.Now().Truncate(time.Minute).Sub(start); d < 2*time.Hour-time.Minute || d > 2*time.Hour+time.Minute {
		t.Fatalf("start %s is %s back", start, d)
	}
	if _, err := handleAnomalyRank(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer()); err != nil {
		t.Fatal(err)
	}
	if q := (*seen)[1].URL.Query(); q.Get("start") != "" || q.Get("end") != "" {
		t.Fatalf("no window asked, one sent: %s", (*seen)[1].URL.RawQuery)
	}
}

func TestAnomalyRank_RefusesWhatItCannotAsk(t *testing.T) {
	fakeK8sService(t, func(r *http.Request) (int, string) { return 200, anomalyReply(nil) })
	for _, args := range []map[string]interface{}{
		{},
		{"namespace": "shop", "workload_kind": "Deployment"},
		{"namespace": "shop", "workload_name": "web"},
		{"namespace": "shop", "until_time": "now"},
		{"namespace": "shop", "since_time": "yesterday"},
	} {
		if _, err := handleAnomalyRank(ctxFor("c1"), args, bearer()); !errors.Is(err, errBadRequest) {
			t.Errorf("%v: %v, want a bad request", args, err)
		}
	}
}

// The answer stays within anomalyRankChars: examples go first, then the last findings, and the answer says so.
func TestAnomalyRank_KeepsTheAnswerShortAndSaysWhatWasCut(t *testing.T) {
	findings := make([]string, 10)
	for i := range findings {
		findings[i] = anomalyFinding(i, true)
	}
	fakeK8sService(t, func(r *http.Request) (int, string) { return 200, anomalyReply(findings) })
	out, err := handleAnomalyRank(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if len(out) > anomalyRankChars {
		t.Fatalf("%d characters", len(out))
	}
	m := decode(t, out)
	listed := m["findings"].([]interface{})
	if m["examples_note"] == nil || m["findings_total"] != float64(10) || len(listed) == 0 {
		t.Fatalf("%s", out)
	}
	if first := listed[0].(map[string]interface{}); first["target"] != "Pod/web-0-a-with-a-rather-long-generated-name" {
		t.Fatalf("the first finding is not the first one ranked: %v", first)
	}
	if len(listed) < 10 && !strings.Contains(fmt.Sprint(m["findings_note"]), fmt.Sprintf("first %d of the 10", len(listed))) {
		t.Fatalf("cut without saying so: %v", m["findings_note"])
	}
}

// Every check that could not run, or ran on part of what it reads, keeps its name and reason however long the answer is:
// only examples and the last findings are cut.
func TestAnomalyRank_KeepsEveryReasonACheckDidNotRun(t *testing.T) {
	findings := make([]string, 10)
	for i := range findings {
		findings[i] = anomalyFinding(i, true)
	}
	reply := strings.Replace(anomalyReply(findings), `"not_run":[`,
		`"partial":[{"check":"trace_latency","reason":"not compared, no server spans in the window before: service pay"}],`+
			`"not_run":[{"check":"error_log_patterns","reason":"`+strings.Repeat("the log store does not serve log shapes ", 8)+`"},`, 1)
	fakeK8sService(t, func(r *http.Request) (int, string) { return 200, reply })
	out, err := handleAnomalyRank(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
	if err != nil || len(out) > anomalyRankChars {
		t.Fatalf("%d characters, %v", len(out), err)
	}
	m := decode(t, out)
	for _, want := range []string{"node_conditions_not_cpu", "the nodes could not be listed: forbidden", "error_log_patterns", strings.Repeat("the log store does not serve log shapes ", 8),
		"not compared, no server spans in the window before: service pay", "memory_near_limit"} {
		if !strings.Contains(out, want) {
			t.Errorf("%q was cut: %s", want, out)
		}
	}
	if m["findings_note"] == nil {
		t.Fatalf("not cut: %s", out)
	}
}

// no_baseline comes right after the windows, before the counts and the findings the model reads after it, and stays when
// the answer is cut; an answer without it is written as the key list before it wrote it.
func TestAnomalyRank_NoBaselineComesFirstAndStays(t *testing.T) {
	findings := make([]string, 10)
	for i := range findings {
		findings[i] = anomalyFinding(i, true)
	}
	noBaseline := `"no_baseline":{"compared":30,"no_earlier_data":30,"note":"Most values compared have no data in the window before, so the findings show what is there now, not what changed. ` +
		`Read the namespace's events, recent changes and logs before following the first finding."}`
	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, strings.Replace(anomalyReply(findings), `"findings":[`, noBaseline+`,"findings":[`, 1)
	})
	out, err := handleAnomalyRank(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
	if err != nil || len(out) > anomalyRankChars {
		t.Fatalf("%d characters, %v", len(out), err)
	}
	if !strings.Contains(out, `"compared_with":{"end":"2026-11-15T00:30:00Z","start":"2026-11-14T23:30:00Z"},`+noBaseline+`,"findings_total":10,`) {
		t.Fatalf("no_baseline is not right after the windows: %s", out)
	}
	if m := decode(t, out); m["findings_note"] == nil {
		t.Fatalf("not cut: %s", out)
	}

	before := []string{"namespace", "workload", "window", "compared_with", "findings_total", "findings_note", "examples_note", "call_order", "not_run", "normal", "store_queries"}
	reply := anomalyReply([]string{anomalyFinding(1, true)})
	fakeK8sService(t, func(r *http.Request) (int, string) { return 200, reply })
	out, err = handleAnomalyRank(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	want, err := marshalOrdered(decode(t, reply), before, anomalyLastKeys)
	if err != nil || out != want || strings.Contains(out, "no_baseline") {
		t.Fatalf("without no_baseline\n%s\nwant\n%s", out, want)
	}
}

func TestAnomalyRank_OffIsUnavailableWithTheIssueCheckInstead(t *testing.T) {
	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 404, `{"detail":"anomaly ranking is off (features.anomalyRank.enabled)"}`
	})
	out, err := handleAnomalyRank(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
	if m := decode(t, out); err != nil || m["status"] != "unavailable" || m["alternative"] != "issues" {
		t.Fatalf("off: %s %v", out, err)
	}
}

// What leaves for the model goes through the masking: a password in a message does not stay, the rest does.
func TestAnomalyRank_TheMaskingTakesAPasswordInASummary(t *testing.T) {
	finding := `{"check":"issues","target":"Pod/web-1-a","verdict":"anomalous","summary":"critical: CrashLoopBackOff dial postgres://app:fake-db-password@db.shop:5432 refused","new":true}`
	fakeK8sService(t, func(r *http.Request) (int, string) { return 200, anomalyReply([]string{finding}) })
	out, err := handleAnomalyRank(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	masked, _ := redactToolOutput(out)
	if strings.Contains(masked, "fake-db-password") || !strings.Contains(masked, "CrashLoopBackOff") || !strings.Contains(masked, "Pod/web-1-a") {
		t.Fatalf("masked: %s", masked)
	}
}

func fitInput(findings int, withHighest bool) map[string]interface{} {
	var fs []interface{}
	for i := 0; i < findings; i++ {
		fs = append(fs, map[string]interface{}{"check": "restarts", "target": fmt.Sprintf("Pod/web-%d-a-with-a-rather-long-generated-name", i), "verdict": "anomalous",
			"summary": fmt.Sprintf("%d restarts in the window, 1 in the window before and some more words to fill the line", i+2), "before": 1, "now": i + 2, "ratio": i + 2})
	}
	reply := map[string]interface{}{"namespace": "shop", "findings": fs, "findings_total": findings, "normal": []interface{}{"memory", "cpu"}}
	if withHighest {
		var hs []interface{}
		for i := 0; i < 6; i++ {
			hs = append(hs, map[string]interface{}{"check": "cpu_throttling", "target": fmt.Sprintf("Deployment/normal-workload-%d", i), "value": 0.1, "span": "window", "threshold": 0.25})
		}
		reply["highest"] = hs
	}
	return reply
}

func TestFitAnomaliesCutsTheHighestValuesBeforeAFinding(t *testing.T) {
	with := fitInput(12, true)
	if full, _ := marshalOrdered(with, anomalyFirstKeys, anomalyLastKeys); len(full) <= anomalyRankChars {
		t.Fatalf("the input must be over the limit: %d", len(full))
	}
	out, err := fitAnomalies(with)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(out, `"verdict":"anomalous"`) != 12 || strings.Contains(out, `"highest":`) || !strings.Contains(out, `"highest_note"`) || strings.Contains(out, "findings_note") {
		t.Fatalf("%d chars: %s", len(out), out)
	}
	// without highest the answer is what it was: the findings are cut as before and no highest_note shows
	plain, err := fitAnomalies(fitInput(40, false))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(plain, "highest_note") || !strings.Contains(plain, "findings_note") || len(plain) > anomalyRankChars {
		t.Fatalf("%d chars: %s", len(plain), plain)
	}
	short, _ := fitAnomalies(fitInput(2, true))
	if !strings.Contains(short, `"highest":`) || strings.Contains(short, "highest_note") {
		t.Fatalf("a short answer keeps highest: %s", short)
	}
}

// fitAnomaliesBefore is fitAnomalies as it was before findings_cut_by_check: the cuts are the same, nothing is named.
func fitAnomaliesBefore(reply map[string]interface{}) (string, error) {
	out, err := marshalOrdered(reply, anomalyFirstKeys, anomalyLastKeys)
	if err != nil || len(out) <= anomalyRankChars {
		return out, err
	}
	findings, _ := reply["findings"].([]interface{})
	for i := len(findings) - 1; i >= 0 && len(out) > anomalyRankChars; i-- {
		f, _ := findings[i].(map[string]interface{})
		if _, ok := f["examples"]; !ok {
			continue
		}
		delete(f, "examples")
		reply["examples_note"] = "Examples were left out of the last findings to keep the answer short; read those objects for them."
		if out, err = marshalOrdered(reply, anomalyFirstKeys, anomalyLastKeys); err != nil {
			return "", err
		}
	}
	if _, ok := reply["highest"]; ok && len(out) > anomalyRankChars {
		delete(reply, "highest")
		reply["highest_note"] = "The highest values of the checks that found nothing were left out to keep the answer short."
		if out, err = marshalOrdered(reply, anomalyFirstKeys, anomalyLastKeys); err != nil {
			return "", err
		}
	}
	listed := len(findings)
	for len(out) > anomalyRankChars && listed > 1 {
		listed--
		reply["findings"] = findings[:listed]
		reply["findings_note"] = fmt.Sprintf("The first %d of the %d findings are listed, the rest cut to keep the answer short; narrow with workload_kind and workload_name or a shorter window.",
			listed, len(findings))
		if out, err = marshalOrdered(reply, anomalyFirstKeys, anomalyLastKeys); err != nil {
			return "", err
		}
	}
	return out, nil
}

// fitChecked is fitInput with its last findings of another check, so a cut takes whole checks out of the list.
func fitChecked(findings, other int, k8sCut map[string]interface{}) map[string]interface{} {
	reply := fitInput(findings, false)
	fs := reply["findings"].([]interface{})
	for i := len(fs) - other; i < len(fs); i++ {
		if i >= 0 {
			fs[i].(map[string]interface{})["check"] = "cpu_throttling"
		}
	}
	if k8sCut != nil {
		reply["findings_cut_by_check"] = k8sCut
		reply["findings_total"] = findings + 2
	}
	return reply
}

func cutCountSum(t *testing.T, m map[string]interface{}) float64 {
	t.Helper()
	cut, _ := m["findings_cut_by_check"].(map[string]interface{})
	var sum float64
	for _, n := range cut {
		sum += n.(float64)
	}
	return sum
}

// A cut here adds the cut findings' checks to what k8s-service counted; the findings listed are those the cut left before.
func TestFitAnomaliesNamesTheChecksItCutAndKeepsTheListAsItWas(t *testing.T) {
	t.Setenv("AI_ANOMALY_WORKLOAD_PEAKS", "true")
	out, err := fitAnomalies(fitChecked(40, 4, map[string]interface{}{"cpu_throttling": float64(2)}))
	if err != nil {
		t.Fatal(err)
	}
	before, err := fitAnomaliesBefore(fitChecked(40, 4, map[string]interface{}{"cpu_throttling": float64(2)}))
	if err != nil {
		t.Fatal(err)
	}
	m, b := decode(t, out), decode(t, before)
	if fmt.Sprint(m["findings"]) != fmt.Sprint(b["findings"]) || m["findings_note"] != b["findings_note"] {
		t.Fatalf("the list changed:\n%s\n%s", out, before)
	}
	listed := m["findings"].([]interface{})
	cut := m["findings_cut_by_check"].(map[string]interface{})
	if cut["cpu_throttling"] != float64(2+4) || cut["restarts"] != float64(40-4-len(listed)) {
		t.Fatalf("%v of %d listed", cut, len(listed))
	}
	// findings_total is the 40 read here plus the 2 k8s-service cut
	if got, want := cutCountSum(t, m), m["findings_total"].(float64)-float64(len(listed)); got != want {
		t.Fatalf("the counts add to %v, the findings not listed to %v", got, want)
	}
	// the field is not cut: the answer may pass the limit by it and by nothing else
	if len(out) > anomalyRankChars+300 {
		t.Fatalf("%d chars", len(out))
	}
}

// With no cut here the answer's bytes are as they were, with k8s-service's counts or without.
func TestFitAnomaliesWithNothingCutHereIsAsItWas(t *testing.T) {
	t.Setenv("AI_ANOMALY_WORKLOAD_PEAKS", "true")
	for _, k8sCut := range []map[string]interface{}{nil, {"issues": float64(1)}} {
		out, _ := fitAnomalies(fitChecked(3, 1, k8sCut))
		before, _ := fitAnomaliesBefore(fitChecked(3, 1, k8sCut))
		if out != before {
			t.Fatalf("changed:\n%s\n%s", out, before)
		}
	}
}

// With the switch off, k8s-service sends no counts and the answer is the answer it was, however much is cut.
func TestFitAnomaliesWithTheSwitchOffIsAsItWas(t *testing.T) {
	t.Setenv("AI_ANOMALY_WORKLOAD_PEAKS", "")
	out, _ := fitAnomalies(fitChecked(40, 4, nil))
	before, _ := fitAnomaliesBefore(fitChecked(40, 4, nil))
	if out != before || strings.Contains(out, "findings_cut_by_check") {
		t.Fatalf("changed:\n%s\n%s", out, before)
	}
}

// Over many answers: every check of the input's findings or counts is named in the output's findings or counts, and the
// counts add up to the findings not listed.
func TestFitAnomaliesLeavesNoCheckOutOfTheAnswer(t *testing.T) {
	t.Setenv("AI_ANOMALY_WORKLOAD_PEAKS", "true")
	rng := rand.New(rand.NewSource(3))
	for i := 0; i < 200; i++ {
		n, other, k := 1+rng.Intn(45), rng.Intn(8), rng.Intn(4)
		var k8s map[string]interface{}
		if k > 0 {
			k8s = map[string]interface{}{"issues": float64(k)}
		}
		in := fitChecked(n, other, k8s)
		if k > 0 {
			in["findings_total"] = float64(n + k)
		} else {
			in["findings_total"] = float64(n)
		}
		want := map[string]bool{}
		for _, f := range in["findings"].([]interface{}) {
			want[f.(map[string]interface{})["check"].(string)] = true
		}
		for c := range k8s {
			want[c] = true
		}
		out, err := fitAnomalies(in)
		if err != nil {
			t.Fatal(err)
		}
		m := decode(t, out)
		listed := m["findings"].([]interface{})
		have := map[string]bool{}
		for _, f := range listed {
			have[f.(map[string]interface{})["check"].(string)] = true
		}
		cut, _ := m["findings_cut_by_check"].(map[string]interface{})
		for c := range cut {
			have[c] = true
		}
		for c := range want {
			if !have[c] {
				t.Fatalf("case %d: %s is nowhere in %s", i, c, out)
			}
		}
		if got, wantSum := cutCountSum(t, m), m["findings_total"].(float64)-float64(len(listed)); got != wantSum {
			t.Fatalf("case %d: counts %v, not listed %v: %s", i, got, wantSum, out)
		}
	}
}

// fitPadded is fitInput with pad characters added to each summary and the counts k8s-service sends, if any.
func fitPadded(findings, pad int, k8sCut map[string]interface{}) map[string]interface{} {
	reply := fitInput(findings, false)
	for _, f := range reply["findings"].([]interface{}) {
		m := f.(map[string]interface{})
		m["summary"] = m["summary"].(string) + strings.Repeat("x", pad)
	}
	if k8sCut != nil {
		reply["findings_cut_by_check"] = k8sCut
	}
	return reply
}

// fitWithoutField is the answer's bytes with findings_cut_by_check left out.
func fitWithoutField(t *testing.T, out string) string {
	t.Helper()
	m := decode(t, out)
	delete(m, "findings_cut_by_check")
	s, err := marshalOrdered(m, anomalyFirstKeys, anomalyLastKeys)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// The field k8s-service sends takes nothing from the budget: without the field, the bytes are what they were before it.
func TestFitAnomaliesTheCountsTakeNothingFromTheBudget(t *testing.T) {
	t.Setenv("AI_ANOMALY_WORKLOAD_PEAKS", "true")
	k8s := func() map[string]interface{} {
		return map[string]interface{}{"cpu_throttling": float64(2), "issues": float64(1)}
	}
	// ten findings, 59 characters added to each summary: the case the field once took a finding from
	out, err := fitAnomalies(fitPadded(10, 59, k8s()))
	if err != nil {
		t.Fatal(err)
	}
	before, err := fitAnomaliesBefore(fitPadded(10, 59, nil))
	if err != nil {
		t.Fatal(err)
	}
	if got := fitWithoutField(t, out); got != before {
		t.Fatalf("changed:\n%s\n%s", got, before)
	}
	if strings.Count(out, `"verdict":"anomalous"`) != 10 || !strings.Contains(out, `"findings_cut_by_check":{"cpu_throttling":2,"issues":1}`) {
		t.Fatalf("%s", out)
	}
	// every added length from 0 to 119, with and without the field and with 1 to 10 findings
	for n := 1; n <= 10; n++ {
		for pad := 0; pad < 120; pad++ {
			out, err := fitAnomalies(fitPadded(n, pad, k8s()))
			if err != nil {
				t.Fatal(err)
			}
			before, err := fitAnomaliesBefore(fitPadded(n, pad, nil))
			if err != nil {
				t.Fatal(err)
			}
			if got := fitWithoutField(t, out); got != before {
				t.Fatalf("%d findings, %d added: changed:\n%s\n%s", n, pad, got, before)
			}
			if !strings.Contains(out, `"findings_cut_by_check"`) {
				t.Fatalf("%d findings, %d added: the counts are gone: %s", n, pad, out)
			}
		}
	}
}

// What k8s-service sent for ten findings with four more cut here: the checks are counted together.
func TestFitAnomaliesAddsTheChecksCutHereToThoseOfK8sService(t *testing.T) {
	t.Setenv("AI_ANOMALY_WORKLOAD_PEAKS", "true")
	in := fitPadded(10, 0, map[string]interface{}{"A": float64(2)})
	fs := in["findings"].([]interface{})
	for i, f := range fs {
		check := "A"
		if i >= 6 {
			check = "B"
		}
		f.(map[string]interface{})["check"] = check
		f.(map[string]interface{})["summary"] = f.(map[string]interface{})["summary"].(string) + strings.Repeat("x", 120)
	}
	out, err := fitAnomalies(in)
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	listed := len(m["findings"].([]interface{}))
	cut := m["findings_cut_by_check"].(map[string]interface{})
	if listed >= 10 || cut["A"] != float64(2+max(0, 6-listed)) || cut["B"] != float64(4-max(0, listed-6)) {
		t.Fatalf("%d listed, %v: %s", listed, cut, out)
	}
}
