package model

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func problemAt(probs []Problem, path string) bool {
	for _, p := range probs {
		if p.Path == path {
			return true
		}
	}
	return false
}

func TestValidate_TagLimits(t *testing.T) {
	tags := func(n int) []string {
		out := make([]string, n)
		for i := range out {
			out[i] = "t" + strings.Repeat("x", i%5)
		}
		return out
	}
	cases := []struct {
		name string
		tags []string
		path string // "" = no problem expected
	}{
		{"none", nil, ""},
		{"twenty tags", tags(20), ""},
		{"twenty-one tags", tags(21), "metadata.tags"},
		{"fifty characters", []string{strings.Repeat("a", 50)}, ""},
		{"fifty characters of multibyte text", []string{strings.Repeat("é", 50)}, ""},
		{"fifty-one characters", []string{strings.Repeat("a", 51)}, "metadata.tags[0]"},
		{"empty", []string{"ok", ""}, "metadata.tags[1]"},
		{"leading space", []string{" ok"}, "metadata.tags[0]"},
		{"trailing space", []string{"ok "}, "metadata.tags[0]"},
	}
	for _, c := range cases {
		d := valid()
		d.Metadata.Tags = c.tags
		probs := Validate(d)
		if c.path == "" {
			if len(probs) != 0 {
				t.Errorf("%s: unexpected problems %v", c.name, probs)
			}
		} else if !problemAt(probs, c.path) {
			t.Errorf("%s: want a problem at %s, got %v", c.name, c.path, probs)
		}
	}
}

func TestValidate_ReservedVariablePrefix(t *testing.T) {
	for _, name := range []string{"__from", "__interval", "__x"} {
		d := valid()
		d.Spec.Variables[0].Name = name
		if probs := Validate(d); !problemAt(probs, "spec.variables[0].name") {
			t.Errorf("%s: want a name problem, got %v", name, probs)
		}
	}
	for _, name := range []string{"_x", "a__b", "zone"} {
		d := valid()
		d.Spec.Variables[0].Name = name
		if probs := Validate(d); len(probs) != 0 {
			t.Errorf("%s: unexpected problems %v", name, probs)
		}
	}
}

// Saved example documents (and the ones the service ships) still pass the new checks.
func TestValidate_ShippedExamplesStillPass(t *testing.T) {
	files, _ := filepath.Glob("../../schema/examples/*.json")
	if len(files) == 0 {
		t.Fatal("no example dashboards found")
	}
	for _, f := range files {
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		var d Dashboard
		if err := json.Unmarshal(raw, &d); err != nil {
			t.Fatalf("%s: %v", f, err)
		}
		if probs := Validate(&d); len(probs) != 0 {
			t.Errorf("%s: %v", f, probs)
		}
	}
}
