package alertengine

import (
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
)

// reconfigured is Reconfigure for the tests that look at instances only.
func reconfigured(before, after alertrules.Rule, instances []Instance, now time.Time) ([]Instance, []Change) {
	s, changes := Reconfigure(before, after, State{Instances: instances}, now)
	return s.Instances, changes
}

// A state left by another version of the rule, as a new evaluator finds it after an edit nobody evaluated.
func TestStateOfAnotherRuleVersion(t *testing.T) {
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	old := now.Add(-time.Hour)
	rule := alertrules.Rule{ID: "r", Name: "cpu", ForS: 60, KeepFiringForS: 600, Version: 3}
	kept := map[string]string{"alertname": "cpu", "pod": "a"}
	waiting := map[string]string{"alertname": "cpu", "pod": "b"}
	gone := map[string]string{"alertname": "cpu", "pod": "c"}
	firing := func(l map[string]string) Instance {
		return Instance{Fingerprint: Fingerprint("r", l), Labels: l, Phase: PhaseFiring, ActiveAt: old, FiredAt: old}
	}
	res := EvalResult{Series: []Series{{Labels: kept}, {Labels: waiting}}}
	for _, c := range []struct {
		was     int
		waiting Phase
		gone    Phase
	}{
		{2, PhasePending, PhaseNormal},
		{3, PhaseFiring, PhaseFiring},
		{0, PhaseFiring, PhaseFiring}, // a state that names no version is taken as this one
	} {
		prev := State{Health: RuleHealth{Health: HealthOK, RuleVersion: c.was}, Instances: []Instance{
			firing(kept), firing(gone), {Fingerprint: Fingerprint("r", waiting), Labels: waiting, Phase: PhasePending, ActiveAt: old},
		}}
		next, _ := Step(rule, prev, res, now)
		got := map[string]Phase{}
		for _, in := range next.Instances {
			got[in.Labels["pod"]] = in.Phase
		}
		if got["a"] != PhaseFiring || got["b"] != c.waiting || got["c"] != c.gone || next.Health.RuleVersion != 3 {
			t.Errorf("state of version %d: %v, health version %d; want b %s, c %s", c.was, got, next.Health.RuleVersion, c.waiting, c.gone)
		}
	}

	// A failed evaluation records the version too, so the next one does not count pending again.
	prev := State{Health: RuleHealth{Health: HealthOK, RuleVersion: 2}, Instances: []Instance{
		{Fingerprint: Fingerprint("r", waiting), Labels: waiting, Phase: PhasePending, ActiveAt: old},
	}}
	failed, _ := Step(rule, prev, EvalResult{Failure: &Failure{Class: FailureQuery}}, now)
	if failed.Health.RuleVersion != 3 {
		t.Fatalf("version after a failed evaluation = %d", failed.Health.RuleVersion)
	}
	next, _ := Step(rule, failed, EvalResult{Series: []Series{{Labels: waiting}}}, now.Add(time.Minute))
	if in := next.Instances[0]; !in.ActiveAt.Equal(now) || in.Phase != PhaseFiring {
		t.Fatalf("pending after a failed evaluation = %+v; want it counted from the edit", in)
	}
}

// An edit that Reconfigure applied leaves Step nothing to guess: a changed annotation keeps the time waited.
func TestReconfigureRecordsTheVersion(t *testing.T) {
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	old := now.Add(-time.Hour)
	before := alertrules.Rule{ID: "r", Name: "cpu", ForS: 7200, KeepFiringForS: 600, Version: 1}
	after := before
	after.Version, after.Annotations = 2, map[string]string{"summary": "new"}
	waiting := map[string]string{"alertname": "cpu", "pod": "b"}
	gone := map[string]string{"alertname": "cpu", "pod": "c"}
	s, _ := Reconfigure(before, after, State{Health: RuleHealth{Health: HealthOK, ConsecutiveErrors: 1, RuleVersion: 1}, Instances: []Instance{
		{Fingerprint: Fingerprint("r", waiting), Labels: waiting, Phase: PhasePending, ActiveAt: old},
		{Fingerprint: Fingerprint("r", gone), Labels: gone, Phase: PhaseFiring, ActiveAt: old, FiredAt: old},
	}}, now)
	if s.Health.RuleVersion != 2 || s.Health.Health != HealthOK || s.Health.ConsecutiveErrors != 1 {
		t.Fatalf("health = %+v", s.Health)
	}
	next, _ := Step(after, s, EvalResult{Series: []Series{{Labels: waiting}}}, now)
	for _, in := range next.Instances {
		if in.Labels["pod"] == "b" && !in.ActiveAt.Equal(old) || in.Labels["pod"] == "c" && in.Phase != PhaseFiring {
			t.Fatalf("after an annotation edit: %+v", in)
		}
	}
}

// A label text the database cannot hold is changed before the fingerprint, so the firing and the resolve after a
// reload carry the same labels.
func TestBuildLabelsGivesStorableText(t *testing.T) {
	got := BuildLabels(rule(), map[string]string{"reason": "a\x00b", "k\xffy": "v"}, nil, "", "prod")
	if got["reason"] != "a\uFFFDb" || got["k\uFFFDy"] != "v" {
		t.Fatalf("labels = %q", got)
	}
}

// A second edit before the first evaluation keeps the first one for Step to find.
func TestReconfigureKeepsAnUnseenEdit(t *testing.T) {
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	second := alertrules.Rule{ID: "r", Name: "cpu", Expr: "up == 0", ForS: 600, Version: 2}
	third := second
	third.Version, third.Annotations = 3, map[string]string{"summary": "new"}
	labels := map[string]string{"alertname": "cpu"}
	s, _ := Reconfigure(second, third, State{Health: RuleHealth{Health: HealthOK, RuleVersion: 1}, Instances: []Instance{
		{Fingerprint: Fingerprint("r", labels), Labels: labels, Phase: PhasePending, ActiveAt: now.Add(-time.Hour)},
	}}, now)
	if s.Health.RuleVersion != 1 {
		t.Fatalf("rule version = %d; want the one an evaluation saw", s.Health.RuleVersion)
	}
	next, _ := Step(third, s, EvalResult{Series: []Series{{Labels: labels, Value: 1}}}, now.Add(time.Minute))
	if len(next.Instances) != 1 || next.Instances[0].Phase != PhasePending {
		t.Fatalf("instances = %+v; want the pending counted again", next.Instances)
	}
}
