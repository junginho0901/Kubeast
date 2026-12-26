package alertrules

import (
	"errors"
	"strconv"
	"strings"
	"testing"
)

func metric(edit func(*Rule)) Rule {
	r := Rule{Name: "HighCPU", Expr: `up{job="a"} == 0`}
	r.ApplyDefaults()
	if edit != nil {
		edit(&r)
	}
	return r
}

func event(edit func(*Rule)) Rule {
	r := Rule{Name: "BackOff", Kind: KindEvent}
	r.ApplyDefaults()
	if edit != nil {
		edit(&r)
	}
	return r
}

func refused(t *testing.T, r Rule, scope ClusterScope, field string) {
	t.Helper()
	var v *ValidationError
	if err := Validate(r, scope); !errors.As(err, &v) || v.Field != field {
		t.Errorf("want %s refused, got %v (%+v)", field, err, r)
	}
}

func TestTextTheDatabaseCannotHold(t *testing.T) {
	for _, bad := range []string{"a\x00b", "a\xffb"} {
		for field, r := range map[string]Rule{
			"name":        metric(func(r *Rule) { r.Name = bad }),
			"store_name":  metric(func(r *Rule) { r.StoreName = bad }),
			"expr":        metric(func(r *Rule) { r.Expr = `up{a="` + bad + `"}` }),
			"severity":    metric(func(r *Rule) { r.Severity = bad }),
			"labels":      metric(func(r *Rule) { r.Labels = map[string]string{"team": bad} }),
			"annotations": metric(func(r *Rule) { r.Annotations = map[string]string{"summary": bad} }),
			"group_by":    event(func(r *Rule) { r.GroupBy = []string{bad} }),
			"event_match": event(func(r *Rule) { r.EventMatch.MessageRegex = bad }),
		} {
			refused(t, r, ClusterScope{}, field)
		}
	}
}

func TestDefaults(t *testing.T) {
	m := metric(nil)
	if m.Kind != KindMetric || m.IntervalS != 60 || m.NoDataState != NoDataOK || m.ErrorState != ErrorError || m.WindowS != 0 {
		t.Fatalf("%+v", m)
	}
	e := event(nil)
	if e.WindowS != 600 || e.Threshold != 1 || strings.Join(e.GroupBy, ",") != "namespace,reason" {
		t.Fatalf("%+v", e)
	}
}

func TestValidate(t *testing.T) {
	for name, r := range map[string]Rule{
		"metric":      metric(nil),
		"scalar":      metric(func(r *Rule) { r.Expr = "1" }),
		"event":       event(func(r *Rule) { r.EventMatch.MessageRegex = "^Back-off.*" }),
		"limits":      metric(func(r *Rule) { r.IntervalS, r.Name = 3600, strings.Repeat("é", 200) }),
		"window edge": event(func(r *Rule) { r.WindowS, r.IntervalS = 120, 60 }),
		"templates": metric(func(r *Rule) {
			r.Labels, r.Annotations = map[string]string{"severity": "{{ $labels.x }}"}, map[string]string{"summary": "{{ $value }}"}
		}),
	} {
		if err := Validate(r, ClusterScope{}); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	long := map[string]string{}
	for i := range MaxPairs + 1 {
		long["a"+strconv.Itoa(i)] = "x"
	}
	for field, edits := range map[string][]func(*Rule){
		"name": {
			func(r *Rule) { r.Name = " " }, func(r *Rule) { r.Name = "a\nb" }, func(r *Rule) { r.Name = strings.Repeat("a", 201) },
			func(r *Rule) { r.Name = "KubeastRuleError" },
		},
		"for_s":             {func(r *Rule) { r.ForS = -1 }},
		"keep_firing_for_s": {func(r *Rule) { r.KeepFiringForS = -1 }},
		"interval_s":        {func(r *Rule) { r.IntervalS = 59 }, func(r *Rule) { r.IntervalS = 3601 }},
		"no_data_state":     {func(r *Rule) { r.NoDataState = "error" }},
		"error_state":       {func(r *Rule) { r.ErrorState = "nodata" }},
		"kind":              {func(r *Rule) { r.Kind = "log" }},
		"expr": {
			func(r *Rule) { r.Expr = "" }, func(r *Rule) { r.Expr = "up{" }, func(r *Rule) { r.Expr = "up[5m]" }, func(r *Rule) { r.Expr = `"a"` },
			func(r *Rule) { r.Expr = "info(up)" }, func(r *Rule) { r.Expr = strings.Repeat(" ", MaxExprBytes) + "up" },
		},
		"labels": {
			func(r *Rule) { r.Labels = map[string]string{"cluster": "x"} }, func(r *Rule) { r.Labels = map[string]string{"alertname": "x"} },
			func(r *Rule) { r.Labels = map[string]string{"kubeast_state": "error"} }, func(r *Rule) { r.Labels = map[string]string{"a-b": "x"} },
			func(r *Rule) { r.Labels = map[string]string{"__name__": "x"} }, func(r *Rule) { r.Labels = long },
		},
		"labels.team":         {func(r *Rule) { r.Labels = map[string]string{"team": "{{ $value }}"} }},
		"annotations":         {func(r *Rule) { r.Annotations = map[string]string{"kubeast_reason": "x"} }},
		"annotations.summary": {func(r *Rule) { r.Annotations = map[string]string{"summary": `{{ with query "up" }}{{ end }}`} }},
		"event_match.types":   {func(r *Rule) { *r = event(nil); r.EventMatch.Types = []string{"Warning", "Normal"} }},
	} {
		for _, edit := range edits {
			refused(t, metric(edit), ClusterScope{}, field)
		}
	}
	for field, edits := range map[string][]func(*Rule){
		"expr":          {func(r *Rule) { r.Expr = "up" }, func(r *Rule) { r.StoreName = "s" }},
		"window_s":      {func(r *Rule) { r.WindowS = 119 }, func(r *Rule) { r.WindowS = 3601 }, func(r *Rule) { r.WindowS, r.IntervalS = 600, 301 }},
		"no_data_state": {func(r *Rule) { r.NoDataState = NoDataNoData }},
		"threshold":     {func(r *Rule) { r.Threshold = -1 }},
		"group_by":      {func(r *Rule) { r.GroupBy = []string{"namespace", "kind", "name", "reason", "reason"} }, func(r *Rule) { r.GroupBy = []string{"message"} }},
		"event_match.message_regex": {
			func(r *Rule) { r.EventMatch.MessageRegex = strings.Repeat("a", 201) }, func(r *Rule) { r.EventMatch.MessageRegex = ".*x" },
			func(r *Rule) { r.EventMatch.MessageRegex = "^.*x" }, func(r *Rule) { r.EventMatch.MessageRegex = "(" },
		},
	} {
		for _, edit := range edits {
			refused(t, event(edit), ClusterScope{}, field)
		}
	}
}

func TestOtherCluster(t *testing.T) {
	scope := ClusterScope{Label: "cluster", Value: "a"}
	for _, expr := range []string{`up`, `up{cluster="a"}`, `sum(up{cluster="a"}) / sum(up)`, `up{k8s="b"}`, `label_replace(up, "cluster", "b", "", "")`} {
		if err := Validate(metric(func(r *Rule) { r.Expr = expr }), scope); err != nil {
			t.Errorf("%s: %v", expr, err)
		}
	}
	for _, expr := range []string{
		`up{cluster="b"}`, `up{cluster=~"a"}`, `up{cluster!="b"}`, `up{cluster!~"b"}`, `up{cluster=""}`,
		`up{cluster="a"} or up{cluster="b"}`, `rate(x{cluster="b"}[5m])`, `max_over_time(rate(x{cluster="b"}[5m])[1h:1m])`,
	} {
		refused(t, metric(func(r *Rule) { r.Expr = expr }), scope, "expr")
		if err := Validate(metric(func(r *Rule) { r.Expr = expr }), ClusterScope{Label: "cluster"}); err != nil {
			t.Errorf("store without a value, %s: %v", expr, err)
		}
	}
	refused(t, metric(func(r *Rule) { r.Expr = `up{k8s="b"}` }), ClusterScope{Label: "k8s", Value: "a"}, "expr")
	refused(t, metric(func(r *Rule) { r.Expr = `up{cluster="b"}` }), ClusterScope{Value: "a"}, "expr")
}
