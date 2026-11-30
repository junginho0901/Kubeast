package anomaly

import (
	"maps"
	"slices"
	"testing"

	"github.com/prometheus/client_golang/prometheus"
)

// gatherChecks reads m as a scrape would, by "<check>/<outcome>", failing on any other label.
func gatherChecks(t *testing.T, m *checkMetrics) map[string]float64 {
	t.Helper()
	reg := prometheus.NewPedanticRegistry()
	reg.MustRegister(m.runs)
	families, err := reg.Gather()
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]float64{}
	for _, f := range families {
		if f.GetName() != "kubeast_anomaly_checks_total" {
			t.Errorf("unexpected metric %s", f.GetName())
		}
		for _, s := range f.GetMetric() {
			labels := map[string]string{}
			var names []string
			for _, l := range s.GetLabel() {
				labels[l.GetName()] = l.GetValue()
				names = append(names, l.GetName())
			}
			if !slices.Equal(names, []string{"check", "outcome", "service"}) || labels["service"] != "k8s" {
				t.Errorf("labelled %v", labels)
			}
			got[labels["check"]+"/"+labels["outcome"]] = s.GetCounter().GetValue()
		}
	}
	return got
}

func anomalous(check string) Finding {
	return Finding{Check: check, Target: "Pod/a", Verdict: VerdictAnomalous}
}

func TestOutcomeIsWhereAssemblePutsTheCheck(t *testing.T) {
	results := []CheckResult{
		{Check: CheckIssues, Findings: []Finding{anomalous(CheckIssues)}},
		{Check: CheckRestarts, Findings: []Finding{{Check: CheckRestarts, Target: "Pod/a", Verdict: VerdictNormal}}},
		{Check: CheckMemoryNearLimit},
		{Check: CheckCPUThrottling, NotRun: NoSeries},
		{Check: CheckErrorLogCounts, Findings: []Finding{{Check: CheckErrorLogCounts, Verdict: VerdictNormal}, anomalous(CheckErrorLogCounts)}},
		{Check: CheckTraceErrors, NotRun: "no trace store for this cluster"},
	}
	res := Assemble("shop", nil, Window{}, results, 0)
	found := map[string]bool{}
	for _, f := range res.Findings {
		found[f.Check] = true
	}
	for _, r := range results {
		var want string
		switch {
		case slices.Contains(res.Normal, r.Check):
			want = VerdictNormal
		case slices.ContainsFunc(res.NotRun, func(n NotRun) bool { return n.Check == r.Check }):
			want = VerdictNotRun
		case found[r.Check]:
			want = VerdictAnomalous
		}
		if got := Outcome(r); got != want {
			t.Errorf("%s: Outcome %q, Assemble put it as %q", r.Check, got, want)
		}
	}
}

func TestEachCheckOfARankingCountsOnceByItsOutcome(t *testing.T) {
	m := newCheckMetrics()
	m.count([]CheckResult{
		{Check: CheckIssues, Findings: []Finding{anomalous(CheckIssues)}},
		{Check: CheckMemoryNearLimit},
		{Check: CheckErrorLogShapes, Findings: []Finding{anomalous(CheckErrorLogShapes)}},
		// a check the audit row left out is put again as not run: the last result of a check stands, as in Assemble
		{Check: CheckErrorLogShapes, NotRun: "the audit log could not take this read's row"},
		{Check: "made_up", NotRun: "a check no ranking has"},
	})
	m.count([]CheckResult{{Check: CheckIssues}})
	want := map[string]float64{
		CheckIssues + "/" + VerdictAnomalous:       1,
		CheckIssues + "/" + VerdictNormal:          1,
		CheckMemoryNearLimit + "/" + VerdictNormal: 1,
		CheckErrorLogShapes + "/" + VerdictNotRun:  1,
	}
	if got := gatherChecks(t, m); !maps.Equal(got, want) {
		t.Fatalf("counted %v, want %v", got, want)
	}
}

func TestNothingIsCountedBeforeARanking(t *testing.T) {
	if got := gatherChecks(t, newCheckMetrics()); len(got) != 0 {
		t.Fatalf("series before any ranking: %v", got)
	}
}
