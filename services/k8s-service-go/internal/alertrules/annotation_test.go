package alertrules

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestCheckAnnotation(t *testing.T) {
	for _, ok := range []string{
		"", "plain text", "{{ $labels.pod }} is {{ $value }}", "{{ .Labels.pod }} {{ .Value }} {{ $externalLabels.cluster }}",
		"{{ $value | humanize }}", "{{ humanizePercentage $value }} {{ humanize1024 .Value }} {{ $value | humanizeDuration }} {{ $value | humanizeTimestamp }}",
		`{{ printf "%.2f" $value }}`, `{{ $value | printf "%.100f" }}`, `{{ printf "%100s|%%|%-5d" $labels.pod 1 }}`,
		`{{ printf "%s" (humanize $value) }}`, "{{- $value -}}", "{{/* note */}}ok",
	} {
		if err := CheckAnnotation(ok); err != nil {
			t.Errorf("%q: %v", ok, err)
		}
	}
	for _, bad := range []string{
		`{{ with query "up" }}{{ end }}`, `{{- query "up" }}`, `{{ "up" | query }}`, `{{ range query "up" }}{{ end }}`,
		`{{ define "x" }}{{ end }}`, `{{ define "x" }}a{{ end }}`, `{{ template "x" }}`, `{{ block "x" . }}{{ end }}`,
		`{{ range $labels }}{{ end }}`, `{{ if $value }}a{{ end }}`, `{{ with $labels }}{{ end }}`,
		`{{ $x := 1 }}`, `{{ $value = 1 }}`, `{{ . }}`, `{{ $ }}`, `{{ $labels }}`, `{{ $externalLabels.other }}`,
		`{{ .ExternalLabels.cluster }}`, `{{ .Labels }}`, `{{ .Labels.a.b }}`, `{{ (print 1).x }}`, `{{ index $labels "pod" }}`,
		`{{ len $value }}`, `{{ $labels.pod "x" }}`, `{{ $value | $labels.pod }}`, `{{ humanize query }}`,
		`{{ printf $labels.pod }}`, `{{ $labels.pod | printf }}`, `{{ printf }}`, `{{ printf (printf "%s" $labels.pod) 1 }}`,
		`{{ printf "%101s" "" }}`, `{{ printf "%.101f" $value }}`, `{{ printf "%1000000000d" 1 }}`,
		`{{ printf "%99999999999999999999d" 1 }}`, `{{ printf "%*d" 1000000 1 }}`, `{{ printf "%.*f" 1000000 1.0 }}`,
		`{{ printf "%[1]*d" 1000000 1 }}`, `{{ printf "%-+0101d" 1 }}`, `{{ $value `, strings.Repeat("a", MaxTemplateChars+1),
	} {
		if err := CheckAnnotation(bad); err == nil {
			t.Errorf("%q passed", bad)
		}
	}
}

func TestExpand(t *testing.T) {
	data := ExpandData{Labels: map[string]string{"pod": "web-1", "n": "90"}, ExternalLabels: map[string]string{LabelCluster: "prod"}, Value: 1234567}
	for text, want := range map[string]string{
		"plain": "plain",
		"{{ $labels.pod }} in {{ $externalLabels.cluster }}":    "web-1 in prod",
		"{{ .Labels.pod }} {{ .Value }}":                        "web-1 1.234567e+06",
		"[{{ $labels.missing }}]":                               "[]",
		"{{ $value | humanize }} {{ humanize1024 2048 }}":       "1.235M 2ki",
		"{{ humanizeDuration $labels.n }}":                      "1m 30s",
		`{{ humanizePercentage 1 }} {{ printf "%.1f" $value }}`: "100% 1234567.0",
		"{{ humanizeTimestamp 0 }}":                             "1970-01-01 00:00:00 +0000 UTC",
	} {
		if got := Expand(text, data); got != want {
			t.Errorf("%q = %q, want %q", text, got, want)
		}
	}
	for _, bad := range []string{"{{ humanize $labels.pod }}", `{{ with query "up" }}{{ end }}`, "{{ $value "} {
		if got := Expand(bad, data); !strings.HasPrefix(got, "<error expanding template: ") {
			t.Errorf("%q = %q", bad, got)
		}
	}
	if got := ExpandSample("{{ humanize $labels.anything }} {{ .Labels.other }}"); got != "1 1" {
		t.Errorf("sample = %q", got)
	}
}

// What a template prints is cut at the most a template may hold, while it runs and without splitting a character.
func TestExpandIsCut(t *testing.T) {
	long := ExpandData{Labels: map[string]string{"v": strings.Repeat("가", MaxTemplateChars)}}
	for _, text := range []string{"{{ $labels.v }}{{ $labels.v }}", "a{{ $labels.v }}", strings.Repeat("가", MaxTemplateChars)} {
		got := Expand(text, long)
		if len(got) > MaxTemplateChars || len(got) < MaxTemplateChars-4 || !utf8.ValidString(got) {
			t.Errorf("%.20q: %d bytes, valid %v", text, len(got), utf8.ValidString(got))
		}
	}
}

func TestCheckLabelTemplate(t *testing.T) {
	for _, ok := range []string{"sre", "{{ $labels.pod }}", "{{ $externalLabels.cluster }}"} {
		if err := CheckLabelTemplate(ok); err != nil {
			t.Errorf("%q: %v", ok, err)
		}
	}
	for _, bad := range []string{"{{ $value }}", "{{ .Value }}", "{{ $value | humanize }}", `{{ printf "%.1f" .Value }}`, `{{ with query "up" }}{{ end }}`} {
		if err := CheckLabelTemplate(bad); err == nil {
			t.Errorf("%q passed", bad)
		}
	}
}
