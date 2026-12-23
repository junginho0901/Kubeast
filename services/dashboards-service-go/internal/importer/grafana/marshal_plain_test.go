package grafana

import (
	"encoding/json"
	"strings"
	"testing"
)

// bs is the backslash that opens the escapes the writers no longer make.
const bs = "\\"

// Every exporter writes < > & as one byte each: none of the four writes the escapes < > &, and the text
// reads back the same, in the export, in the shared export and in both v2 forms.
func TestTheExportsWriteHTMLCharactersWithoutEscapes(t *testing.T) {
	const text = `a<b>c&d <script>x</script>`
	raw := `{"title":"T ` + text + `","uid":"u1","schemaVersion":39,"panels":[{"id":1,"type":"text","title":"` + text + `","gridPos":{"x":0,"y":0,"w":12,"h":4},"options":{"mode":"markdown","content":"` + text + `"}},{"id":2,"type":"timeseries","title":"p","gridPos":{"x":12,"y":0,"w":12,"h":4},"targets":[{"refId":"A","expr":"up{job=~\"a<b\"}"}]}]}`
	d, _, err := Import([]byte(raw))
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name  string
		write func() ([]byte, error)
	}{
		{"Export", func() ([]byte, error) { b, _, err := Export(d); return b, err }},
		{"ExportShared", func() ([]byte, error) { b, _, err := ExportShared(d); return b, err }},
		{"ExportV2", func() ([]byte, error) { b, _, err := ExportV2(d); return b, err }},
		{"ExportV2Shared", func() ([]byte, error) { b, _, err := ExportV2Shared(d); return b, err }},
	} {
		out, err := c.write()
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		s := strings.ToLower(string(out))
		for _, esc := range []string{bs + "u003c", bs + "u003e", bs + "u0026"} {
			if strings.Contains(s, esc) {
				t.Errorf("%s writes %s", c.name, esc)
			}
		}
		if !strings.Contains(string(out), "a<b>c&d") {
			t.Errorf("%s does not hold the text as it was", c.name)
		}
		var v any
		if err := json.Unmarshal(out, &v); err != nil {
			t.Errorf("%s is not JSON: %v", c.name, err)
		}
	}
}

// marshalPlain and marshalIndentPlain give json.Marshal's and json.MarshalIndent's bytes with only the three escapes
// turned back to their characters, and no trailing line break.
func TestMarshalPlainIsMarshalWithoutTheThreeEscapes(t *testing.T) {
	v := map[string]any{"b": []any{"<x>", "&", 1.5, nil, true}, "a": map[string]string{"k": "  \"q\" \\ <"}}
	want, _ := json.Marshal(v)
	wantIndent, _ := json.MarshalIndent(v, "", "  ")
	plain := func(b []byte) string {
		return strings.NewReplacer(bs+"u003c", "<", bs+"u003e", ">", bs+"u0026", "&").Replace(string(b))
	}
	if got, err := marshalPlain(v); err != nil || string(got) != plain(want) {
		t.Errorf("marshalPlain = %q (%v), want %q", got, err, plain(want))
	}
	if got, err := marshalIndentPlain(v); err != nil || string(got) != plain(wantIndent) {
		t.Errorf("marshalIndentPlain = %q (%v), want %q", got, err, plain(wantIndent))
	}
	if _, err := marshalPlain(func() {}); err == nil {
		t.Error("marshalPlain of a func gave no error")
	}
}
