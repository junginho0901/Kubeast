package model

import (
	"strings"
	"testing"
)

func TestValidate_QuestionChipsAreBoundedInCountLengthAndShape(t *testing.T) {
	base := func() *Dashboard {
		return &Dashboard{APIVersion: APIVersion, Kind: Kind,
			Metadata: Metadata{Name: "d", Title: "D", Scope: Scope{Cluster: "c"}},
			Spec: Spec{Time: TimeRange{From: "now-1h", To: "now"},
				Panels: map[string]Panel{"p": {Kind: "text"}},
				Layout: Layout{Rows: []LayoutRow{{Title: "r", Tab: true, Items: []LayoutItem{{Panel: "p", W: 6, H: 4}}}}}},
		}
	}
	d := base()
	d.Spec.Questions = []string{"Why is it slow?", strings.Repeat("가", MaxQuestionLength)}
	d.Spec.Layout.Rows[0].Questions = []string{"a", "b", "c", "\u2764\ufe0f up?", "\U0001F469\u200d\U0001F4BB \u0643\u200c\u06cc"}
	if problems := Validate(d); len(problems) != 0 {
		t.Fatalf("a document with questions: %v", problems)
	}
	for name, bad := range map[string]string{
		"empty": "", "blank": "  ", "padded": " why", "two lines": "why\nnow", "too long": strings.Repeat("a", MaxQuestionLength+1),
		"tag characters": "Is it up?\U000E0041\U000E0042", "a direction mark": "up\u202e?", "a line separator": "why\u2028now", "nothing to see": "\u200b",
		"a supplement selector": "up?\U000E0100", "a zero width space": "u\u200bp?", "a word joiner": "up\u2060?", "a filler alone": "\u3164", "a joiner alone": "\u200d",
	} {
		d := base()
		d.Spec.Layout.Rows[0].Questions = []string{bad}
		problems := Validate(d)
		if len(problems) != 1 || problems[0].Path != "spec.layout.rows[0].questions[0]" {
			t.Errorf("%s: %v", name, problems)
		}
	}
	d = base()
	d.Spec.Questions = []string{"a", "b", "c", "d", "e", "f"}
	if problems := Validate(d); len(problems) != 1 || problems[0].Path != "spec.questions" {
		t.Errorf("six questions: %v", problems)
	}
}
