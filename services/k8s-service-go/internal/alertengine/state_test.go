package alertengine

import (
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
)

var t0 = time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)

func at(d time.Duration) time.Time { return t0.Add(d) }

func rule(edit ...func(*alertrules.Rule)) alertrules.Rule {
	r := alertrules.Rule{ID: "r1", Name: "HighCPU", Expr: "up", Version: 1, Enabled: true}
	r.ApplyDefaults()
	for _, e := range edit {
		e(&r)
	}
	return r
}

func forS(s int) func(*alertrules.Rule) { return func(r *alertrules.Rule) { r.ForS = s } }
func keep(s int) func(*alertrules.Rule) { return func(r *alertrules.Rule) { r.KeepFiringForS = s } }
func noData(s alertrules.NoDataState) func(*alertrules.Rule) {
	return func(r *alertrules.Rule) { r.NoDataState = s }
}
func errState(s alertrules.ErrorState) func(*alertrules.Rule) {
	return func(r *alertrules.Rule) { r.ErrorState = s }
}

func series(r alertrules.Rule, pod string, v float64) Series {
	return Series{
		Labels:      BuildLabels(r, map[string]string{"pod": pod}, r.Labels, "", "prod"),
		Value:       v,
		Annotations: map[string]string{"summary": "v=" + strconv.FormatFloat(v, 'g', -1, 64)},
	}
}

func ok(s ...Series) EvalResult {
	return EvalResult{Series: s, ClusterName: "prod", StoreLabel: "vm:8428"}
}

func fail(c FailureClass) EvalResult {
	return EvalResult{Failure: &Failure{Class: c, Message: "boom"}, ClusterName: "prod", StoreLabel: "vm:8428"}
}

func inst(r alertrules.Rule, pod string, p Phase, edit ...func(*Instance)) Instance {
	s := series(r, pod, 1)
	in := Instance{Fingerprint: Fingerprint(r.ID, s.Labels), Labels: s.Labels, Annotations: s.Annotations, Phase: p, ActiveAt: t0, Value: 1}
	if p == PhaseFiring {
		in.FiredAt = t0
	}
	for _, e := range edit {
		e(&in)
	}
	return in
}

func resolvedAt(t time.Time, notified bool) func(*Instance) {
	return func(in *Instance) { in.Phase, in.ResolvedAt, in.ResolvedNotified = PhaseNormal, t, notified }
}

func state(in ...Instance) State { return State{Instances: in} }

func find(t *testing.T, in []Instance, alert, pod string) Instance {
	t.Helper()
	for _, i := range in {
		if i.Labels["alertname"] == alert && i.Labels["pod"] == pod {
			return i
		}
	}
	t.Fatalf("no instance %s/%s in %s", alert, pod, show(in))
	return Instance{}
}

// show is in name order; Step orders its instances by fingerprint.
func show(in []Instance) string {
	var out []string
	for _, i := range in {
		out = append(out, fmt.Sprintf("[%s %s %s]", i.Labels["alertname"], i.Labels["pod"], i.Phase))
	}
	slices.Sort(out)
	return strings.Join(out, "")
}

func want(t *testing.T, got []Instance, expect string) {
	t.Helper()
	if s := show(got); s != expect {
		t.Fatalf("instances = %q, want %q", s, expect)
	}
}

func notes(c []Change) string {
	var out []string
	for _, x := range c {
		out = append(out, fmt.Sprintf("%s:%s>%s:%s", x.Instance.Labels["alertname"], x.From, x.To, x.Notify))
	}
	return strings.Join(out, " ")
}

func wantNotes(t *testing.T, got []Change, expect string) {
	t.Helper()
	if s := notes(got); s != expect {
		t.Fatalf("changes = %q, want %q", s, expect)
	}
}

func TestStep_3_1_Instance(t *testing.T) {
	min := time.Minute
	t.Run("3-1.01 normal, present, for 0 -> firing", func(t *testing.T) {
		r := rule()
		s, c := Step(r, State{}, ok(series(r, "a", 1)), t0)
		in := find(t, s.Instances, "HighCPU", "a")
		if in.Phase != PhaseFiring || !in.ActiveAt.Equal(t0) || !in.FiredAt.Equal(t0) {
			t.Fatalf("%+v", in)
		}
		wantNotes(t, c, "HighCPU:normal>firing:firing")
	})
	t.Run("3-1.02 normal, present, for>0 -> pending", func(t *testing.T) {
		r := rule(forS(120))
		s, c := Step(r, State{}, ok(series(r, "a", 1)), t0)
		in := find(t, s.Instances, "HighCPU", "a")
		if in.Phase != PhasePending || !in.ActiveAt.Equal(t0) || !in.FiredAt.IsZero() {
			t.Fatalf("%+v", in)
		}
		wantNotes(t, c, "HighCPU:normal>pending:")
	})
	t.Run("3-1.03 pending, present, for not passed -> pending with new value and annotations", func(t *testing.T) {
		r := rule(forS(120))
		s, c := Step(r, state(inst(r, "a", PhasePending)), ok(series(r, "a", 7)), at(min))
		in := find(t, s.Instances, "HighCPU", "a")
		if in.Phase != PhasePending || in.Value != 7 || in.Annotations["summary"] != "v=7" || !in.ActiveAt.Equal(t0) {
			t.Fatalf("%+v", in)
		}
		wantNotes(t, c, "")
	})
	t.Run("3-1.04 pending, present, for passed -> firing", func(t *testing.T) {
		r := rule(forS(120))
		s, c := Step(r, state(inst(r, "a", PhasePending)), ok(series(r, "a", 1)), at(2*min))
		in := find(t, s.Instances, "HighCPU", "a")
		if in.Phase != PhaseFiring || !in.FiredAt.Equal(at(2*min)) || !in.ActiveAt.Equal(t0) {
			t.Fatalf("%+v", in)
		}
		wantNotes(t, c, "HighCPU:pending>firing:firing")
	})
	t.Run("3-1.05 pending, absent -> deleted, history, no notify", func(t *testing.T) {
		r := rule(forS(120), keep(600))
		s, c := Step(r, state(inst(r, "a", PhasePending)), ok(), at(min))
		want(t, s.Instances, "")
		wantNotes(t, c, "HighCPU:pending>normal:")
	})
	t.Run("3-1.06 firing, present -> firing, keep_since cleared", func(t *testing.T) {
		r := rule(keep(600))
		prev := inst(r, "a", PhaseFiring, func(i *Instance) { i.KeepSince = at(min) })
		s, c := Step(r, state(prev), ok(series(r, "a", 3)), at(2*min))
		in := find(t, s.Instances, "HighCPU", "a")
		if in.Phase != PhaseFiring || !in.KeepSince.IsZero() || in.Value != 3 || !in.FiredAt.Equal(t0) {
			t.Fatalf("%+v", in)
		}
		wantNotes(t, c, "")
	})
	t.Run("3-1.07 firing, absent, keep_firing_for running -> firing, value kept", func(t *testing.T) {
		r := rule(keep(600))
		s, c := Step(r, state(inst(r, "a", PhaseFiring)), ok(), at(min))
		in := find(t, s.Instances, "HighCPU", "a")
		if in.Phase != PhaseFiring || !in.KeepSince.Equal(at(min)) || in.Value != 1 || in.Annotations["summary"] != "v=1" {
			t.Fatalf("%+v", in)
		}
		wantNotes(t, c, "")
		s2, _ := Step(r, s, ok(), at(10*min))
		if in = find(t, s2.Instances, "HighCPU", "a"); !in.KeepSince.Equal(at(min)) || in.Phase != PhaseFiring {
			t.Fatalf("keep_since is set once: %+v", in)
		}
	})
	t.Run("3-1.08 firing, absent, keep_firing_for passed or 0 -> resolved", func(t *testing.T) {
		for name, c := range map[string]struct {
			r     alertrules.Rule
			since time.Time
		}{"passed": {rule(keep(600)), at(0)}, "zero": {rule(), time.Time{}}} {
			prev := inst(c.r, "a", PhaseFiring, func(i *Instance) { i.KeepSince = c.since })
			s, ch := Step(c.r, state(prev), ok(), at(10*min))
			in := find(t, s.Instances, "HighCPU", "a")
			if in.Phase != PhaseNormal || !in.ResolvedAt.Equal(at(10*min)) {
				t.Fatalf("%s: %+v", name, in)
			}
			wantNotes(t, ch, "HighCPU:firing>normal:resolved")
		}
	})
	t.Run("3-1.09 resolved not yet deleted, present -> new alert with new active_at", func(t *testing.T) {
		for _, c := range []struct {
			r     alertrules.Rule
			phase Phase
			notes string
		}{{rule(), PhaseFiring, "HighCPU:normal>firing:firing"}, {rule(forS(60)), PhasePending, "HighCPU:normal>pending:"}} {
			prev := inst(c.r, "a", PhaseFiring, resolvedAt(at(min), false))
			s, ch := Step(c.r, state(prev), ok(series(c.r, "a", 1)), at(2*min))
			in := find(t, s.Instances, "HighCPU", "a")
			if in.Phase != c.phase || !in.ActiveAt.Equal(at(2*min)) || (c.phase == PhaseFiring) != in.ResolvedAt.IsZero() {
				t.Fatalf("%+v", in)
			}
			wantNotes(t, ch, c.notes)
		}
	})
	t.Run("3-1.10 resolved, 15m and logged, or 24h -> deleted, also while evaluation fails", func(t *testing.T) {
		r := rule()
		for name, c := range map[string]struct {
			notified bool
			after    time.Duration
			gone     bool
		}{
			"logged before 15m":   {true, 15*min - time.Second, false},
			"logged at 15m":       {true, 15 * min, true},
			"not logged at 15m":   {false, 15 * min, false},
			"not logged near 24h": {false, 24*time.Hour - time.Second, false},
			"not logged at 24h":   {false, 24 * time.Hour, true},
		} {
			prev := state(inst(r, "a", PhaseFiring, resolvedAt(t0, c.notified)))
			for eval, res := range map[string]EvalResult{"success": ok(), "failure": fail(FailureQuery)} {
				s, ch := Step(r, prev, res, at(c.after))
				if gone := len(s.Instances) == 0; gone != c.gone {
					t.Errorf("%s, %s: gone = %v", name, eval, gone)
				}
				wantNotes(t, ch, "")
			}
		}
	})
	t.Run("3-1.11 firing and pending, evaluation fails -> unchanged", func(t *testing.T) {
		r := rule(forS(60))
		prev := state(inst(r, "a", PhaseFiring), inst(r, "b", PhasePending))
		s, c := Step(r, prev, fail(FailureQuery), at(5*min))
		want(t, s.Instances, show(prev.Instances))
		wantNotes(t, c, "")
		for _, in := range s.Instances {
			if !in.ActiveAt.Equal(t0) {
				t.Fatalf("%+v", in)
			}
		}
	})
}

func TestStep_3_2_Health(t *testing.T) {
	min := time.Minute
	// confirmed runs the failure until the rule's health is error.
	confirmed := func(r alertrules.Rule, prev State, c FailureClass) (State, []Change) {
		var ch []Change
		for i := range FailuresToError {
			var got []Change
			prev, got = Step(r, prev, fail(c), at(time.Duration(i+1)*min))
			ch = append(ch, got...)
		}
		return prev, ch
	}

	t.Run("3-2.01 no results, ok -> as absent, health nodata", func(t *testing.T) {
		r := rule()
		s, c := Step(r, state(inst(r, "a", PhaseFiring)), ok(), at(min))
		if s.Health.Health != HealthNoData {
			t.Fatal(s.Health)
		}
		wantNotes(t, c, "HighCPU:firing>normal:resolved")
		want(t, s.Instances, "[HighCPU a normal]")
	})
	t.Run("3-2.02 no results, nodata -> absent and KubeastRuleNoData with for", func(t *testing.T) {
		r := rule(noData(alertrules.NoDataNoData), forS(120))
		s, c := Step(r, state(inst(r, "a", PhaseFiring)), ok(), at(min))
		if s.Health.Health != HealthNoData {
			t.Fatal(s.Health)
		}
		if got := find(t, s.Instances, "KubeastRuleNoData", ""); got.Phase != PhasePending ||
			got.Labels["rulename"] != "HighCPU" || got.Labels["store"] != "vm:8428" || got.Labels["cluster"] != "prod" {
			t.Fatalf("%+v", got)
		}
		wantNotes(t, c, "HighCPU:firing>normal:resolved KubeastRuleNoData:normal>pending:")
		s, c = Step(r, s, ok(), at(3*min))
		wantNotes(t, c, "KubeastRuleNoData:pending>firing:firing")
		s, c = Step(r, s, ok(), at(4*min))
		wantNotes(t, c, "")
	})
	t.Run("3-2.03 no results, alerting -> absent and one firing instance with kubeast_state", func(t *testing.T) {
		r := rule(noData(alertrules.NoDataAlerting), forS(120))
		s, c := Step(r, state(inst(r, "a", PhaseFiring)), ok(), at(min))
		got := find(t, s.Instances, "HighCPU", "")
		if got.Phase != PhaseFiring || got.Labels["kubeast_state"] != "nodata" || s.Health.Health != HealthNoData {
			t.Fatalf("%+v %v", got, s.Health)
		}
		wantNotes(t, c, "HighCPU:firing>normal:resolved HighCPU:normal>firing:firing")
	})
	t.Run("3-2.04 no results, keep_last -> everything unchanged", func(t *testing.T) {
		r := rule(noData(alertrules.NoDataKeepLast), forS(60))
		prev := state(inst(r, "a", PhaseFiring), inst(r, "b", PhasePending))
		s, c := Step(r, prev, ok(), at(5*min))
		want(t, s.Instances, show(prev.Instances))
		wantNotes(t, c, "")
		if s.Health.Health != HealthNoData {
			t.Fatal(s.Health)
		}
	})
	t.Run("3-2.05 error confirmed, error -> instances kept and KubeastRuleError", func(t *testing.T) {
		r := rule(func(r *alertrules.Rule) { r.Severity, r.Labels = "critical", map[string]string{"team": "sre"} })
		s, c := confirmed(r, state(inst(r, "a", PhaseFiring)), FailureQuery)
		got := find(t, s.Instances, "KubeastRuleError", "")
		exp := map[string]string{"alertname": "KubeastRuleError", "rulename": "HighCPU", "store": "vm:8428", "cluster": "prod", "team": "sre", "severity": "critical"}
		if got.Phase != PhaseFiring || !maps.Equal(got.Labels, exp) || s.Health.Health != HealthError {
			t.Fatalf("%+v %v", got, s.Health)
		}
		if find(t, s.Instances, "HighCPU", "a").Phase != PhaseFiring {
			t.Fatal("existing alert changed")
		}
		wantNotes(t, c, "KubeastRuleError:normal>firing:firing")
	})
	t.Run("3-2.06 error confirmed, alerting -> instances kept and one firing instance of the rule", func(t *testing.T) {
		r := rule(errState(alertrules.ErrorAlerting))
		s, c := confirmed(r, state(inst(r, "a", PhaseFiring)), FailureQuery)
		got := find(t, s.Instances, "HighCPU", "")
		if got.Phase != PhaseFiring || got.Labels["kubeast_state"] != "error" || s.Health.Health != HealthError {
			t.Fatalf("%+v %v", got, s.Health)
		}
		wantNotes(t, c, "HighCPU:normal>firing:firing")
	})
	t.Run("3-2.07 error confirmed, keep_last -> unchanged, no notify", func(t *testing.T) {
		r := rule(errState(alertrules.ErrorKeepLast))
		prev := state(inst(r, "a", PhaseFiring), inst(r, "b", PhasePending))
		s, c := confirmed(r, prev, FailureQuery)
		want(t, s.Instances, show(prev.Instances))
		wantNotes(t, c, "")
		if s.Health.Health != HealthError {
			t.Fatal(s.Health)
		}
	})
	t.Run("3-2.08 error confirmed, ok -> all as absent", func(t *testing.T) {
		r := rule(errState(alertrules.ErrorOK), keep(600), forS(600))
		s, c := confirmed(r, state(inst(r, "a", PhaseFiring), inst(r, "b", PhasePending)), FailureQuery)
		want(t, s.Instances, "[HighCPU a normal]")
		if len(c) != 2 || s.Health.Health != HealthError {
			t.Fatal(notes(c), s.Health)
		}
	})
	t.Run("3-2.09a next success resolves the instances error added", func(t *testing.T) {
		for name, r := range map[string]alertrules.Rule{
			"error": rule(), "alerting": rule(errState(alertrules.ErrorAlerting)),
			"error, empty keep_last": rule(noData(alertrules.NoDataKeepLast)),
		} {
			s, _ := confirmed(r, State{}, FailureQuery)
			s, c := Step(r, s, ok(), at(10*min))
			if len(s.Instances) != 1 || s.Instances[0].Phase != PhaseNormal || len(c) != 1 || c[0].Notify != NotifyResolved {
				t.Fatalf("%s: %s %s", name, show(s.Instances), notes(c))
			}
			if s.Health.ConsecutiveErrors != 0 || s.Health.LastError != "" {
				t.Fatalf("%s: %+v", name, s.Health)
			}
		}
	})
	t.Run("3-2.09b the instances NoData added resolve only with a result", func(t *testing.T) {
		for _, st := range []alertrules.NoDataState{alertrules.NoDataNoData, alertrules.NoDataAlerting} {
			r := rule(noData(st), keep(600))
			s, _ := Step(r, State{}, ok(), t0)
			s, c := Step(r, s, ok(), at(min))
			if len(s.Instances) != 1 || s.Instances[0].Phase != PhaseFiring || len(c) != 0 {
				t.Fatalf("%s empty again: %s %s", st, show(s.Instances), notes(c))
			}
			s, c = Step(r, s, ok(series(r, "a", 1)), at(2*min))
			var resolved int
			for _, x := range c {
				if x.Notify == NotifyResolved {
					resolved++
				}
			}
			if resolved != 1 || s.Health.Health != HealthOK {
				t.Fatalf("%s with a result: %s %s", st, show(s.Instances), notes(c))
			}
		}
	})

	t.Run("3-2 three failures in a row confirm; before that only the count moves", func(t *testing.T) {
		for _, class := range []FailureClass{FailureQuery, FailureTimeout, FailurePartial, FailureBreaker, FailureStoreGone} {
			r := rule()
			s := State{Health: RuleHealth{Health: HealthOK}}
			for i := 1; i < FailuresToError; i++ {
				var c []Change
				s, c = Step(r, s, fail(class), at(time.Duration(i)*min))
				if s.Health.Health != HealthOK || s.Health.ConsecutiveErrors != i || len(c) != 0 || len(s.Instances) != 0 {
					t.Fatalf("%s #%d: %+v %s", class, i, s.Health, notes(c))
				}
			}
			s, _ = Step(r, s, fail(class), at(3*min))
			if s.Health.Health != HealthError || s.Health.LastError != "boom" || !s.Health.LastEvalAt.Equal(at(3*min)) {
				t.Fatalf("%s: %+v", class, s.Health)
			}
		}
	})
	t.Run("3-2 some failures are errors at once", func(t *testing.T) {
		for class, store := range map[FailureClass]string{
			FailureLimit: "vm:8428", FailureDuplicate: "vm:8428", FailureOtherCluster: "vm:8428",
			FailureProxyForbidden: "vm:8428", FailureOwnerCheck: "owner-check", FailureLate: "vm:8428",
		} {
			s, _ := Step(rule(), State{}, fail(class), t0)
			if s.Health.Health != HealthError || find(t, s.Instances, "KubeastRuleError", "").Labels["store"] != store {
				t.Fatalf("%s: %+v %s", class, s.Health, show(s.Instances))
			}
		}
	})
	t.Run("3-2 an event rule's error names kubernetes-events", func(t *testing.T) {
		r := rule(func(r *alertrules.Rule) { r.Kind = alertrules.KindEvent })
		s, _ := Step(r, State{}, fail(FailureLimit), t0)
		if got := find(t, s.Instances, "KubeastRuleError", "").Labels["store"]; got != "kubernetes-events" {
			t.Fatal(got)
		}
	})
	t.Run("3-2 a gone store leaves the instances whatever error_state says", func(t *testing.T) {
		for _, st := range []alertrules.ErrorState{alertrules.ErrorOK, alertrules.ErrorError, alertrules.ErrorAlerting, alertrules.ErrorKeepLast} {
			r := rule(errState(st), forS(600))
			s, _ := confirmed(r, state(inst(r, "a", PhaseFiring), inst(r, "b", PhasePending)), FailureStoreGone)
			if find(t, s.Instances, "HighCPU", "a").Phase != PhaseFiring || find(t, s.Instances, "HighCPU", "b").Phase != PhasePending {
				t.Fatalf("%s: %s", st, show(s.Instances))
			}
		}
	})
	t.Run("3-2 the time spent in error counts towards for", func(t *testing.T) {
		r := rule(forS(180), errState(alertrules.ErrorKeepLast))
		s, _ := confirmed(r, state(inst(r, "a", PhasePending)), FailureQuery)
		_, c := Step(r, s, ok(series(r, "a", 1)), at(4*min))
		wantNotes(t, c, "HighCPU:pending>firing:firing")
	})
	t.Run("3-2 two series with the same labels, or too many, are an error at once", func(t *testing.T) {
		r := rule()
		many := make([]Series, MaxSeriesPerRule+1)
		for i := range many {
			many[i] = series(r, strconv.Itoa(i), 1)
		}
		for name, res := range map[string]EvalResult{"duplicate": ok(series(r, "a", 1), series(r, "a", 2)), "limit": ok(many...)} {
			s, _ := Step(r, State{}, res, t0)
			if s.Health.Health != HealthError || len(s.Instances) != 1 {
				t.Fatalf("%s: %+v %d", name, s.Health, len(s.Instances))
			}
		}
		if s, _ := Step(r, State{}, ok(many[:MaxSeriesPerRule]...), t0); s.Health.Health != HealthOK {
			t.Fatal(s.Health)
		}
	})
	t.Run("3-2 a long error message is cut", func(t *testing.T) {
		res := fail(FailureQuery)
		res.Failure.Message = strings.Repeat("é", 900)
		s, _ := Step(rule(), State{}, res, t0)
		if n := len([]rune(s.Health.LastError)); n != 500 {
			t.Fatal(n)
		}
	})
}

func TestResume_3_3(t *testing.T) {
	r := rule(forS(3600))
	locked := at(2 * time.Hour)
	prev := func() []Instance { return []Instance{inst(r, "a", PhasePending), inst(r, "b", PhaseFiring)} }
	t.Run("3-3.1 no earlier pass -> unchanged", func(t *testing.T) {
		got, c := Resume(prev(), locked, time.Time{})
		want(t, got, show(prev()))
		wantNotes(t, c, "")
	})
	t.Run("3-3.2 pending, stopped up to 3m -> active_at kept", func(t *testing.T) {
		got, _ := Resume(prev(), locked, locked.Add(-3*time.Minute))
		if in := find(t, got, "HighCPU", "a"); !in.ActiveAt.Equal(t0) {
			t.Fatal(in.ActiveAt)
		}
	})
	t.Run("3-3.3 pending, stopped over 3m -> active_at moved by the gap", func(t *testing.T) {
		for _, gap := range []time.Duration{3*time.Minute + time.Second, time.Hour} {
			got, _ := Resume(prev(), locked, locked.Add(-gap))
			if in := find(t, got, "HighCPU", "a"); !in.ActiveAt.Equal(at(gap)) || in.Phase != PhasePending {
				t.Fatal(gap, in.ActiveAt)
			}
		}
	})
	t.Run("3-3.4 pending, stopped over 1h -> dropped", func(t *testing.T) {
		got, c := Resume(prev(), locked, locked.Add(-time.Hour-time.Second))
		want(t, got, "[HighCPU b firing]")
		wantNotes(t, c, "HighCPU:pending>normal:")
	})
	t.Run("3-3.5 firing stays; the first success without it resolves", func(t *testing.T) {
		got, _ := Resume(prev()[1:], locked, locked.Add(-3*time.Hour))
		want(t, got, "[HighCPU b firing]")
		_, c := Step(r, state(got...), ok(), locked)
		wantNotes(t, c, "HighCPU:firing>normal:resolved")
	})
	t.Run("3-3.6 an event rule's unknown stays", func(t *testing.T) {
		e := rule(func(r *alertrules.Rule) { r.Kind = alertrules.KindEvent }, forS(600))
		a, b := inst(e, "a", PhaseFiring), inst(e, "b", PhasePending)
		res := ok()
		res.Unknown = []map[string]string{a.Labels, b.Labels, series(e, "new", 1).Labels}
		s, c := Step(e, state(a, b), res, at(time.Minute))
		want(t, s.Instances, show([]Instance{a, b}))
		wantNotes(t, c, "")
	})
}

func TestReconfigure_3_4(t *testing.T) {
	min := time.Minute
	t.Run("3-4.1 expr, store, labels, for, event match, window, group_by -> pending recounts, firing stays", func(t *testing.T) {
		before := rule(forS(600))
		for name, edit := range map[string]func(*alertrules.Rule){
			"expr":      func(r *alertrules.Rule) { r.Expr = "up == 0" },
			"store":     func(r *alertrules.Rule) { r.StoreName = "other" },
			"labels":    func(r *alertrules.Rule) { r.Labels = map[string]string{"team": "a"} },
			"for":       forS(900),
			"match":     func(r *alertrules.Rule) { r.EventMatch.Reasons = []string{"BackOff"} },
			"window":    func(r *alertrules.Rule) { r.WindowS = 900 },
			"group_by":  func(r *alertrules.Rule) { r.GroupBy = []string{"name"} },
			"threshold": func(r *alertrules.Rule) { r.Threshold = 5 },
		} {
			after := before
			edit(&after)
			got, c := reconfigured(before, after, []Instance{inst(before, "a", PhasePending), inst(before, "b", PhaseFiring)}, at(5*min))
			if a := find(t, got, "HighCPU", "a"); !a.ActiveAt.Equal(at(5*min)) || a.Phase != PhasePending {
				t.Fatalf("%s: %+v", name, a)
			}
			if find(t, got, "HighCPU", "b").Phase != PhaseFiring {
				t.Fatalf("%s: firing changed", name)
			}
			wantNotes(t, c, "")
		}
	})
	t.Run("3-4.2 name, severity, labels -> the old alert resolves at the next evaluation", func(t *testing.T) {
		before := rule(keep(3600))
		for name, edit := range map[string]func(*alertrules.Rule){
			"name":     func(r *alertrules.Rule) { r.Name = "Other" },
			"severity": func(r *alertrules.Rule) { r.Severity = "critical" },
			"labels":   func(r *alertrules.Rule) { r.Labels = map[string]string{"team": "a"} },
		} {
			after := before
			edit(&after)
			got, _ := reconfigured(before, after, []Instance{inst(before, "a", PhaseFiring)}, at(min))
			s, c := Step(after, state(got...), ok(series(after, "a", 1)), at(min+time.Second))
			if len(s.Instances) != 2 || len(c) != 2 {
				t.Fatalf("%s: %s %s", name, show(s.Instances), notes(c))
			}
			var fired, resolved int
			for _, x := range c {
				switch x.Notify {
				case NotifyFiring:
					fired++
				case NotifyResolved:
					resolved++
				}
			}
			if fired != 1 || resolved != 1 {
				t.Fatalf("%s: %s", name, notes(c))
			}
		}
	})
	t.Run("3-4.3 no_data_state or error_state -> what the new setting does not make resolves", func(t *testing.T) {
		made := func(r alertrules.Rule, res EvalResult) []Instance {
			var s State
			for range FailuresToError {
				s, _ = Step(r, s, res, t0)
			}
			return s.Instances
		}
		for name, c := range map[string]struct {
			before, after alertrules.Rule
			res           EvalResult
		}{
			"nodata to ok":       {rule(noData(alertrules.NoDataNoData)), rule(), ok()},
			"nodata to alerting": {rule(noData(alertrules.NoDataNoData)), rule(noData(alertrules.NoDataAlerting)), ok()},
			"alerting to keep":   {rule(noData(alertrules.NoDataAlerting)), rule(noData(alertrules.NoDataKeepLast)), ok()},
			"error to ok":        {rule(), rule(errState(alertrules.ErrorOK)), fail(FailureQuery)},
			"error to alerting":  {rule(), rule(errState(alertrules.ErrorAlerting)), fail(FailureQuery)},
		} {
			in := append(made(c.before, c.res), inst(c.before, "a", PhaseFiring))
			got, ch := reconfigured(c.before, c.after, in, at(min))
			if len(ch) != 1 || ch[0].Notify != NotifyResolved || find(t, got, "HighCPU", "a").Phase != PhaseFiring {
				t.Fatalf("%s: %s %s", name, show(got), notes(ch))
			}
		}
	})
	t.Run("3-4.4 keep_firing_for, interval, annotations -> state kept", func(t *testing.T) {
		before := rule(forS(600))
		after := before
		after.KeepFiringForS, after.IntervalS, after.Annotations = 60, 120, map[string]string{"summary": "x"}
		in := []Instance{inst(before, "a", PhasePending), inst(before, "b", PhaseFiring)}
		got, c := reconfigured(before, after, in, at(min))
		wantNotes(t, c, "")
		for _, g := range got {
			if !g.ActiveAt.Equal(t0) || !g.KeepSince.IsZero() {
				t.Fatalf("%+v", g)
			}
		}
	})
	t.Run("3-4.5 disable, delete, cluster gone -> firing resolves with kubeast_reason", func(t *testing.T) {
		r := rule(keep(600))
		for _, reason := range []string{ReasonDisabled, ReasonDeleted, ReasonClusterGone} {
			orig := inst(r, "a", PhaseFiring)
			got, c := Stop([]Instance{orig, inst(r, "b", PhasePending)}, reason, at(min))
			want(t, got, "[HighCPU a normal]")
			if find(t, got, "HighCPU", "a").Annotations["kubeast_reason"] != reason || orig.Annotations["kubeast_reason"] != "" {
				t.Fatal(reason, got)
			}
			var resolved int
			for _, x := range c {
				if x.Notify == NotifyResolved && x.Instance.Annotations["kubeast_reason"] == reason && x.Reason == reason {
					resolved++
				}
			}
			if resolved != 1 || len(c) != 2 {
				t.Fatal(reason, notes(c))
			}
		}
	})
	t.Run("3-4.6 suspend -> KubeastRuleSuspended first, then resolved; also when nothing fired", func(t *testing.T) {
		r := rule(func(r *alertrules.Rule) { r.Severity = "critical" })
		got, c := Suspend(r, "prod", alertrules.DisabledOwnerGone, []Instance{inst(r, "a", PhaseFiring)}, at(min))
		wantNotes(t, c, "KubeastRuleSuspended:>:firing HighCPU:firing>normal:resolved")
		exp := map[string]string{"alertname": "KubeastRuleSuspended", "rulename": "HighCPU", "cluster": "prod", "severity": "critical", "reason": "owner_gone"}
		if !maps.Equal(c[0].Instance.Labels, exp) || c[1].Instance.Annotations["kubeast_reason"] != "no longer evaluated, not recovered" {
			t.Fatalf("%+v", c)
		}
		want(t, got, "[HighCPU a normal]")
		_, c = Suspend(r, "prod", alertrules.DisabledOwnerGrant, nil, at(min))
		wantNotes(t, c, "KubeastRuleSuspended:>:firing")
	})
	t.Run("3-4.7 delete -> the resolved row stays until it was sent", func(t *testing.T) {
		got, _ := Stop([]Instance{inst(rule(), "a", PhaseFiring)}, ReasonDeleted, at(min))
		if len(got) != 1 || got[0].ResolvedNotified || !got[0].ResolvedAt.Equal(at(min)) {
			t.Fatalf("%+v", got)
		}
	})
	t.Run("3-4.8 changed or disabled during the evaluation -> result discarded", func(t *testing.T) {
		r := rule()
		newer, off, gone := r, r, r
		newer.Version, off.Enabled, gone.DeletedAt = 2, false, &t0
		if Discard(r, r) || !Discard(r, newer) || !Discard(r, off) || !Discard(r, gone) {
			t.Fatal("discard")
		}
	})
	t.Run("3-4.9 mode c to b and back -> the kept state resumes", func(t *testing.T) {
		r := rule(forS(60))
		got, c := Resume([]Instance{inst(r, "a", PhaseFiring)}, at(48*time.Hour), t0)
		want(t, got, "[HighCPU a firing]")
		wantNotes(t, c, "")
	})
}

func TestBuildLabels(t *testing.T) {
	r := rule(func(r *alertrules.Rule) { r.Severity = "warning" })
	got := BuildLabels(r, map[string]string{"__name__": "up", "cluster": "other", "kubeast_state": "error", "alertname": "x", "team": "s", "severity": "s"},
		map[string]string{"team": "rule"}, "mine", "prod")
	exp := map[string]string{"exported_cluster": "other", "exported_kubeast_state": "error", "alertname": "HighCPU", "team": "rule", "severity": "warning", "cluster": "prod"}
	if !maps.Equal(got, exp) {
		t.Fatal(got)
	}
	if got := BuildLabels(r, map[string]string{"cluster": "mine"}, nil, "mine", "prod"); got["exported_cluster"] != "" || got["cluster"] != "prod" {
		t.Fatal(got)
	}
}

func TestFingerprint(t *testing.T) {
	a := map[string]string{"pod": "a", "cluster": "prod"}
	b := map[string]string{"pod": "a", "cluster": "renamed"}
	if Fingerprint("r1", a) != Fingerprint("r1", b) || Fingerprint("r1", a) == Fingerprint("r2", a) || len(Fingerprint("r1", a)) != 32 {
		t.Fatal("fingerprint")
	}
	if Fingerprint("r", map[string]string{"a": "bc"}) == Fingerprint("r", map[string]string{"ab": "c"}) {
		t.Fatal("separator")
	}
}

// A rule that reads nothing says so, whatever it does about it: a wrong metric name must not read as a healthy rule.
func TestAMetricRuleWithNoSeriesIsNotSaidToBeOK(t *testing.T) {
	s, c := Step(rule(), State{}, ok(), t0)
	if s.Health.Health != HealthNoData || len(s.Instances) != 0 || len(c) != 0 {
		t.Fatalf("no series: %+v %s %s", s.Health, show(s.Instances), notes(c))
	}
	events := rule(func(r *alertrules.Rule) { r.Kind = alertrules.KindEvent })
	// counting no events is the answer of an event rule
	if s, _ := Step(events, State{}, ok(), t0); s.Health.Health != HealthOK {
		t.Fatalf("an event rule with no events: %+v", s.Health)
	}
}
