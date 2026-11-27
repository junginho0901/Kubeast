package anomaly

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func stamp(t time.Time) string { return t.UTC().Format(time.RFC3339) }

func onsetRows() []IssueRow {
	ago := func(d time.Duration) string { return stamp(now.Add(-d)) }
	return []IssueRow{
		{Kind: "Pod", Name: "notifier-1", Severity: "critical", Reason: "CrashLoopBackOff", Since: ago(20 * time.Minute), FirstSeen: ago(20 * time.Minute)},
		{Kind: "Pod", Name: "web-1", Severity: "critical", Reason: "CrashLoopBackOff", Since: ago(3 * time.Minute), FirstSeen: ago(3 * time.Minute)},
		{Kind: "Pod", Name: "catalog-1", Severity: "warning", Reason: "Unhealthy", Message: "Readiness probe failed: connect: connection refused",
			FirstSeen: ago(10 * time.Minute), LastSeen: ago(10 * time.Minute), Background: BackgroundStopped},
	}
}

func onsetOthers() []CheckResult {
	return []CheckResult{
		{Check: CheckErrorLogCounts, Findings: []Finding{{Check: CheckErrorLogCounts, Target: "container storefront", Verdict: VerdictAnomalous, noEarlier: true, Now: f(40)}}},
		{Check: CheckMemoryNearLimit, Findings: []Finding{{Check: CheckMemoryNearLimit, Target: "Pod/cart-1 container main", Verdict: VerdictAnomalous, Ratio: f(1.6), Now: f(0.95)}}},
	}
}

// Against the symptom's start the caller gave, what failed without a gap from more than OnsetSlack before it is background,
// and what the record shows stopped is background whatever the start; background comes after everything else.
func TestOnsetSetsTheIssuesAgainstTheSymptomsStart(t *testing.T) {
	w := Window{Start: now.Add(-time.Hour), End: now}
	run := func(onset *Onset) Result {
		return AssembleOnset("shop", nil, w, append([]CheckResult{FromIssues(onsetRows(), folded(nil, nil, w))}, onsetOthers()...), 0, nil, onset)
	}
	res := run(&Onset{})
	wantOrder(t, res, "issues Pod/notifier-1", "issues Pod/web-1", "error_log_counts container storefront", "memory_near_limit Pod/cart-1 container main", "issues Pod/catalog-1")
	last := res.Findings[4]
	if last.Background != BackgroundStopped || last.FirstSeen != stamp(now.Add(-10*time.Minute)) ||
		last.Summary != "warning event at "+stamp(now.Add(-10*time.Minute))+", not failing now: Unhealthy Readiness probe failed: connect: connection refused" {
		t.Fatalf("%+v", last)
	}
	if res.SymptomStart != "" || res.BackgroundNote != BackgroundNote || res.Findings[0].Background != "" || res.Findings[0].FirstSeen != stamp(now.Add(-20*time.Minute)) {
		t.Fatalf("%+v", res)
	}

	res = run(&Onset{SymptomStart: now.Add(-5 * time.Minute)})
	wantOrder(t, res, "issues Pod/web-1", "error_log_counts container storefront", "memory_near_limit Pod/cart-1 container main", "issues Pod/notifier-1", "issues Pod/catalog-1")
	if res.Findings[3].Background != BackgroundBeforeSymptom || res.Findings[0].Background != "" || res.SymptomStart != stamp(now.Add(-5*time.Minute)) {
		t.Fatalf("%+v", res)
	}
	// a failure that began within OnsetSlack before the symptom keeps its place
	res = run(&Onset{SymptomStart: now.Add(-22 * time.Minute)})
	if res.Findings[0].Target != "Pod/notifier-1" || res.Findings[0].Background != "" {
		t.Fatalf("%+v", res.Findings)
	}
}

// With no start given, a state there all through the window before is background unless another check found it worse.
func TestOnsetWithoutAStartSetsApartWhatWasThereBeforeAndGotNoWorse(t *testing.T) {
	w := Window{Start: now.Add(-time.Hour), End: now}
	old := IssueRow{Kind: "Pod", Name: "notifier-1", Severity: "critical", Reason: "CrashLoopBackOff", Since: "2026-11-14T20:00:00Z", Before: true}
	grew := Finding{Check: CheckRestarts, Target: "Pod/notifier-1", Verdict: VerdictAnomalous, Ratio: f(3), Now: f(9)}
	for name, c := range map[string]struct {
		others []CheckResult
		start  time.Time
		want   string
	}{
		"there before, no worse":              {nil, time.Time{}, BackgroundBeforeWindow},
		"there before, worse":                 {[]CheckResult{{Check: CheckRestarts, Findings: []Finding{grew}}}, time.Time{}, ""},
		"there before, worse, start given":    {[]CheckResult{{Check: CheckRestarts, Findings: []Finding{grew}}}, now.Add(-5 * time.Minute), ""},
		"there before, no worse, start given": {nil, now.Add(-5 * time.Minute), BackgroundBeforeSymptom},
	} {
		res := AssembleOnset("shop", nil, w, append([]CheckResult{FromIssues([]IssueRow{old}, folded(nil, nil, w))}, c.others...), 0, nil, &Onset{SymptomStart: c.start})
		for _, fd := range res.Findings {
			if fd.Check == CheckIssues && fd.Background != c.want {
				t.Errorf("%s: %+v", name, fd)
			}
		}
	}
}

// The terminations of background pods alone are background; with another pod's among them they are not.
func TestOnsetTheTerminationsOfBackgroundPodsAreBackground(t *testing.T) {
	w := Window{Start: now.Add(-time.Hour), End: now}
	crashed := func(name string, ended time.Duration) map[string]interface{} {
		return map[string]interface{}{"name": name, "owner_references": owners("ReplicaSet", "rs"), "created_at": now.Add(-5 * time.Hour).Format(time.RFC3339),
			"containers": []map[string]interface{}{{"name": "main", "restart_count": int32(9),
				"last_state": map[string]interface{}{"terminated": map[string]interface{}{"reason": "Error", "exit_code": int32(1), "finished_at": now.Add(-ended).Format(time.RFC3339)}}}}}
	}
	run := func(pods ...map[string]interface{}) Finding {
		res := AssembleOnset("shop", nil, w, []CheckResult{FromIssues(onsetRows(), folded(pods, nil, w)), FromCrashReasons(folded(pods, nil, w))}, 0, nil,
			&Onset{SymptomStart: now.Add(-5 * time.Minute)})
		for _, fd := range res.Findings {
			if fd.Check == CheckCrashReasons {
				return fd
			}
		}
		t.Fatalf("no termination found: %+v", res)
		return Finding{}
	}
	if fd := run(crashed("notifier-1", 4*time.Minute), crashed("catalog-1", 12*time.Minute)); fd.Background != BackgroundBeforeSymptom || fd.FirstSeen != stamp(now.Add(-12*time.Minute)) {
		t.Fatalf("%+v", fd)
	}
	if fd := run(crashed("notifier-1", 4*time.Minute), crashed("web-1", 2*time.Minute)); fd.Background != "" {
		t.Fatalf("%+v", fd)
	}
}

// An error shape says its first sample in the window, a failed share its first step past ErrorShare and a slow service its
// first step at the level it was found at.
func TestOnsetLogsAndTracesSayWhenTheyBegan(t *testing.T) {
	end := now.Truncate(time.Minute)
	w := Window{Start: end.Add(-time.Hour), End: end}
	at := func(d time.Duration) int64 { return end.Add(-d).Unix() }
	shapes := FromPatterns([]PatternSample{
		{Pattern: "level=error msg=request failed upstream=cart status=404", Level: "error", Samples: [][2]int64{{at(20 * time.Minute), 3}, {at(10 * time.Minute), 4}}},
		{Pattern: "level=info msg=served", Level: "info", Samples: [][2]int64{{at(90 * time.Minute), 50}, {at(5 * time.Minute), 50}}},
	}, w)
	var requests, errs, p90 []TraceSeries
	reqs, fails, slow := TraceSeries{Service: "cart"}, TraceSeries{Service: "cart"}, TraceSeries{Service: "cart"}
	for d := 115 * time.Minute; d > 0; d -= 5 * time.Minute {
		reqs.Points = append(reqs.Points, [2]float64{float64(at(d)), 100})
		p := 0.05
		switch d {
		case 15 * time.Minute:
			fails.Points = append(fails.Points, [2]float64{float64(at(d)), 1})
		case 10 * time.Minute:
			fails.Points, p = append(fails.Points, [2]float64{float64(at(d)), 20}), 0.3
		case 5 * time.Minute:
			fails.Points, p = append(fails.Points, [2]float64{float64(at(d)), 40}), 0.25
		}
		slow.Points = append(slow.Points, [2]float64{float64(at(d)), p})
	}
	requests, errs, p90 = []TraceSeries{reqs}, []TraceSeries{fails}, []TraceSeries{slow}
	res := AssembleOnset("shop", nil, w, []CheckResult{shapes, FromTraceErrors(requests, errs, w), FromTraceLatency(p90, w)}, 0, nil, &Onset{})
	want := map[string]string{
		"error_log_patterns level=error msg=request failed upstream=cart status=404": stamp(end.Add(-20 * time.Minute)),
		"trace_errors service cart":  stamp(end.Add(-10 * time.Minute)),
		"trace_latency service cart": stamp(end.Add(-10 * time.Minute)),
	}
	for _, fd := range res.Findings {
		key := fd.Check + " " + fd.Target
		if fd.FirstSeen != want[key] || fd.Background != "" {
			t.Errorf("%s: first_seen %q, want %q (%+v)", key, fd.FirstSeen, want[key], fd)
		}
		delete(want, key)
	}
	if len(want) > 0 {
		t.Fatalf("not found: %v in %+v", want, res.Findings)
	}
	if res.BackgroundNote != "" {
		t.Fatalf("%+v", res)
	}
}

// Without an Onset the answer is the one AssembleWith gives, with none of its fields.
func TestWithoutAnOnsetTheAnswerIsAsBefore(t *testing.T) {
	w := Window{Start: now.Add(-time.Hour), End: now}
	results := func() []CheckResult {
		return append([]CheckResult{FromIssues(onsetRows(), folded(nil, nil, w))}, onsetOthers()...)
	}
	a, err := json.Marshal(AssembleWith("shop", nil, w, results(), 0, nil))
	if err != nil {
		t.Fatal(err)
	}
	b, err := json.Marshal(AssembleOnset("shop", nil, w, results(), 0, nil, nil))
	if err != nil {
		t.Fatal(err)
	}
	if string(a) != string(b) {
		t.Fatalf("\n%s\n%s", a, b)
	}
	for _, field := range []string{"first_seen", "background", "symptom_start", "background_note"} {
		if strings.Contains(string(a), `"`+field+`"`) {
			t.Errorf("%s: %s", field, a)
		}
	}
}
