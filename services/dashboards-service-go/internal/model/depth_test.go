package model

import (
	"encoding/json"
	"strings"
	"testing"
)

// nested is a JSON object holding objects n levels deep, itself the first.
func nested(n int) json.RawMessage {
	return json.RawMessage(strings.Repeat(`{"a":`, n-1) + `{}` + strings.Repeat(`}`, n-1))
}

// withOptionsDepth is the valid dashboard with a panel whose options make the whole document total levels deep.
func withOptionsDepth(t *testing.T, total int) *Dashboard {
	t.Helper()
	d := valid()
	note := d.Spec.Panels["note"]
	note.Options = json.RawMessage(`{}`)
	d.Spec.Panels["note"] = note
	// the fixture holds levels deeper than the options' own place (a panel's thresholds), so the depth is found by
	// growing the options until the document reaches total
	for levels := 1; levels <= total; levels++ {
		note.Options = nested(levels)
		d.Spec.Panels["note"] = note
		b, err := json.Marshal(d)
		if err != nil {
			t.Fatal(err)
		}
		if got := JSONDepth(b); got == total {
			return d
		} else if got > total {
			break
		}
	}
	t.Fatalf("no options depth makes the document %d levels deep", total)
	return nil
}

func TestJSONDepth(t *testing.T) {
	for in, want := range map[string]int{
		`1`: 0, `{}`: 1, `[]`: 1, `[[],{"a":[1]}]`: 3, `{"a{[":"]}\\\"[[","b":{}}`: 2,
	} {
		if got := JSONDepth([]byte(in)); got != want {
			t.Errorf("JSONDepth(%s) = %d, want %d", in, got, want)
		}
	}
}

// A document that nests JSON 64 levels deep, its own object the first, is valid; one more level is the one problem
// DepthMessage at "document", whichever of the kept values holds it.
func TestValidate_RefusesAnythingNestedPastTheDepthCap(t *testing.T) {
	if probs := Validate(withOptionsDepth(t, MaxJSONDepth)); len(probs) != 0 {
		t.Fatalf("a document %d levels deep got problems: %v", MaxJSONDepth, probs)
	}
	probs := Validate(withOptionsDepth(t, MaxJSONDepth+1))
	if len(probs) != 1 || probs[0].Path != "document" || probs[0].Message != DepthMessage {
		t.Fatalf("a document %d levels deep got %v", MaxJSONDepth+1, probs)
	}

	src := valid()
	src.Source = &Source{Kind: SourceGrafanaV1, Raw: nested(MaxJSONDepth)} // one more level inside the document's source
	probs = Validate(src)
	if len(probs) != 1 || probs[0].Message != DepthMessage {
		t.Fatalf("a source nested past the cap got %v", probs)
	}
}

func TestTheDepthMessageNamesTheCap(t *testing.T) {
	if !strings.Contains(DepthMessage, "64") || MaxJSONDepth != 64 {
		t.Fatalf("MaxJSONDepth %d, message %q", MaxJSONDepth, DepthMessage)
	}
}
