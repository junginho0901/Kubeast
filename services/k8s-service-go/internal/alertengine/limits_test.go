package alertengine

import (
	"maps"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// batch is n series whose pods start with prefix.
func batch(r alertrules.Rule, prefix string, n int) []Series {
	out := make([]Series, n)
	for i := range out {
		out[i] = series(r, prefix+strconv.Itoa(i), 1)
	}
	return out
}

// named is how many instances of a phase have a pod that starts with prefix.
func named(in []Instance, prefix string, phase Phase) (n int) {
	for _, i := range in {
		if i.Phase == phase && len(i.Labels["pod"]) > len(prefix) && i.Labels["pod"][:len(prefix)] == prefix {
			n++
		}
	}
	return n
}

// The annotations of an alert share its room: short texts stay whole, long ones end with an ellipsis, none is emptied.
func TestAnnotationsShareTheRoom(t *testing.T) {
	data := alertrules.ExpandData{Labels: map[string]string{"long": strings.Repeat("é", 900)}}
	templates := map[string]string{"a_long": "{{ $labels.long }}", "b_long": "{{ $labels.long }}", "summary": "down"}
	out, shortened := expandAnnotations(templates, data, 1024)
	total := 0
	for name, v := range out {
		total += len(v)
		if !utf8.ValidString(v) || v == "" {
			t.Fatalf("%s: %q", name, v)
		}
	}
	if !shortened || total > 1024 || total < 1000 || out["summary"] != "down" || !strings.HasSuffix(out["a_long"], ellipsis) || !strings.HasSuffix(out["b_long"], ellipsis) {
		t.Fatalf("%v, %d bytes: %v", shortened, total, out)
	}
	if out, shortened := expandAnnotations(templates, data, 8<<10); shortened || len(out["a_long"]) != 1800 {
		t.Fatalf("with room: %v, %d", shortened, len(out["a_long"]))
	}
	for _, n := range []int{1, 128, 129, 256, 257, 512, 513, MaxSeriesPerRule} {
		if most := n * annotationRoom(n); most > 1<<20 {
			t.Errorf("%d series take %d bytes", n, most)
		}
	}
}

// A limit of Kubeast's own resolves nothing, whatever error_state says.
func TestLimitResolvesNothing(t *testing.T) {
	for _, err := range []error{k8s.ErrEngineTooLarge, k8s.ErrTooManySamples} {
		if got := failureOf(err).Class; got != FailureLimit {
			t.Errorf("%v is %s", err, got)
		}
	}
	for _, st := range []alertrules.ErrorState{alertrules.ErrorOK, alertrules.ErrorError, alertrules.ErrorAlerting, alertrules.ErrorKeepLast} {
		r := rule(errState(st))
		s, c := Step(r, state(inst(r, "a", PhaseFiring)), fail(FailureLimit), at(time.Minute))
		if s.Health.Health != HealthError || find(t, s.Instances, "HighCPU", "a").Phase != PhaseFiring {
			t.Fatal(st, s.Health, show(s.Instances))
		}
		for _, x := range c {
			if x.Notify == NotifyResolved {
				t.Fatal(st, notes(c))
			}
		}
	}
	// more series than a rule may hold is such a limit
	r := rule(errState(alertrules.ErrorOK))
	s, _ := Step(r, state(inst(r, "a", PhaseFiring)), ok(batch(r, "b", MaxSeriesPerRule+1)...), at(time.Minute))
	if find(t, s.Instances, "HighCPU", "a").Phase != PhaseFiring {
		t.Fatal(show(s.Instances))
	}
}

// Large labels end the kept rows by their bytes, those a message named going last.
func TestResolvedRowsAreBoundedInBytes(t *testing.T) {
	big := strings.Repeat("x", 100_000)
	var prev []Instance
	for i := range 40 {
		in := inst(rule(), "p"+strconv.Itoa(i), PhaseNormal, resolvedAt(at(time.Duration(i)*time.Millisecond), false))
		in.Labels["pad"] = big
		// the oldest one was sent
		in.Sent = i == 0
		prev = append(prev, in)
	}
	s, _ := Step(rule(), state(prev...), ok(), at(time.Minute))
	size := 0
	for _, in := range s.Instances {
		size += textBytes(in.Labels)
	}
	kept := func(pod string) bool {
		return slices.ContainsFunc(s.Instances, func(in Instance) bool { return in.Labels["pod"] == pod })
	}
	if size > ResolvedBytesMax || len(s.Instances) != 20 || !kept("p0") || !kept("p39") || kept("p1") {
		t.Fatalf("%d rows of %d bytes", len(s.Instances), size)
	}
}

// A history row holds 2 KiB of labels and says what it cut.
func TestHistoryLabelsAreCut(t *testing.T) {
	short := map[string]string{"pod": "a"}
	if got := historyLabels(short); !maps.Equal(got, short) {
		t.Fatal(got)
	}
	long := map[string]string{"alertname": "HighCPU", "pod": "a", "url": strings.Repeat("é", 3000), "sql": strings.Repeat("s", 3000)}
	got := historyLabels(long)
	if textBytes(got) > maxHistoryLabelBytes || got["alertname"] != "HighCPU" || got["pod"] != "a" || !strings.HasSuffix(got["url"], ellipsis) ||
		!strings.HasSuffix(got["sql"], ellipsis) || !utf8.ValidString(got["url"]) || len(long["url"]) != 6000 {
		t.Fatalf("%d bytes: %v", textBytes(got), got)
	}
	many := map[string]string{}
	for i := range 500 {
		many["label_"+strconv.Itoa(i)] = "value"
	}
	if got := historyLabels(many); textBytes(got) > maxHistoryLabelBytes || got[ellipsis] != ellipsis {
		t.Fatalf("%d bytes, %d labels", textBytes(got), len(got))
	}
	// long names are left out before the short ones
	kube := map[string]string{"namespace": "payments", "node": "n1", "pod": "api-0", "severity": "critical"}
	for i := range 60 {
		kube["label_app_kubernetes_io_part_of_the_thing_"+strconv.Itoa(100+i)] = "value"
	}
	got = historyLabels(kube)
	for _, name := range []string{"namespace", "node", "pod", "severity"} {
		if got[name] == "" {
			t.Errorf("%s was left out of %d labels", name, len(got))
		}
	}
	if textBytes(got) > maxHistoryLabelBytes || got[ellipsis] != ellipsis {
		t.Fatalf("%d bytes: %v", textBytes(got), got)
	}
}

// What a message named is owed its resolved one: past the cap the resolved rows nothing named go first.
func TestResolvedRowsKeepWhatWasSent(t *testing.T) {
	r := rule()
	s, _ := Step(r, State{}, ok(batch(r, "a", ResolvedRowsMax)...), t0)
	for i := range s.Instances {
		s.Instances[i].Sent = true
	}
	s, _ = Step(r, s, ok(batch(r, "b", ResolvedRowsMax)...), at(time.Minute))
	s, changes := Step(r, s, ok(batch(r, "c", ResolvedRowsMax)...), at(2*time.Minute))
	if len(s.Instances) != 2*ResolvedRowsMax || named(s.Instances, "a", PhaseNormal) != ResolvedRowsMax || named(s.Instances, "c", PhaseFiring) != ResolvedRowsMax {
		t.Fatalf("%d rows: %d of a, %d of b, %d of c", len(s.Instances), named(s.Instances, "a", PhaseNormal), named(s.Instances, "b", PhaseNormal), named(s.Instances, "c", PhaseFiring))
	}
	// the history has every change, whatever is kept
	if len(changes) != 2*ResolvedRowsMax {
		t.Fatalf("%d changes", len(changes))
	}
}

func TestResolvedRowsGoOldestFirst(t *testing.T) {
	r := rule()
	var prev []Instance
	for i := range ResolvedRowsMax + 2 {
		// 0 and 1 are the oldest
		prev = append(prev, inst(r, "p"+strconv.Itoa(i), PhaseNormal, resolvedAt(at(time.Duration(i)*time.Millisecond), false)))
	}
	s, _ := Step(r, state(prev...), ok(), at(time.Minute))
	if len(s.Instances) != ResolvedRowsMax {
		t.Fatalf("%d rows", len(s.Instances))
	}
	for _, in := range s.Instances {
		if p := in.Labels["pod"]; p == "p0" || p == "p1" {
			t.Fatalf("%s was kept", p)
		}
	}
	// stopping a rule ends here too
	out, _ := Stop(append(prev, inst(r, "live", PhaseFiring)), ReasonDisabled, at(time.Minute))
	if len(out) != ResolvedRowsMax || named(out, "liv", PhaseNormal) != 1 {
		t.Fatalf("%d rows, the one just resolved %d", len(out), named(out, "liv", PhaseNormal))
	}
}
