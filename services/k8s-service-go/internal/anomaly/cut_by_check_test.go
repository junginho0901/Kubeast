package anomaly

import (
	"encoding/json"
	"math/rand"
	"testing"
	"time"
)

func cutWindow() Window { return Window{Start: now.Add(-time.Hour), End: now} }

func manyOf(check string, n int) []Finding {
	var out []Finding
	for i := 0; i < n; i++ {
		v := float64(i + 1)
		out = append(out, Finding{Check: check, Target: "Pod/" + check + string(rune('a'+i)), Verdict: VerdictAnomalous, Now: &v})
	}
	return out
}

// The findings ranked below MaxFindings are counted by their check, so a check whose findings are all cut is still named.
func TestAssemble_CountsTheCutFindingsByCheck(t *testing.T) {
	two := 2.0
	results := []CheckResult{
		{Check: CheckRestarts, Findings: manyOf(CheckRestarts, 10)},
		{Check: CheckCPUThrottling, Findings: []Finding{
			{Check: CheckCPUThrottling, Target: "Pod/x", Verdict: VerdictAnomalous, Now: &two, Ratio: &two},
			{Check: CheckCPUThrottling, Target: "Pod/y", Verdict: VerdictAnomalous, Now: &two, Ratio: &two}}},
	}
	res := Assemble("shop", nil, cutWindow(), results, 0)
	if len(res.Findings) != MaxFindings || res.FindingsTotal != 12 {
		t.Fatalf("%d findings of %d", len(res.Findings), res.FindingsTotal)
	}
	sum := 0
	for _, n := range res.CutByCheck {
		sum += n
	}
	if sum != res.FindingsTotal-len(res.Findings) {
		t.Fatalf("cut %v, total %d, listed %d", res.CutByCheck, res.FindingsTotal, len(res.Findings))
	}
	for c := range res.CutByCheck {
		if c != CheckRestarts && c != CheckCPUThrottling {
			t.Fatalf("a check that found nothing is named: %v", res.CutByCheck)
		}
	}
}

// With MaxFindings or fewer nothing is cut: the answer's JSON has no such key.
func TestAssemble_NothingCutHasNoCutByCheck(t *testing.T) {
	res := Assemble("shop", nil, cutWindow(), []CheckResult{{Check: CheckRestarts, Findings: manyOf(CheckRestarts, MaxFindings)}}, 0)
	if res.CutByCheck != nil {
		t.Fatalf("%v", res.CutByCheck)
	}
	out, err := json.Marshal(res)
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(out, &m); err != nil {
		t.Fatal(err)
	}
	if _, ok := m["findings_cut_by_check"]; ok {
		t.Fatalf("%s", out)
	}
}

// Whatever the findings, the counts add up to the findings not listed.
func TestAssemble_TheCutCountsAddUpToTheFindingsNotListed(t *testing.T) {
	rng := rand.New(rand.NewSource(7))
	for i := 0; i < 200; i++ {
		var results []CheckResult
		for _, c := range []string{CheckRestarts, CheckCPUThrottling, CheckCrashReasons, CheckIssues} {
			results = append(results, CheckResult{Check: c, Findings: manyOf(c, rng.Intn(9))})
		}
		res := Assemble("shop", nil, cutWindow(), results, 0)
		sum := 0
		for _, n := range res.CutByCheck {
			sum += n
		}
		if sum != res.FindingsTotal-len(res.Findings) {
			t.Fatalf("case %d: cut %v, total %d, listed %d", i, res.CutByCheck, res.FindingsTotal, len(res.Findings))
		}
	}
}
