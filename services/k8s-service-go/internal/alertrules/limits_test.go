package alertrules

import (
	"strconv"
	"strings"
	"testing"
)

func TestPrintfCannotGrowATemplate(t *testing.T) {
	chain := func(format string) string {
		return `{{ "AAAAAAAAAA"` + strings.Repeat(`|printf "`+format+`"`, 30) + ` }}`
	}
	for _, bad := range []string{
		chain("%[1]s%[1]s"), chain("%x"), chain("%q"), `{{ printf "%5[1]s" "a" }}`, `{{ printf "%.2[1]f" $value }}`, `{{ printf "%-[1]s" "a" }}`,
		`{{ printf "%[1]s" "a" }}`, `{{ printf "%x" (printf "%x" "a") }}`,
	} {
		if CheckAnnotation(bad) == nil {
			t.Errorf("%.60q passed", bad)
		}
	}
	for _, ok := range []string{`{{ printf "%.2f" $value }} {{ printf "%s" $labels.pod }}`, `{{ printf "[%s] 100%%" $labels.pod }}`} {
		if err := CheckAnnotation(ok); err != nil {
			t.Errorf("%q: %v", ok, err)
		}
	}
}

func TestEmptyDefineIsRefused(t *testing.T) {
	for _, bad := range []string{`{{ define "t" }}{{ end }}`, `{{ define "u" }}{{ end }}`, `{{ define "t" }}{{ end }}{{ define "u" }}{{ end }}`} {
		if CheckAnnotation(bad) == nil {
			t.Errorf("%q passed", bad)
		}
	}
}

func TestMessageRegexCost(t *testing.T) {
	for _, ok := range []string{
		`^(FailedScheduling|BackOff|Unhealthy|FailedMount|FailedAttachVolume|FailedCreatePodSandBox|FailedKillPod|NodeNotReady|Evicted|OOMKilling)$`,
		`(?i)(back-off restarting failed container|failed to pull image|readiness probe failed|liveness probe failed|insufficient (cpu|memory))`,
		`(?i)node\(s\) (had untolerated taint|didn't match Pod's node affinity/selector)|preemption is not helpful`,
		`Readiness probe failed: .*(connection refused|context deadline exceeded)`, strings.Repeat("a", 200),
	} {
		if err := Validate(event(func(r *Rule) { r.EventMatch.MessageRegex = ok }), ClusterScope{}); err != nil {
			t.Errorf("%s: %v", ok, err)
		}
	}
	for _, bad := range []string{strings.Repeat(".{0,1000}", 22) + "~", strings.Repeat(".{1000}", 28), `(a{100}){3}`} {
		refused(t, event(func(r *Rule) { r.EventMatch.MessageRegex = bad }), ClusterScope{}, "event_match.message_regex")
	}
}

func TestSizeLimits(t *testing.T) {
	pairs := func(n, size int) map[string]string {
		out := map[string]string{}
		for i := range n {
			out["a"+strconv.Itoa(i)] = strings.Repeat("x", size)
		}
		return out
	}
	day := 24 * 3600
	for name, r := range map[string]Rule{
		"annotations near 8 KiB": metric(func(r *Rule) { r.Annotations = pairs(4, 2000) }),
		"labels near 2 KiB":      metric(func(r *Rule) { r.Labels = pairs(2, 1000) }),
		"a day":                  metric(func(r *Rule) { r.ForS, r.KeepFiringForS, r.Severity = day, day, strings.Repeat("s", 64) }),
		"threshold":              event(func(r *Rule) { r.Threshold = 1_000_000 }),
	} {
		if err := Validate(r, ClusterScope{}); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	refused(t, metric(func(r *Rule) { r.Expr = strings.Repeat("-", 4000) + "up" }), ClusterScope{}, "expr")
	refused(t, metric(func(r *Rule) { r.Annotations = pairs(5, 2000) }), ClusterScope{}, "annotations")
	refused(t, metric(func(r *Rule) { r.Labels = pairs(3, 1000) }), ClusterScope{}, "labels")
	refused(t, metric(func(r *Rule) { r.ForS = day + 1 }), ClusterScope{}, "for_s")
	refused(t, metric(func(r *Rule) { r.KeepFiringForS = day + 1 }), ClusterScope{}, "keep_firing_for_s")
	for _, s := range []string{strings.Repeat("s", 65), "a\nb", "{{ $value }}"} {
		refused(t, metric(func(r *Rule) { r.Severity = s }), ClusterScope{}, "severity")
	}
	refused(t, event(func(r *Rule) { r.Threshold = 1_000_001 }), ClusterScope{}, "threshold")
}

func TestDefaultWindowHoldsTwoIntervals(t *testing.T) {
	r := Rule{Name: "x", Kind: KindEvent, IntervalS: 600}
	r.ApplyDefaults()
	if err := Validate(r, ClusterScope{}); err != nil || r.WindowS != 1200 {
		t.Fatal(r.WindowS, err)
	}
}
