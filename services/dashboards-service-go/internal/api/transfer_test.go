package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"sort"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/importer/grafana"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// fixtures is the importer's test data: published dashboards, Grafana 13.3.0's V1 Resources and schema v2 documents.
const fixtures = "../importer/grafana/testdata/"

func readFixture(t *testing.T, name string) []byte {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(fixtures, name))
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// value is v as a JSON value: objects compared key by key whatever their order, numbers by their text.
func value(t *testing.T, v any) any {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	var out any
	if err := dec.Decode(&out); err != nil {
		t.Fatal(err)
	}
	return out
}

// differ lists up to five paths where the JSON values a and b differ.
func differ(t *testing.T, a, b any) []string {
	t.Helper()
	var out []string
	var walk func(path string, x, y any)
	walk = func(path string, x, y any) {
		if len(out) >= 5 {
			return
		}
		mx, okx := x.(map[string]any)
		my, oky := y.(map[string]any)
		if okx && oky {
			keys := map[string]bool{}
			for k := range mx {
				keys[k] = true
			}
			for k := range my {
				keys[k] = true
			}
			sorted := make([]string, 0, len(keys))
			for k := range keys {
				sorted = append(sorted, k)
			}
			sort.Strings(sorted)
			for _, k := range sorted {
				walk(path+"."+k, mx[k], my[k])
			}
			return
		}
		lx, okx := x.([]any)
		ly, oky := y.([]any)
		if okx && oky && len(lx) == len(ly) {
			for i := range lx {
				walk(fmt.Sprintf("%s[%d]", path, i), lx[i], ly[i])
			}
			return
		}
		if !reflect.DeepEqual(x, y) {
			out = append(out, path)
		}
	}
	walk("", value(t, a), value(t, b))
	return out
}

// asImported is a dashboard without what an import of it sets apart from its source: the record of the source, the
// id, version, folder and scope.
func asImported(d model.Dashboard) model.Dashboard {
	d.Source = nil
	d.Metadata.ID, d.Metadata.Version, d.Metadata.Folder = "", 0, ""
	d.Metadata.Scope = model.Scope{}
	return d
}

func (hs *harness) importDoc(p auth.TokenPayload, body map[string]any) (*httptest.ResponseRecorder, importAnswer) {
	hs.t.Helper()
	rec := hs.do(p, http.MethodPost, "/import", body)
	var got importAnswer
	if rec.Code == http.StatusCreated {
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			hs.t.Fatalf("import answer: %v", err)
		}
	}
	return rec, got
}

func (hs *harness) export(p auth.TokenPayload, id, format string) (*httptest.ResponseRecorder, exportAnswer) {
	hs.t.Helper()
	path := "/" + id + "/export"
	if format != "" {
		path += "?format=" + format
	}
	rec := hs.do(p, http.MethodGet, path, nil)
	var got exportAnswer
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			hs.t.Fatalf("export answer: %v", err)
		}
	}
	return rec, got
}

func TestTheImportStoresEachFormGrafanaWrites(t *testing.T) {
	classic := readFixture(t, "corpus/kube-prometheus/apiserver.json")
	for _, c := range []struct {
		name, kind string
		raw        []byte
	}{
		{"classic", model.SourceGrafanaV1, classic},
		{"classic in the envelope of Grafana's HTTP API", model.SourceGrafanaV1, []byte(`{"meta":{"slug":"apiserver","folderTitle":"General"},"dashboard":` + string(classic) + `}`)},
		{"V1 Resource", model.SourceGrafanaV1, readFixture(t, "corpus/grafana-13.3.0-v1-resource/kube-prometheus__nodes.json")},
		{"schema v2", model.SourceGrafanaV2, readFixture(t, "grafana-13.3.0-v2/native/v2-features.v2.json")},
		{"schema v2beta1", model.SourceGrafanaV2, readFixture(t, "grafana-13.3.0-v2/native/v2-features.v2beta1.json")},
	} {
		hs := newHarness(t)
		rec, got := hs.importDoc(writer, map[string]any{"grafana": json.RawMessage(c.raw), "folder": "team-a", "cluster": "c1", "visibility": "shared"})
		if rec.Code != http.StatusCreated {
			t.Errorf("%s: import = %d %s", c.name, rec.Code, rec.Body.String())
			continue
		}
		m := got.Dashboard.Metadata
		if m.ID == "" || m.Version != 1 || m.Folder != "team-a" || m.Scope.Cluster != "c1" || got.Visibility != "shared" || got.Owner != writer.UserID {
			t.Errorf("%s: stored as %+v %s %s", c.name, m, got.Visibility, got.Owner)
		}
		if got.Dashboard.Source == nil || got.Dashboard.Source.Kind != c.kind {
			t.Errorf("%s: source %+v, want kind %s", c.name, got.Dashboard.Source, c.kind)
		}
		doc, rep, err := grafana.Import(c.raw)
		if err == nil {
			err = grafana.Fill(doc, rep)
		}
		if err != nil {
			t.Fatal(err)
		}
		// the API adds one finding to a library panel reference no library panel of this Kubeast has (library_test.go)
		kept := []grafana.Finding{}
		for _, f := range got.Report.Adjusted {
			if !strings.Contains(f.Reason, "not in this Kubeast's library") {
				kept = append(kept, f)
			}
		}
		got.Report.Adjusted = kept
		want := reportOf(rep)
		want.Locked = got.Dashboard.Locked() // a file whose editable is false comes in locked, and the report says so
		if diff := differ(t, got.Report, want); len(diff) > 0 || got.Report.Panels == 0 {
			t.Errorf("%s: report differs from the importer's at %v (panels %d)", c.name, diff, got.Report.Panels)
		}
		for _, list := range []string{`"preserved":[`, `"dropped":[`, `"adjusted":[`, `"unsupported":[`} {
			if !strings.Contains(rec.Body.String(), list) {
				t.Errorf("%s: the report has no list %s", c.name, list)
			}
		}
		row := one(t, hs.rows.take())
		if row.Action != ActionImport || row.Result != audit.ResultSuccess || row.TargetID != m.ID || row.Cluster != "c1" ||
			row.ActorUserID != writer.UserID || row.Before != nil {
			t.Errorf("%s: row = %+v", c.name, row)
		}
		report, _ := field(t, row.After, "report").(map[string]any)
		if field(t, row.After, "source_kind") != c.kind || field(t, row.After, "version") != float64(1) ||
			report["panels"] != float64(got.Report.Panels) || report["preserved"] != float64(len(got.Report.Preserved)) {
			t.Errorf("%s: row after = %s", c.name, row.After)
		}
	}
}

// web-red is a dashboard made in Kubeast (the schema's example).
// A query's registered store has no Grafana field: every form says which query lost which.
func TestAnExportNamesTheDataSourcesItLeavesOut(t *testing.T) {
	hs := newHarness(t)
	d := kubeastMade(t)
	key := slices.Sorted(maps.Keys(d.Spec.Panels))[0]
	p := d.Spec.Panels[key]
	p.Queries[0].Source = "long-term"
	d.Spec.Panels[key] = p
	id := hs.create(writer, d, "private").Dashboard.Metadata.ID
	for format := range exporters {
		rec, got := hs.export(writer, id, format)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: export = %d %s", format, rec.Code, rec.Body.String())
		}
		path := "panels." + key + ".queries." + p.Queries[0].RefID
		if !slices.ContainsFunc(got.Report.Adjusted, func(f grafana.Finding) bool { return f.Path == path && strings.Contains(f.Reason, `"long-term"`) }) {
			t.Errorf("%s: the report does not name the data source left out: %v", format, got.Report.Adjusted)
		}
	}
	vars := leftOutSources(&model.Dashboard{Spec: model.Spec{Variables: []model.Variable{{Name: "ns", Source: "long-term"}, {Name: "plain"}}}})
	if len(vars) != 1 || vars[0].Path != "variables.ns" {
		t.Errorf("variables: %v", vars)
	}
}

func kubeastMade(t *testing.T) model.Dashboard {
	t.Helper()
	raw, err := os.ReadFile("../../schema/examples/web-red.json")
	if err != nil {
		t.Fatal(err)
	}
	var d model.Dashboard
	if err := json.Unmarshal(raw, &d); err != nil {
		t.Fatal(err)
	}
	d.Metadata.Scope = model.Scope{Cluster: "c1"}
	d.Metadata.Folder = "kubeast-made"
	return d
}

func TestTheExportWritesEachFormatAsTheExporterDoes(t *testing.T) {
	hs := newHarness(t)
	var ids []string
	for _, f := range []string{"corpus/kube-prometheus/apiserver.json", "edge-cases.json", "library-panels.json", "grafana-13.3.0-v2/native/v2-features.v2.json"} {
		rec, got := hs.importDoc(writer, map[string]any{"grafana": json.RawMessage(readFixture(t, f)), "cluster": "c1"})
		if rec.Code != http.StatusCreated {
			t.Fatalf("%s: import = %d %s", f, rec.Code, rec.Body.String())
		}
		ids = append(ids, got.Dashboard.Metadata.ID)
	}
	ids = append(ids, hs.create(writer, kubeastMade(t), "private").Dashboard.Metadata.ID)
	hs.rows.take()
	for _, id := range ids {
		stored := hs.store.rows[id].Doc
		for format, write := range exporters {
			rec, got := hs.export(writer, id, format)
			if rec.Code != http.StatusOK {
				t.Errorf("%s %s: export = %d %s", stored.Metadata.Name, format, rec.Code, rec.Body.String())
				continue
			}
			want, rep, err := write(&stored)
			if err != nil {
				t.Fatal(err)
			}
			if got.Format != format {
				t.Errorf("%s %s: format %q", stored.Metadata.Name, format, got.Format)
			}
			if diff := differ(t, got.Grafana, json.RawMessage(want)); len(diff) > 0 {
				t.Errorf("%s %s: the export differs from the exporter's at %v", stored.Metadata.Name, format, diff)
			}
			if diff := differ(t, got.Report, exportReportOf(rep)); len(diff) > 0 {
				t.Errorf("%s %s: the report differs at %v", stored.Metadata.Name, format, diff)
			}
			if !strings.Contains(rec.Body.String(), `"inputs":[`) || !strings.Contains(rec.Body.String(), `"adjusted":[`) {
				t.Errorf("%s %s: a report list is null: %.200s", stored.Metadata.Name, format, rec.Body.String())
			}
		}
		_, plain := hs.export(writer, id, "")
		_, classic := hs.export(writer, id, "classic")
		if plain.Format != "classic" || len(differ(t, plain.Grafana, classic.Grafana)) > 0 {
			t.Errorf("%s: no format is not classic (%q)", stored.Metadata.Name, plain.Format)
		}
	}
	if rec, _ := hs.export(writer, ids[0], "yaml"); rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), exportFormats) {
		t.Errorf("an unknown format = %d %s", rec.Code, rec.Body.String())
	}
	if got := hs.rows.take(); len(got) != 0 {
		t.Fatalf("exports left %d audit rows", len(got))
	}
}

// A classic dashboard older than the v2 conversion takes is answered 409 with the reason for v2, and goes out as
// classic.
func TestAnExportTheFormatCannotHoldIsAConflictWithItsReason(t *testing.T) {
	hs := newHarness(t)
	old := `{"title":"Old","schemaVersion":27,"panels":[{"id":1,"type":"stat","title":"Up","gridPos":{"x":0,"y":0,"w":6,"h":4},` +
		`"targets":[{"refId":"A","expr":"up"}]}]}`
	rec, got := hs.importDoc(writer, map[string]any{"grafana": json.RawMessage(old), "cluster": "c1"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import = %d %s", rec.Code, rec.Body.String())
	}
	id := got.Dashboard.Metadata.ID
	rec, _ = hs.export(writer, id, "v2")
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "schemaVersion 36 to 42") {
		t.Fatalf("v2 of schemaVersion 27 = %d %s", rec.Code, rec.Body.String())
	}
	if rec, _ = hs.export(writer, id, "classic"); rec.Code != http.StatusOK {
		t.Fatalf("classic of schemaVersion 27 = %d %s", rec.Code, rec.Body.String())
	}
}

// Every published dashboard, Grafana's V1 Resources and the v2 samples go through the API and back: import, export in
// each format, import of that export. The second import is what the exporter and the importer give for the stored
// dashboard, and for classic (and v2, for a v2 source) it is the first import's dashboard.
func TestAnExportImportsBackAsTheDashboard(t *testing.T) {
	files, _ := filepath.Glob(filepath.Join(fixtures, "corpus/*/*.json"))
	for _, pattern := range []string{"grafana-13.3.0-v2/native/*.v2.json", "grafana-13.3.0-v2/native/*.v2beta1.json"} {
		more, _ := filepath.Glob(filepath.Join(fixtures, pattern))
		files = append(files, more...)
	}
	files = append(files, filepath.Join(fixtures, "edge-cases.json"), filepath.Join(fixtures, "library-panels.json"))
	if len(files) < 70 {
		t.Fatalf("%d documents, want the corpus and the v2 samples", len(files))
	}
	hs := newHarness(t)
	for i, f := range files {
		name := strings.TrimPrefix(f, fixtures)
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		// a folder per document and format, so that each import keeps the name made from the title
		rec, first := hs.importDoc(writer, map[string]any{"grafana": json.RawMessage(raw), "folder": fmt.Sprintf("first-%d", i), "cluster": "c1"})
		if rec.Code != http.StatusCreated {
			t.Errorf("%s: import = %d %.300s", name, rec.Code, rec.Body.String())
			continue
		}
		id := first.Dashboard.Metadata.ID
		stored := hs.store.rows[id].Doc
		for format, write := range exporters {
			rec, out := hs.export(writer, id, format)
			if rec.Code != http.StatusOK {
				t.Errorf("%s %s: export = %d %.300s", name, format, rec.Code, rec.Body.String())
				continue
			}
			rec, again := hs.importDoc(writer, map[string]any{"grafana": out.Grafana, "folder": fmt.Sprintf("again-%d-%s", i, format), "cluster": "c1"})
			if rec.Code != http.StatusCreated {
				t.Errorf("%s %s: import of the export = %d %.300s", name, format, rec.Code, rec.Body.String())
				continue
			}
			libOut, _, err := write(&stored)
			if err != nil {
				t.Fatal(err)
			}
			want, wantRep, err := grafana.Import(libOut)
			if err != nil {
				t.Fatalf("%s %s: the exporter's export does not import: %v", name, format, err)
			}
			if err := grafana.Fill(want, wantRep); err != nil {
				t.Fatalf("%s %s: the exporter's export is not filled: %v", name, format, err)
			}
			if diff := differ(t, asImported(again.Dashboard), asImported(*want)); len(diff) > 0 {
				t.Errorf("%s %s: imports back other than the exporter's export at %v", name, format, diff)
			}
			sameAsFirst := format == "classic" || (format == "v2" && first.Dashboard.Source.Kind == model.SourceGrafanaV2)
			if diff := differ(t, asImported(again.Dashboard), asImported(first.Dashboard)); sameAsFirst && len(diff) > 0 {
				t.Errorf("%s %s: imports back as another dashboard at %v", name, format, diff)
			}
		}
	}
}

// padded is a classic dashboard of the given size in an import body naming cluster c1.
func padded(t *testing.T, size int) string {
	t.Helper()
	body := func(n int) string {
		return `{"grafana":{"title":"Big","schemaVersion":39,"description":"` + strings.Repeat("d", n) + `","panels":[{"id":1,"type":"stat",` +
			`"title":"Up","gridPos":{"x":0,"y":0,"w":6,"h":4},"targets":[{"refId":"A","expr":"up"}]}]},"cluster":"c1"}`
	}
	b := body(size - len(body(0)))
	if len(b) != size {
		t.Fatalf("padded body of %d bytes, want %d", len(b), size)
	}
	return b
}

func TestTheImportBodyIsAtMostOneMiB(t *testing.T) {
	for _, withServerCap := range []bool{true, false} {
		hs := newHarness(t)
		h := hs.h
		if withServerCap {
			h = limits.MaxBody(limits.DefaultMaxBody)(h)
		}
		send := func(body string) *httptest.ResponseRecorder {
			req := httptest.NewRequest(http.MethodPost, "/import", strings.NewReader(body))
			req = req.WithContext(context.WithValue(req.Context(), auth.TokenPayloadContextKey(), writer))
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			return rec
		}
		// the dashboard is stored twice (its description and the source as it came), so one a save may send again
		// (model.MaxSpecBytes) comes from a body of about half of that
		if rec := send(padded(t, model.MaxSpecBytes/2-4096)); rec.Code != http.StatusCreated {
			t.Fatalf("server cap %v: a body of half a save = %d %.300s", withServerCap, rec.Code, rec.Body.String())
		}
		hs.rows.take()
		// a body of 1 MiB is under the body cap and stores past what a save may send: the stored cap refuses it
		rec := send(padded(t, MaxImportBytes))
		if rec.Code != http.StatusRequestEntityTooLarge || field(t, one(t, hs.rows.take()).After, "limit_bytes") != float64(model.MaxSpecBytes) {
			t.Fatalf("server cap %v: a body of 1 MiB = %d %.300s", withServerCap, rec.Code, rec.Body.String())
		}
		rec = send(padded(t, MaxImportBytes+1))
		if rec.Code != http.StatusRequestEntityTooLarge || detail(t, rec) != limits.TooLargeDetail(MaxImportBytes) {
			t.Fatalf("server cap %v: a body past 1 MiB = %d %s", withServerCap, rec.Code, rec.Body.String())
		}
		row := one(t, hs.rows.take())
		if row.Action != ActionImport || row.Result != audit.ResultFailure || row.Error != errInvalid || field(t, row.After, "limit_bytes") != float64(MaxImportBytes) {
			t.Fatalf("server cap %v: row = %+v after %s", withServerCap, row, row.After)
		}
		if len(hs.store.rows) != 1 {
			t.Fatalf("server cap %v: %d dashboards stored, want the 1 MiB one alone", withServerCap, len(hs.store.rows))
		}
	}
}

func detail(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var body struct {
		Detail string `json:"detail"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("body %.200q is not JSON: %v", rec.Body.String(), err)
	}
	return body.Detail
}

func TestTheImportRefusesWhatIsNotAGrafanaDashboard(t *testing.T) {
	small := `{"title":"Small","schemaVersion":39,"panels":[{"id":1,"type":"stat","title":"Up","gridPos":{"x":0,"y":0,"w":6,"h":4},"targets":[{"refId":"A","expr":"up"}]}]}`
	long := strings.Repeat("t", maxTitle+1)
	for _, c := range []struct {
		name, body, path string
	}{
		{"a body that is not JSON", `{not json`, ""},
		{"two JSON values", `{"grafana":` + small + `,"cluster":"c1"}{}`, ""},
		{"a field the body has not", `{"dashboard":` + small + `,"cluster":"c1"}`, ""},
		{"no dashboard", `{"cluster":"c1"}`, "grafana"},
		{"a null dashboard", `{"grafana":null,"cluster":"c1"}`, "grafana"},
		{"a string", `{"grafana":"a dashboard","cluster":"c1"}`, "grafana"},
		{"a list", `{"grafana":[` + small + `],"cluster":"c1"}`, "grafana"},
		{"no panels", `{"grafana":{"title":"x","schemaVersion":39},"cluster":"c1"}`, "grafana"},
		{"older than schemaVersion 16", `{"grafana":{"title":"x","schemaVersion":10,"panels":[]},"cluster":"c1"}`, "grafana"},
		{"rows before the grid", `{"grafana":{"title":"x","rows":[]},"cluster":"c1"}`, "grafana"},
		{"schema v2alpha1", `{"grafana":{"apiVersion":"dashboard.grafana.app/v2alpha1","kind":"Dashboard","metadata":{"name":"x"},"spec":{}},"cluster":"c1"}`, "grafana"},
		{"a v2 spec without its envelope", `{"grafana":{"title":"x","elements":{},"layout":{}},"cluster":"c1"}`, "grafana"},
		{"a visibility of no kind", `{"grafana":` + small + `,"cluster":"c1","visibility":"public"}`, "visibility"},
		{"a name that is no slug", `{"grafana":` + small + `,"cluster":"c1","name":"Not A Slug"}`, "metadata.name"},
		{"a long folder", `{"grafana":` + small + `,"cluster":"c1","folder":"` + long + `"}`, "metadata.folder"},
		{"a long message", `{"grafana":` + small + `,"cluster":"c1","message":"` + strings.Repeat("m", maxMessage+1) + `"}`, "message"},
	} {
		hs := newHarness(t)
		rec := hs.do(writer, http.MethodPost, "/import", c.body)
		var got struct {
			Problems []model.Problem `json:"problems"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &got)
		paths := map[string]bool{}
		for _, p := range got.Problems {
			paths[p.Path] = true
		}
		if rec.Code != http.StatusBadRequest || !paths[c.path] {
			t.Errorf("%s: %d %s, want 400 with a problem at %q", c.name, rec.Code, rec.Body.String(), c.path)
		}
		rows := hs.rows.take()
		if len(rows) != 1 || rows[0].Action != ActionImport || rows[0].Result != audit.ResultFailure || rows[0].Error != errInvalid ||
			field(t, rows[0].After, "problems") != float64(len(got.Problems)) {
			t.Errorf("%s: rows = %+v", c.name, rows)
		}
		if len(hs.store.rows) != 0 {
			t.Errorf("%s: a dashboard was stored", c.name)
		}
	}
}

// A Grafana title longer than a dashboard's own limit is cut by the import and the report says so; the importer's limit is this one.
func TestTheImportCutsALongGrafanaTitleAndSaysSo(t *testing.T) {
	if grafana.MaxTitleRunes != maxTitle {
		t.Fatalf("the importer cuts at %d, a dashboard's title may have %d", grafana.MaxTitleRunes, maxTitle)
	}
	small := `{"title":"` + strings.Repeat("t", maxTitle+30) + `","schemaVersion":39,"panels":[{"id":1,"type":"stat","title":"Up","gridPos":{"x":0,"y":0,"w":6,"h":4},"targets":[{"refId":"A","expr":"up"}]}]}`
	hs := newHarness(t)
	rec := hs.do(writer, http.MethodPost, "/import", `{"grafana":`+small+`,"cluster":"c1"}`)
	if rec.Code != http.StatusCreated {
		t.Fatalf("%d %s, want 201", rec.Code, rec.Body.String())
	}
	var got struct {
		Dashboard model.Dashboard `json:"dashboard"`
		Report    struct {
			Adjusted []struct{ Path string } `json:"adjusted"`
		} `json:"report"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if n := len(got.Dashboard.Metadata.Title); n != maxTitle {
		t.Errorf("title has %d characters, want %d", n, maxTitle)
	}
	said := false
	for _, f := range got.Report.Adjusted {
		said = said || f.Path == "title"
	}
	if !said {
		t.Errorf("the report does not say the title was cut: %s", rec.Body.String())
	}
}

func TestTheImportAsksWriteOnTheClusterOfItsScope(t *testing.T) {
	small := json.RawMessage(`{"title":"Small","schemaVersion":39,"panels":[{"id":1,"type":"stat","title":"Up","gridPos":{"x":0,"y":0,"w":6,"h":4},"targets":[{"refId":"A","expr":"up"}]}]}`)
	for _, c := range []struct {
		name         string
		p            auth.TokenPayload
		cluster      string
		status       int
		code, rowFor string
	}{
		// refused before the body is read, as a create: the row names no cluster
		{"no dashboard permission anywhere", nobody, "c1", 403, errPermission, ""},
		{"read alone", reader, "c1", 403, errPermission, ""},
		{"write on another cluster", elsewhere, "c1", 403, errPermission, "c1"},
		{"write on one cluster, the viewer's pick asked", writer, "", 403, errPermission, ""},
		{"a grant limited to namespaces", limited, "c1", 403, errNamespaceLimited, "c1"},
		{"write on the cluster", writer, "c1", 201, "", "c1"},
		{"write on every cluster, the viewer's pick", admin, "", 201, "", ""},
	} {
		hs := newHarness(t)
		body := map[string]any{"grafana": small}
		if c.cluster != "" {
			body["cluster"] = c.cluster
		}
		rec, got := hs.importDoc(c.p, body)
		if rec.Code != c.status {
			t.Errorf("%s: %d %s, want %d", c.name, rec.Code, rec.Body.String(), c.status)
			hs.rows.take()
			continue
		}
		row := one(t, hs.rows.take())
		wantResult := audit.ResultSuccess
		if c.code != "" {
			wantResult = audit.ResultFailure
		}
		if row.Action != ActionImport || row.Result != wantResult || row.Error != c.code || row.Cluster != c.rowFor || row.ActorUserID != c.p.UserID {
			t.Errorf("%s: row = %s %s %q on %q by %s", c.name, row.Action, row.Result, row.Error, row.Cluster, row.ActorUserID)
		}
		if c.status == 201 {
			want := c.cluster
			if want == "" {
				want = "*"
			}
			if got.Dashboard.Metadata.Scope.Cluster != want {
				t.Errorf("%s: scope %+v, want cluster %q", c.name, got.Dashboard.Metadata.Scope, want)
			}
		} else if len(hs.store.rows) != 0 {
			t.Errorf("%s: a dashboard was stored", c.name)
		}
	}
}

func TestTheExportAsksReadOnTheDashboardsCluster(t *testing.T) {
	hs := newHarness(t)
	shared := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	private := hs.create(writer, doc("mine"), "private").Dashboard.Metadata.ID
	for _, c := range []struct {
		name   string
		p      auth.TokenPayload
		id     string
		status int
	}{
		{"no read anywhere", nobody, shared, 404},
		{"read on another cluster", elsewhere, shared, 404},
		{"a grant limited to namespaces", limited, shared, 403},
		{"read on the cluster", reader, shared, 200},
		{"another's private dashboard", otherWriter, private, 404},
		{"the owner's private dashboard", writer, private, 200},
		{"no dashboard of the id", writer, "00000000-0000-4000-8000-999999999999", 404},
		{"every cluster", admin, shared, 200},
	} {
		if rec, _ := hs.export(c.p, c.id, "classic"); rec.Code != c.status {
			t.Errorf("%s: %d %s, want %d", c.name, rec.Code, rec.Body.String(), c.status)
		}
	}
	if got := hs.rows.take(); len(got) != 0 {
		t.Fatalf("exports left %d audit rows", len(got))
	}
}

func TestAnImportTakesTheNextFreeNameOfTheFolder(t *testing.T) {
	hs := newHarness(t)
	small := json.RawMessage(`{"title":"Small","schemaVersion":39,"panels":[{"id":1,"type":"stat","title":"Up","gridPos":{"x":0,"y":0,"w":6,"h":4},"targets":[{"refId":"A","expr":"up"}]}]}`)
	body := map[string]any{"grafana": small, "cluster": "c1", "folder": "team-a"}
	_, first := hs.importDoc(writer, body)
	if first.Dashboard.Metadata.Name != "small" || first.RenamedFrom != "" {
		t.Fatalf("first import named %q (renamed from %q)", first.Dashboard.Metadata.Name, first.RenamedFrom)
	}
	hs.rows.take()
	rec, second := hs.importDoc(writer, body)
	if rec.Code != http.StatusCreated || second.Dashboard.Metadata.Name != "small-2" || second.RenamedFrom != "small" {
		t.Fatalf("second import = %d named %q (renamed from %q)", rec.Code, second.Dashboard.Metadata.Name, second.RenamedFrom)
	}
	if row := one(t, hs.rows.take()); field(t, row.After, "renamed_from") != "small" || field(t, row.After, "name") != "small-2" {
		t.Fatalf("its row after = %s", row.After)
	}
	if _, other := hs.importDoc(writer, map[string]any{"grafana": small, "cluster": "c1", "folder": "team-b"}); other.Dashboard.Metadata.Name != "small" {
		t.Fatalf("another folder named it %q", other.Dashboard.Metadata.Name)
	}
	hs.rows.take()

	asked := map[string]any{"grafana": small, "cluster": "c1", "folder": "team-a", "name": "small-2"}
	rec, _ = hs.importDoc(writer, asked)
	if rec.Code != http.StatusConflict {
		t.Fatalf("a taken name sent = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Error != errNameTaken {
		t.Fatalf("its row = %+v", row)
	}
	for n := 3; n <= nameTries; n++ {
		if rec, got := hs.importDoc(writer, body); rec.Code != http.StatusCreated || got.Dashboard.Metadata.Name != fmt.Sprintf("small-%d", n) {
			t.Fatalf("import %d = %d named %q", n, rec.Code, got.Dashboard.Metadata.Name)
		}
	}
	hs.rows.take()
	rec, _ = hs.importDoc(writer, body)
	if rec.Code != http.StatusConflict || !strings.Contains(detail(t, rec), `"small" to "small-10"`) {
		t.Fatalf("an import past %d names = %d %s", nameTries, rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Error != errNameTaken {
		t.Fatalf("its row = %+v", row)
	}
}

func TestANumberedNameKeepsTo63Characters(t *testing.T) {
	long := strings.Repeat("a", 60) + "-bc"
	for _, c := range []struct {
		name string
		n    int
		want string
	}{
		{"web", 2, "web-2"},
		{long, 2, strings.Repeat("a", 60) + "-2"},
		{long, 10, strings.Repeat("a", 60) + "-10"},
		{strings.Repeat("a", 59) + "-" + "bcd", 10, strings.Repeat("a", 59) + "-10"},
	} {
		if got := numbered(c.name, c.n); got != c.want || len(got) > 63 {
			t.Errorf("numbered(%q, %d) = %q, want %q", c.name, c.n, got, c.want)
		}
	}
}

func TestTheImportRowHoldsCountsAndNoTextOfTheDashboard(t *testing.T) {
	hs := newHarness(t)
	raw := readFixture(t, "edge-cases.json")
	rec, got := hs.importDoc(writer, map[string]any{"grafana": json.RawMessage(raw), "cluster": "c1"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import = %d %.300s", rec.Code, rec.Body.String())
	}
	row := one(t, hs.rows.take())
	after := string(row.After)
	var texts []string
	for _, p := range got.Dashboard.Spec.Panels {
		for _, q := range p.Queries {
			if len(q.Expr) > 8 {
				texts = append(texts, q.Expr)
			}
		}
		if len(p.Description) > 8 {
			texts = append(texts, p.Description)
		}
	}
	for _, path := range got.Report.Preserved {
		if len(path) > 8 {
			texts = append(texts, path)
		}
	}
	if len(texts) == 0 {
		t.Fatal("the dashboard holds no query, description or preserved path to look for")
	}
	for _, text := range texts {
		if b, _ := json.Marshal(text); strings.Contains(after, strings.Trim(string(b), `"`)) {
			t.Fatalf("the row holds %q: %s", text, after)
		}
	}
	var keys map[string]json.RawMessage
	if err := json.Unmarshal(row.After, &keys); err != nil {
		t.Fatal(err)
	}
	allowed := map[string]bool{"name": true, "title": true, "folder": true, "scope": true, "visibility": true, "version": true,
		"panels": true, "source_kind": true, "schema_version": true, "report": true, "renamed_from": true, "edit_access": true}
	for k := range keys {
		if !allowed[k] {
			t.Errorf("the row holds %q: %s", k, after)
		}
	}
	if row.Before != nil {
		t.Fatalf("the row holds a before: %s", row.Before)
	}
}

func TestAnImportWhileTheAuditStoreTakesNoRowIsRefused(t *testing.T) {
	st := newMemStore()
	a := &API{Store: st, Audit: &rows{}, NewID: func() string { return "00000000-0000-4000-8000-000000000001" }}
	r := chi.NewRouter()
	a.Routes(r, audit.RequireWritable(readier{errors.New("audit store down")}))
	req := httptest.NewRequest(http.MethodPost, "/import", strings.NewReader(`{"grafana":{"title":"x","panels":[]},"cluster":"c1"}`))
	req = req.WithContext(context.WithValue(req.Context(), auth.TokenPayloadContextKey(), writer))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable || len(st.rows) != 0 {
		t.Fatalf("an import with the audit store down = %d, %d dashboards", rec.Code, len(st.rows))
	}
}
