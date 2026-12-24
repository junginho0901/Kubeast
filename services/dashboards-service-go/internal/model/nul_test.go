package model

import (
	"encoding/json"
	"slices"
	"testing"
)

// Every text of a dashboard that holds U+0000 is a problem at its JSON path, which PostgreSQL's text and jsonb would
// refuse: the metadata, the spec's texts, a value kept as it came and the source's raw document. A backslash and
// "u0000" written as text are not one.
func TestValidate_NamesEachTextHoldingNul(t *testing.T) {
	d := valid()
	d.Metadata.Title = "Web\x00title"
	d.Metadata.Tags = []string{"ok", "t\x00g"}
	p := d.Spec.Panels["req-rate"]
	p.Options = json.RawMessage(`{"content":"a\u0000b"}`)
	d.Spec.Panels["req-rate"] = p
	d.Source = &Source{Kind: SourceGrafanaV1, Raw: json.RawMessage(`{"panels":[{"title":"x\u0000"}],"k\u0000":1}`)}
	var got []string
	for _, pr := range Validate(d) {
		if pr.Message == NulMessage || pr.Message == "has a key that "+NulMessage {
			got = append(got, pr.Path)
		}
	}
	want := []string{"metadata.tags[1]", "metadata.title", "source.raw", "source.raw.panels[0].title", "spec.panels.req-rate.options.content"}
	if !slices.Equal(got, want) {
		t.Fatalf("NUL problems at %v, want %v", got, want)
	}

	plain := valid()
	plain.Metadata.Title = `Web \u0000 written out`
	note := plain.Spec.Panels["note"]
	note.Options = json.RawMessage(`{"content":"\\u0000"}`)
	plain.Spec.Panels["note"] = note
	if probs := Validate(plain); len(probs) != 0 {
		t.Fatalf("text that writes a backslash and u0000: %v", probs)
	}
}
