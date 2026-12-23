package schema

import (
	"bytes"
	"encoding/json"
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

func TestCommittedCUEIsCurrent(t *testing.T) {
	want, err := GenerateCUE()
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(root + CUEPath)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("%s is out of date: run go run ./cmd/schemagen from the module root", CUEPath)
	}
	again, _ := GenerateCUE()
	if !bytes.Equal(want, again) {
		t.Fatal("GenerateCUE is not deterministic")
	}
}

// No CUE tool runs here, so the file is held to what the JSON Schema says: every definition, every field with its
// required mark, every enum value, pattern and bound is in the CUE text, and the braces and brackets close.
func TestCUESaysWhatTheJSONSchemaSays(t *testing.T) {
	cue, err := GenerateCUE()
	if err != nil {
		t.Fatal(err)
	}
	text := string(cue)
	var s struct {
		Defs map[string]struct {
			Properties map[string]map[string]any `json:"properties"`
			Required   []string                  `json:"required"`
		} `json:"$defs"`
	}
	b, _ := os.ReadFile(root + Path)
	if err := json.Unmarshal(b, &s); err != nil {
		t.Fatal(err)
	}
	if len(s.Defs) < 20 {
		t.Fatalf("only %d definitions", len(s.Defs))
	}
	for name, def := range s.Defs {
		start := strings.Index(text, "\n#"+name+": {")
		if start < 0 {
			t.Errorf("no definition #%s", name)
			continue
		}
		end := strings.Index(text[start+1:], "\n}\n")
		block := text[start : start+1+end]
		req := map[string]bool{}
		for _, r := range def.Required {
			req[r] = true
		}
		for field, sub := range def.Properties {
			label := regexp.MustCompile(`(?m)^\t` + regexp.QuoteMeta(field) + `(\??): `)
			m := label.FindStringSubmatch(block)
			if m == nil {
				t.Errorf("#%s: no field %s", name, field)
				continue
			}
			if (m[1] == "") != req[field] {
				t.Errorf("#%s.%s: required mark is %q, the schema says required=%v", name, field, m[1], req[field])
			}
			if enum, ok := sub["enum"].([]any); ok {
				for _, v := range enum {
					if !strings.Contains(block, strconv.Quote(v.(string))) {
						t.Errorf("#%s.%s: enum value %v missing", name, field, v)
					}
				}
			}
			if p, ok := sub["pattern"].(string); ok && !strings.Contains(block, strconv.Quote(p)) {
				t.Errorf("#%s.%s: pattern missing", name, field)
			}
		}
	}
	for _, pair := range [][2]string{{"{", "}"}, {"[", "]"}, {"(", ")"}} {
		if a, z := strings.Count(text, pair[0]), strings.Count(text, pair[1]); a != z {
			t.Errorf("%s %d, %s %d", pair[0], a, pair[1], z)
		}
	}
	for _, want := range []string{`x: int & >=0 & <=23`, `w: int & >=1 & <=24`, `struct.MinFields(1)`, "import (\n\t\"list\"\n\t\"strings\"\n\t\"struct\"\n)", `tags?: [...string & strings.MaxRunes(50)] & list.MaxItems(20)`, `refId: string & !=""`} {
		if !strings.Contains(text, want) {
			t.Errorf("missing %q", want)
		}
	}
}

func TestCUERefusesAKeywordItCannotSay(t *testing.T) {
	if _, err := cueExpr(map[string]any{"type": "string", "format": "uri"}, "", &cueUses{}); err == nil {
		t.Fatal("an unknown keyword must fail, not be dropped")
	}
}
