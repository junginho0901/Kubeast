package alerting

import (
	"bytes"
	"os"
	"strings"
	"testing"
)

func sample() Input {
	return Input{Namespace: "monitoring", Name: "kubeast-alert-pod-restarts", Labels: map[string]string{"release": "kube-prometheus-stack"},
		Rules: []Rule{{Alert: "KubeastPodRestarts", Expr: "sum(rate(x[5m])) > 3   \r\n  or up == 0 ", For: "600s", Severity: "warning",
			Summary: "{{ $labels.pod }} restarts", Runbook: "https://runbooks.example/pods"}},
		Source: "template:pods@2", RuleKeys: []string{"restarts", "BAD KEY"}}
}

// UPDATE_GOLDEN=1 writes the file again; a change of it opens one needless pull request per rule.
func TestRenderGivesTheGoldenBytes(t *testing.T) {
	in, problems := Normalize(sample(), "")
	if len(problems) != 0 {
		t.Fatalf("problems: %+v", problems)
	}
	got, err := Render(in, "c1")
	if err != nil {
		t.Fatal(err)
	}
	if os.Getenv("UPDATE_GOLDEN") == "1" {
		if err := os.WriteFile("testdata/rule.yaml", got, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile("testdata/rule.yaml")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Errorf("got:\n%s\nwant:\n%s", got, want)
	}
	for i := 0; i < 100; i++ {
		again, err := Render(in, "c1")
		if err != nil || !bytes.Equal(again, got) {
			t.Fatalf("run %d gave other bytes (%v)", i, err)
		}
	}
}

func TestNormalizeRefuses(t *testing.T) {
	for name, change := range map[string]func(*Input){
		"namespace":       func(in *Input) { in.Namespace = "../x" },
		"object name":     func(in *Input) { in.Name = "A" },
		"a second object": func(in *Input) { in.Name = "a\n---\nkind: Pod" },
		"alert name":      func(in *Input) { in.Rules[0].Alert = "1x" },
		"syntax":          func(in *Input) { in.Rules[0].Expr = "sum(" },
		"range vector":    func(in *Input) { in.Rules[0].Expr = "up[5m]" },
		"variable":        func(in *Input) { in.Rules[0].Expr = `up{ns="$namespace"}` },
		"control":         func(in *Input) { in.Rules[0].Expr = "up\x00" },
		"long":            func(in *Input) { in.Rules[0].Expr = `up{a="` + strings.Repeat("a", MaxExpr) + `"}` },
		"for":             func(in *Input) { in.Rules[0].For = "25h" },
		"severity":        func(in *Input) { in.Rules[0].Severity = "page" },
		"query":           func(in *Input) { in.Rules[0].Summary = `{{ query "up" }}` },
		"with query":      func(in *Input) { in.Rules[0].Summary = `{{ with query "up" }}x{{ end }}` },
		"trimmed query":   func(in *Input) { in.Rules[0].Summary = `{{- query "up" }}` },
		"piped query":     func(in *Input) { in.Rules[0].Summary = `{{ "up" | query }}` },
		"range query":     func(in *Input) { in.Rules[0].Summary = `{{ range query "up" }}x{{ end }}` },
		"define":          func(in *Input) { in.Rules[0].Description = `{{ define "x" }}y{{ end }}` },
		"runbook":         func(in *Input) { in.Rules[0].Runbook = "javascript:alert(1)" },
		"reserved label":  func(in *Input) { in.Labels = map[string]string{ManagedByLabel: "Helm"} },
		"argo label":      func(in *Input) { in.Labels = map[string]string{"argocd.argoproj.io/instance": "a"} },
		"tracking label":  func(in *Input) { in.Labels = map[string]string{"my-instance": "a"} },
		"no rules":        func(in *Input) { in.Rules = nil },
		"too many rules":  func(in *Input) { in.Rules = make([]Rule, MaxRules+1) },
	} {
		in := sample()
		change(&in)
		if _, problems := Normalize(in, "my-instance"); len(problems) == 0 {
			t.Errorf("%s passed", name)
		}
	}
	in := sample()
	in.Rules[0].Description = `{{ $value | humanize }} on {{ $labels.pod }}`
	in.Source = "screen\nx"
	out, problems := Normalize(in, "")
	if len(problems) != 0 || out.Source != "unknown" || out.Rules[0].For != "10m" || len(out.RuleKeys) != 1 {
		t.Errorf("out %+v problems %+v", out, problems)
	}
}
