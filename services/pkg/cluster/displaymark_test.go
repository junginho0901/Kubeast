package cluster

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestNormalizeDisplayMark(t *testing.T) {
	for in, want := range map[string]string{
		`{"color":"red","label":"PROD"}`:                             `{"color":"red","label":"PROD"}`,
		`{"label":"  Staging ","color":"amber"}`:                     `{"color":"amber","label":"Staging"}`,
		`{"color":"gray","label":"` + strings.Repeat("가", 16) + `"}`: `{"color":"gray","label":"` + strings.Repeat("가", 16) + `"}`,
		`{"color":"green","label":"dev"}`:                            `{"color":"green","label":"dev"}`,
	} {
		got, err := NormalizeDisplayMark(json.RawMessage(in))
		if err != nil || string(got) != want {
			t.Errorf("%s: %s, %v; want %s", in, got, err, want)
		}
	}
}

func TestNormalizeDisplayMarkRefuses(t *testing.T) {
	for in, wantIn := range map[string]string{
		`{"color":"red"}`:                                           "label",
		`{"color":"red","label":"   "}`:                             "label",
		`{"color":"red","label":""}`:                                "label",
		`{"label":"x"}`:                                             "color",
		`{"color":"purple","label":"x"}`:                            "color",
		`{"color":"Red","label":"x"}`:                               "color",
		`{"color":"red","label":"` + strings.Repeat("a", 17) + `"}`: "16",
		`{"color":"red","label":"a\nb"}`:                            "control",
		`{"color":"red","label":"a\u0000b"}`:                        "control",
		`{"color":"red","label":"x","extra":1}`:                     "display_mark",
		`{"color":"red","label":"x"}{"a":1}`:                        "display_mark",
		`"red"`:                                                     "display_mark",
		`[]`:                                                        "display_mark",
		`{"color":"red","label":5}`:                                 "display_mark",
	} {
		_, err := NormalizeDisplayMark(json.RawMessage(in))
		if err == nil || !strings.Contains(err.Error(), wantIn) {
			t.Errorf("%s: %v; want an error naming %q", in, err, wantIn)
			continue
		}
		if strings.Contains(err.Error(), "purple") {
			t.Errorf("%s: the answer repeats what was sent: %v", in, err)
		}
	}
}

// A null clears the mark and no key leaves it: a pointer field would take both for absent.
func TestDisplayMarkPatchTellsNullFromAbsent(t *testing.T) {
	var body struct {
		Name string           `json:"name"`
		Mark DisplayMarkPatch `json:"display_mark"`
	}
	for in, want := range map[string]DisplayMarkPatch{
		`{"name":"a"}`:          {},
		`{"display_mark":null}`: {Set: true},
		`{"display_mark":{"color":"red","label":"x"}}`: {Set: true, Value: json.RawMessage(`{"color":"red","label":"x"}`)},
	} {
		body.Mark = DisplayMarkPatch{}
		if err := json.Unmarshal([]byte(in), &body); err != nil {
			t.Fatal(err)
		}
		if body.Mark.Set != want.Set || string(body.Mark.Value) != string(want.Value) {
			t.Errorf("%s: %+v; want %+v", in, body.Mark, want)
		}
	}
}

// metaMarkRow answers scanMeta's columns with the mark in the last one.
type metaMarkRow struct{ mark []byte }

func (r metaMarkRow) Scan(dest ...any) error {
	*dest[len(dest)-1].(*[]byte) = r.mark
	return nil
}

func TestScanMetaCarriesTheMark(t *testing.T) {
	m, err := scanMeta(metaMarkRow{mark: []byte(`{"color":"red","label":"PROD"}`)})
	if err != nil || string(m.DisplayMark) != `{"color":"red","label":"PROD"}` {
		t.Fatalf("%s, %v", m.DisplayMark, err)
	}
	if b, _ := json.Marshal(m); !strings.Contains(string(b), `"display_mark":{"color":"red","label":"PROD"}`) {
		t.Fatalf("the answer lacks the mark: %s", b)
	}
	m, err = scanMeta(metaMarkRow{})
	if b, _ := json.Marshal(m); err != nil || strings.Contains(string(b), "display_mark") {
		t.Fatalf("a row with no mark answers one: %s, %v", b, err)
	}
}
