package grafana

import (
	"bytes"
	"encoding/json"
	"path/filepath"
	"sort"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// jsonbOrder writes raw again as PostgreSQL gives a jsonb value back: each object's keys shortest first, then by their
// bytes, with its separators.
func jsonbOrder(t *testing.T, raw []byte) []byte {
	t.Helper()
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	writeJSONB(&buf, v)
	return buf.Bytes()
}

func writeJSONB(buf *bytes.Buffer, v any) {
	switch x := v.(type) {
	case map[string]any:
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Slice(keys, func(i, j int) bool {
			if len(keys[i]) != len(keys[j]) {
				return len(keys[i]) < len(keys[j])
			}
			return keys[i] < keys[j]
		})
		buf.WriteByte('{')
		for i, k := range keys {
			if i > 0 {
				buf.WriteString(", ")
			}
			kb, _ := json.Marshal(k)
			buf.Write(kb)
			buf.WriteString(": ")
			writeJSONB(buf, x[k])
		}
		buf.WriteByte('}')
	case []any:
		buf.WriteByte('[')
		for i, e := range x {
			if i > 0 {
				buf.WriteString(", ")
			}
			writeJSONB(buf, e)
		}
		buf.WriteByte(']')
	default:
		b, _ := json.Marshal(x)
		buf.Write(b)
	}
}

// asStored is d as the store gives it back: through jsonb, with the metadata only Kubeast keeps set.
func asStored(t *testing.T, d *model.Dashboard) *model.Dashboard {
	t.Helper()
	b, err := json.Marshal(d)
	if err != nil {
		t.Fatal(err)
	}
	var s model.Dashboard
	if err := json.Unmarshal(jsonbOrder(t, b), &s); err != nil {
		t.Fatal(err)
	}
	s.Metadata.ID, s.Metadata.Version, s.Metadata.Folder = "00000000-0000-4000-8000-000000000007", 7, "team-a"
	s.Metadata.Scope = model.Scope{Cluster: "c1", Namespaces: []string{"web"}}
	return &s
}

func decoded(t *testing.T, b []byte) any {
	t.Helper()
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

// A dashboard as the store gives it back (its id, version, folder and scope set, every JSON object's keys in jsonb's
// order) exports as the dashboard the import gave, in each of the four formats and with the same report: an unchanged
// v2 import goes out as its v2 file, not as changes written into it, and a library panel stays a reference.
func TestExport_AStoredDashboardExportsAsTheImportedOne(t *testing.T) {
	type doc struct {
		name string
		raw  []byte
	}
	docs := []doc{{"edge-cases", mustRead(t, "testdata/edge-cases.json")}, {"library-panels", mustRead(t, "testdata/library-panels.json")}}
	for _, f := range corpusFiles(t) {
		docs = append(docs, doc{f, mustRead(t, f)})
	}
	for _, p := range append(nativePairs(t), corpusPairs(t)...) {
		docs = append(docs, doc{p.name + " (v2)", p.v2})
	}
	betas, _ := filepath.Glob("testdata/grafana-13.3.0-v2/native/*.v2beta1.json")
	for _, f := range betas {
		docs = append(docs, doc{f, mustRead(t, f)})
	}
	formats := map[string]func(*model.Dashboard) ([]byte, *ExportReport, error){
		"classic": Export, "classic-shared": ExportShared, "v2": ExportV2, "v2-shared": ExportV2Shared,
	}
	reordered, v2files := 0, 0
	for _, dc := range docs {
		d, _, err := Import(dc.raw)
		if err != nil {
			t.Fatalf("%s: %v", dc.name, err)
		}
		s := asStored(t, d)
		if b1, _ := json.Marshal(d.Spec); !bytes.Equal(b1, mustMarshal(t, s.Spec)) {
			reordered++
		}
		for name, write := range formats {
			want, wantRep, wantErr := write(d)
			got, gotRep, gotErr := write(s)
			if (wantErr == nil) != (gotErr == nil) {
				t.Errorf("%s %s: error %v, want %v", dc.name, name, gotErr, wantErr)
				continue
			}
			if wantErr != nil {
				continue
			}
			if diff := diffPaths("", decoded(t, want), decoded(t, got), 8); len(diff) > 0 {
				t.Errorf("%s %s: the stored dashboard exports differently at %v", dc.name, name, diff)
			}
			if !sameJSON(inOrder(wantRep), inOrder(gotRep)) {
				t.Errorf("%s %s: report %+v, want %+v", dc.name, name, gotRep, wantRep)
			}
			if name == "v2" && d.Source != nil && d.Source.Kind == model.SourceGrafanaV2 {
				v2files++
			}
		}
	}
	if reordered == 0 || v2files == 0 {
		t.Fatalf("%d documents whose bytes the jsonb order changed, %d v2 files: the test shows nothing", reordered, v2files)
	}
}

// inOrder is a copy of rep with its inputs and findings sorted: what it says, whatever the order it found it in.
func inOrder(rep *ExportReport) ExportReport {
	out := ExportReport{Inputs: append([]string{}, rep.Inputs...), Adjusted: append([]Finding{}, rep.Adjusted...)}
	sort.Strings(out.Inputs)
	sort.Slice(out.Adjusted, func(i, j int) bool {
		if out.Adjusted[i].Path != out.Adjusted[j].Path {
			return out.Adjusted[i].Path < out.Adjusted[j].Path
		}
		return out.Adjusted[i].Reason < out.Adjusted[j].Reason
	})
	return out
}

func mustMarshal(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
