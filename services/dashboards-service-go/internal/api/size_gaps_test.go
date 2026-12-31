package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// untitledImport is an import's body whose title has no ASCII letter or digit, so the import names it imported-<8 hex>.
func untitledImport(n int) string {
	return `{"grafana":{"title":"한글","schemaVersion":39,"description":"` + strings.Repeat("d", n) + `","panels":[{"id":1,"type":"stat",` +
		`"title":"Up","options":{"kubeast:plain":true},"gridPos":{"x":0,"y":0,"w":6,"h":4},"targets":[{"refId":"A","expr":"up"}]}]},"cluster":"c1"}`
}

// An import is measured with the longest name it can be stored under: one whose title gives no name is stored as
// imported-<8 hex>, and as imported-<8 hex>-10 on its last try, twelve bytes more than the "imported" it is converted as,
// and saving it again must not pass the cap.
func TestAnUntitledImportIsMeasuredWithTheNameItIsStoredUnder(t *testing.T) {
	hs := newHarness(t)
	asConverted := func(n int) int {
		rec := hs.do(writer, http.MethodPost, "/import/preview", untitledImport(n))
		if rec.Code != http.StatusOK {
			t.Fatalf("preview of %d bytes of description = %d %.300s", n, rec.Code, rec.Body.String())
		}
		var pa previewAnswer
		if err := json.Unmarshal(rec.Body.Bytes(), &pa); err != nil || pa.Dashboard == nil {
			t.Fatalf("preview of %d bytes of description: %v", n, err)
		}
		if pa.Dashboard.Metadata.Name != untitledPattern {
			t.Fatalf("the preview names it %q, want %q", pa.Dashboard.Metadata.Name, untitledPattern)
		}
		pa.Dashboard.Metadata.Name = "imported"
		size, _ := model.SpecSize(savedAs(*pa.Dashboard))
		return size
	}
	s1, s2 := asConverted(1000), asConverted(2000)
	slope := (s2 - s1) / 1000
	n := 1000 + (model.MaxSpecBytes-s1)/slope
	for s1+slope*(n-1000) > model.MaxSpecBytes {
		n--
	}
	if over := model.MaxSpecBytes - (s1 + slope*(n-1000)); over > 8 {
		t.Fatalf("the edge is %d bytes under the cap, want at most 8", over)
	}
	if rec := hs.do(writer, http.MethodPost, "/import", untitledImport(n)); rec.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("import that is the cap as converted and twelve bytes more as stored = %d %.300s, want 413", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	rec := hs.do(writer, http.MethodPost, "/import", untitledImport(n-8))
	if rec.Code != http.StatusCreated {
		t.Fatalf("import with room for the name = %d %.300s", rec.Code, rec.Body.String())
	}
	got := readEnvelope(t, rec.Body.Bytes()).Dashboard
	hs.rows.take()
	if rec := hs.do(writer, http.MethodPut, "/"+got.Metadata.ID, map[string]any{"dashboard": got}); rec.Code != http.StatusOK {
		t.Errorf("saving it again as it is = %d %.300s", rec.Code, rec.Body.String())
	}
}

// gapTitle is a title whose name is 63 bytes: 59 letters, a dash and "bcd".
func gapTitle() string { return strings.Repeat("a", 59) + " bcd" }

func gapImport(n int) string {
	return `{"grafana":{"title":"` + gapTitle() + `","schemaVersion":39,"description":"` + strings.Repeat("d", n) + `","panels":[{"id":1,"type":"stat",` +
		`"title":"Up","options":{"kubeast:plain":true},"gridPos":{"x":0,"y":0,"w":6,"h":4},"targets":[{"refId":"A","expr":"up"}]}]},"cluster":"c1"}`
}

// The longest name an import can store is the 63-byte name as it is, not only the numbered one: numbered cuts a
// name that is 63 bytes to 62, and the first save keeps the 63.
func TestLongestNameIsTheNameAsItIsWhenNumberingCutsIt(t *testing.T) {
	name := strings.Repeat("a", 59) + "-bcd"
	if got := longestName(name, false); len(got) != 63 {
		t.Errorf("longestName(%q) is %d bytes, want 63", name, len(got))
	}
	if got := longestName("imported", true); got != numbered(untitledName("00000000"), nameTries) {
		t.Errorf("longestName of an untitled import = %q", got)
	}
}

// A name that numbering shortens by a byte does not open a one byte gap: what is measured is what the first save stores.
func TestAnImportWhoseNameIsCutByNumberingIsMeasuredWithTheNameItIsStoredUnder(t *testing.T) {
	hs := newHarness(t)
	// one character written as an escape stays so in the source and not in the document: it makes the sum of the two
	// odd or even, as the cap needs, whatever bytes the import writes into the panel
	pad := ""
	body := func(n int) string {
		return strings.Replace(gapImport(n), `"description":"`, `"description":"`+pad, 1)
	}
	asConverted := func(n int) int {
		rec := hs.do(writer, http.MethodPost, "/import/preview", body(n))
		if rec.Code != http.StatusOK {
			t.Fatalf("preview of %d bytes of description = %d %.300s", n, rec.Code, rec.Body.String())
		}
		var pa previewAnswer
		if err := json.Unmarshal(rec.Body.Bytes(), &pa); err != nil || pa.Dashboard == nil {
			t.Fatalf("preview of %d bytes of description: %v", n, err)
		}
		if len(pa.Dashboard.Metadata.Name) != 63 {
			t.Fatalf("the preview names it %q, want 63 bytes", pa.Dashboard.Metadata.Name)
		}
		size, _ := model.SpecSize(savedAs(*pa.Dashboard))
		return size
	}
	s1, s2 := asConverted(1000), asConverted(2000)
	slope := (s2 - s1) / 1000
	if (model.MaxSpecBytes+1-s1)%slope != 0 {
		pad = `\u0064`
		s1 = asConverted(1000)
	}
	n := 1000 + (model.MaxSpecBytes+1-s1+slope-1)/slope
	if got := asConverted(n - 1); got+slope != model.MaxSpecBytes+1 {
		t.Fatalf("n=%d does not land one byte past the cap with its 63 byte name (%d bytes before it, slope %d)", n, got, slope)
	}
	if rec := hs.do(writer, http.MethodPost, "/import", body(n)); rec.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("import that is one byte past the cap under its 63 byte name = %d %.300s, want 413", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	rec := hs.do(writer, http.MethodPost, "/import", body(n-1))
	if rec.Code != http.StatusCreated {
		t.Fatalf("import that is the cap under its 63 byte name = %d %.300s", rec.Code, rec.Body.String())
	}
	got := readEnvelope(t, rec.Body.Bytes()).Dashboard
	hs.rows.take()
	if rec := hs.do(writer, http.MethodPut, "/"+got.Metadata.ID, map[string]any{"dashboard": got}); rec.Code != http.StatusOK {
		t.Errorf("saving it again as it is = %d %.300s", rec.Code, rec.Body.String())
	}
}

// The 413 of an import says what it measured: the size as a save sends it back.
func TestTheImportsTooLargeAnswerNamesTheSizeAsASaveSendsIt(t *testing.T) {
	hs := newHarness(t)
	rec := hs.do(writer, http.MethodPost, "/import", fortyPlacements())
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("import = %d %.300s, want 413", rec.Code, rec.Body.String())
	}
	if body := rec.Body.String(); !strings.Contains(body, "as a save sends it back") || strings.Contains(body, "as stored JSON") {
		t.Errorf("the answer says %.300s", body)
	}
}

// A create is measured as a save sends it back, with the id and version the store gives it: one that is the cap
// without them is refused, and one that is the cap with them is stored and saved again as it is.
func TestACreateIsMeasuredWithTheIdAndVersionItWillHave(t *testing.T) {
	hs := newHarness(t)
	asSaved := func(d *model.Dashboard) (int, error) { return model.SpecSize(savedAs(*d)) }
	edge := withDescription(t, doc("edge"), model.SpecSize, model.MaxSpecBytes)
	if rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": edge}); rec.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("create at the cap before its id and version = %d %.300s, want 413", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	fits := withDescription(t, doc("fits"), asSaved, model.MaxSpecBytes)
	created := hs.create(writer, fits, "shared").Dashboard
	if rec := hs.do(writer, http.MethodPut, "/"+created.Metadata.ID, map[string]any{"dashboard": created}); rec.Code != http.StatusOK {
		t.Errorf("saving it again as it is = %d %.300s", rec.Code, rec.Body.String())
	}
}
