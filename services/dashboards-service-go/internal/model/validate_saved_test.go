package model

import (
	"fmt"
	"strings"
	"testing"
)

func tagsOf(n int) []string {
	out := make([]string, n)
	for i := range out {
		out[i] = fmt.Sprintf("tag-%02d", i)
	}
	return out
}

// A save of a stored dashboard is refused only what it adds to the tags and variable names the stored one has.
func TestValidateSaved_RefusesOnlyWhatTheSaveAdds(t *testing.T) {
	long := strings.Repeat("l", 51)
	stored := valid()
	stored.Metadata.Tags = append(tagsOf(21), long, " padded")
	stored.Spec.Variables[0].Name = "__old"

	next := func(change func(d *Dashboard)) *Dashboard {
		d := valid()
		d.Metadata.Tags = append([]string(nil), stored.Metadata.Tags...)
		d.Spec.Variables[0].Name = "__old"
		change(d)
		return d
	}
	cases := []struct {
		name   string
		change func(d *Dashboard)
		path   string // "" = no problem expected
	}{
		{"nothing changed", func(d *Dashboard) {}, ""},
		{"fewer tags", func(d *Dashboard) { d.Metadata.Tags = d.Metadata.Tags[:3] }, ""},
		{"a tag added", func(d *Dashboard) { d.Metadata.Tags = append(d.Metadata.Tags, "new") }, "metadata.tags"},
		{"a tag swapped for a long one", func(d *Dashboard) { d.Metadata.Tags[0] = strings.Repeat("n", 51) }, "metadata.tags[0]"},
		{"a tag swapped for a short one", func(d *Dashboard) { d.Metadata.Tags[0] = "short" }, ""},
		{"the same __ variable", func(d *Dashboard) { d.Spec.Variables[0].Name = "__old" }, ""},
		{"another __ variable", func(d *Dashboard) { d.Spec.Variables[0].Name = "__new" }, "spec.variables[0].name"},
	}
	for _, c := range cases {
		d := next(c.change)
		probs := ValidateSaved(d, stored)
		if c.path == "" {
			if len(probs) != 0 {
				t.Errorf("%s: unexpected problems %v", c.name, probs)
			}
		} else if !problemAt(probs, c.path) {
			t.Errorf("%s: want a problem at %s, got %v", c.name, c.path, probs)
		}
	}
	// the same document with no stored one is checked whole
	if probs := ValidateSaved(next(func(d *Dashboard) {}), nil); !problemAt(probs, "metadata.tags") || !problemAt(probs, "spec.variables[0].name") {
		t.Errorf("a document with no stored one is not checked whole: %v", probs)
	}
}
