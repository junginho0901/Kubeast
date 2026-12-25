package alertengine

import (
	"reflect"
	"strconv"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
)

func count(in []Instance, alert string, p Phase) (n int) {
	for _, i := range in {
		if i.Labels["alertname"] == alert && i.Phase == p {
			n++
		}
	}
	return n
}

func TestBuildLabelsIsStableWithExportedNames(t *testing.T) {
	src := map[string]string{
		"cluster": "eks", "exported_cluster": "argo", "exported_exported_cluster": "c",
		"kubeast_state": "x", "exported_kubeast_state": "y",
	}
	for range 100 {
		got := BuildLabels(rule(), src, nil, "", "prod")
		if got["exported_cluster"] != "argo" || got["exported_exported_cluster"] != "c" || got["exported_exported_exported_cluster"] != "eks" ||
			got["exported_kubeast_state"] != "y" || got["exported_exported_kubeast_state"] != "x" {
			t.Fatal(got)
		}
	}
}

func TestOneErrorAlertPerRuleWhenTheStoreGoes(t *testing.T) {
	r := rule()
	var s State
	for i := range 3 {
		s, _ = Step(r, s, fail(FailureQuery), at(time.Duration(i)*time.Minute))
	}
	gone := fail(FailureStoreGone)
	gone.StoreLabel = ""
	s, _ = Step(r, s, gone, at(4*time.Minute))
	if n := count(s.Instances, "KubeastRuleError", PhaseFiring); n != 1 {
		t.Fatal(n, show(s.Instances))
	}
}

func TestUnsentResolvedSurvivesAShortPending(t *testing.T) {
	r := rule(forS(120))
	s := state(inst(r, "a", PhaseFiring))
	fired := s.Instances[0].FiredAt
	if fired.IsZero() {
		t.Fatal("the firing row has no start")
	}
	s, _ = Step(r, s, ok(), at(time.Minute))
	s, _ = Step(r, s, ok(series(r, "a", 1)), at(2*time.Minute))
	s, c := Step(r, s, ok(), at(3*time.Minute))
	in := find(t, s.Instances, "HighCPU", "a")
	if in.Phase != PhaseNormal || !in.ResolvedAt.Equal(at(time.Minute)) || !in.FiredAt.Equal(fired) || in.ResolvedNotified {
		t.Fatalf("%+v", in)
	}
	wantNotes(t, c, "HighCPU:pending>normal:")
	s, _ = Step(r, s, ok(series(r, "a", 1)), at(4*time.Minute))
	s, _ = Step(r, s, ok(series(r, "a", 1)), at(6*time.Minute))
	if in = find(t, s.Instances, "HighCPU", "a"); in.Phase != PhaseFiring || !in.ResolvedAt.IsZero() || !in.FiredAt.Equal(at(6*time.Minute)) {
		t.Fatalf("firing again: %+v", in)
	}
}

func TestSettingsChangedWhileNobodyEvaluated(t *testing.T) {
	for name, c := range map[string]struct {
		before, after alertrules.Rule
		res           EvalResult
	}{
		"nodata to keep_last":  {rule(noData(alertrules.NoDataNoData)), rule(noData(alertrules.NoDataKeepLast)), ok()},
		"alerting to nodata":   {rule(noData(alertrules.NoDataAlerting)), rule(noData(alertrules.NoDataNoData)), ok()},
		"error to keep_last":   {rule(), rule(errState(alertrules.ErrorKeepLast)), fail(FailureLimit)},
		"alerting error to ok": {rule(errState(alertrules.ErrorAlerting)), rule(errState(alertrules.ErrorOK)), fail(FailureLimit)},
		"error state alerting": {rule(), rule(errState(alertrules.ErrorAlerting)), fail(FailureQuery)},
	} {
		s, _ := Step(c.before, State{}, fail(FailureLimit), t0)
		if c.res.Failure == nil {
			s, _ = Step(c.before, State{}, c.res, t0)
		}
		old := s.Instances[0].Fingerprint
		s, _ = Step(c.after, s, c.res, at(time.Minute))
		for _, in := range s.Instances {
			if in.Fingerprint == old && in.Phase != PhaseNormal {
				t.Errorf("%s: still %s", name, in.Phase)
			}
		}
	}
}

func TestGroupByChangeDoesNotKeepBothGroupsFiring(t *testing.T) {
	event := func(r *alertrules.Rule) { r.Kind, r.GroupBy = alertrules.KindEvent, []string{"namespace", "reason"} }
	before := rule(keep(1800), event)
	after := before
	after.GroupBy = []string{"namespace"}
	group := func(r alertrules.Rule, l map[string]string) Series {
		return Series{Labels: BuildLabels(r, l, nil, "", "prod")}
	}
	s, _ := Step(before, State{}, ok(group(before, map[string]string{"namespace": "x", "reason": "BackOff"})), t0)
	s, _ = Reconfigure(before, after, s, at(30*time.Second))
	s, _ = Step(after, s, ok(group(after, map[string]string{"namespace": "x"})), at(time.Minute))
	if n := count(s.Instances, "HighCPU", PhaseFiring); n != 1 {
		t.Fatal(n, show(s.Instances))
	}
}

func TestLateEvaluationResolvesNothing(t *testing.T) {
	for _, st := range []alertrules.ErrorState{alertrules.ErrorOK, alertrules.ErrorError, alertrules.ErrorAlerting} {
		r := rule(errState(st))
		s, c := Step(r, state(inst(r, "a", PhaseFiring)), fail(FailureLate), at(5*time.Minute))
		if s.Health.Health != HealthError || find(t, s.Instances, "HighCPU", "a").Phase != PhaseFiring {
			t.Fatal(st, s.Health, show(s.Instances))
		}
		if added := len(c); added != map[alertrules.ErrorState]int{alertrules.ErrorOK: 0, alertrules.ErrorError: 1, alertrules.ErrorAlerting: 1}[st] {
			t.Fatal(st, notes(c))
		}
	}
}

func TestLateTurnsDoNotCountTowardThreeFailures(t *testing.T) {
	r := rule(errState(alertrules.ErrorOK))
	s := state(inst(r, "a", PhaseFiring))
	for i, c := range []FailureClass{FailureLate, FailureLate, FailureTimeout, FailureTimeout} {
		s, _ = Step(r, s, fail(c), at(time.Duration(i+1)*time.Minute))
	}
	if find(t, s.Instances, "HighCPU", "a").Phase != PhaseFiring || s.Health.ConsecutiveErrors != 2 {
		t.Fatal(s.Health, show(s.Instances))
	}
	s, _ = Step(r, s, fail(FailureTimeout), at(5*time.Minute))
	if find(t, s.Instances, "HighCPU", "a").Phase != PhaseNormal {
		t.Fatal(show(s.Instances))
	}
}

func TestFirstFailureLeavesUnknownHealth(t *testing.T) {
	s, _ := Step(rule(), State{}, fail(FailureQuery), t0)
	if s.Health.Health != HealthUnknown {
		t.Fatalf("%q", s.Health.Health)
	}
}

func TestSuspendHistorySaysWhy(t *testing.T) {
	_, c := Suspend(rule(), "prod", alertrules.DisabledOwnerGrant, []Instance{inst(rule(), "a", PhaseFiring)}, t0)
	if c[1].Reason != "owner_grant" || c[1].Instance.Annotations["kubeast_reason"] != SuspendedText {
		t.Fatalf("%+v", c[1])
	}
}

func TestErrorKeepsTheNoDataAlert(t *testing.T) {
	r := rule(noData(alertrules.NoDataNoData))
	s, _ := Step(r, State{}, ok(), t0)
	for i := 1; i <= 3; i++ {
		s, _ = Step(r, s, fail(FailureQuery), at(time.Duration(i)*time.Minute))
	}
	if count(s.Instances, "KubeastRuleNoData", PhaseFiring) != 1 || count(s.Instances, "KubeastRuleError", PhaseFiring) != 1 {
		t.Fatal(show(s.Instances))
	}
}

func TestEngineAlertsLeaveOutTemplatedLabels(t *testing.T) {
	r := rule(func(r *alertrules.Rule) { r.Labels = map[string]string{"team": "sre", "pod": "{{ $labels.pod }}"} })
	s, _ := Step(r, State{}, fail(FailureLimit), t0)
	if l := s.Instances[0].Labels; l["team"] != "sre" || l["pod"] != "" {
		t.Fatal(l)
	}
}

func TestStepLeavesItsInputsAndGivesTheSameAnswer(t *testing.T) {
	r := rule(keep(60))
	build := func() (State, EvalResult) {
		var in []Instance
		var res []Series
		for i := range 8 {
			p := strconv.Itoa(i)
			in = append(in, inst(r, p, PhaseFiring))
			if i%2 == 0 {
				res = append(res, series(r, p, 2))
			}
		}
		return state(in...), ok(res...)
	}
	prev, res := build()
	a, ca := Step(r, prev, res, at(time.Minute))
	b, cb := Step(r, prev, res, at(time.Minute))
	Stop(prev.Instances, ReasonDisabled, t0)
	if wantPrev, wantRes := build(); !reflect.DeepEqual(prev, wantPrev) || !reflect.DeepEqual(res, wantRes) {
		t.Fatal("input changed")
	}
	if !reflect.DeepEqual(a, b) || !reflect.DeepEqual(ca, cb) {
		t.Fatal("not the same answer")
	}
}
