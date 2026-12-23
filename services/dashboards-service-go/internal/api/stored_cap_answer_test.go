package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"runtime"
	"runtime/debug"
	"runtime/metrics"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

// answerMargin is what an answer of a stored dashboard may hold past its stored size: the envelope's fields, the id
// and version, an export's report and the Grafana fields around the document.
const answerMargin = 16 << 10

func readEnvelope(t *testing.T, body []byte) envelope {
	t.Helper()
	var e envelope
	if err := json.Unmarshal(body, &e); err != nil {
		t.Fatal(err)
	}
	return e
}

// storeAtTheCap stores a dashboard of id whose description fills it to model.MaxStoredBytes with fill: a create caps at
// MaxSpecBytes, and an import or a restore stores up to MaxStoredBytes, so it goes in the store as one.
func storeAtTheCap(t *testing.T, hs *harness, id, fill string) {
	t.Helper()
	d := doc("big-" + id[len(id)-2:])
	d.Metadata.Description = ""
	base, _ := model.StoredSize(&d)
	d.Metadata.Description = strings.Repeat(fill, model.MaxStoredBytes-base-len(`,"description":""`))
	if n, _ := model.StoredSize(&d); n != model.MaxStoredBytes {
		t.Fatalf("stored %d, want %d", n, model.MaxStoredBytes)
	}
	d.Metadata.ID = id
	if _, err := hs.store.Create(context.Background(), store.Dashboard{Doc: d, Owner: writer.UserID, Visibility: store.Shared}, "", store.Retention{Keep: 50}); err != nil {
		t.Fatal(err)
	}
}

// A dashboard stored at what a dashboard may hold (model.MaxStoredBytes), its text plain letters or < and > (a text
// panel's HTML or markdown), is answered by its read, the read of its version and its export within that size and a
// small margin: the cap is measured without HTML escapes, and the answers are written without them. Each answer is
// JSON.
func TestADashboardAtTheStoredCapIsAnsweredWithinTheCap(t *testing.T) {
	hs := newHarness(t)
	for _, c := range []struct{ name, id, fill string }{
		{"plain letters", "00000000-0000-4000-8000-000000000901", "d"},
		{"a markdown text of < and >", "00000000-0000-4000-8000-000000000902", "<"},
		{"a text of &", "00000000-0000-4000-8000-000000000903", "&"},
	} {
		storeAtTheCap(t, hs, c.id, c.fill)
		for _, path := range []string{"/" + c.id, "/" + c.id + "/versions/1", "/" + c.id + "/export?format=classic", "/" + c.id + "/export?format=v2"} {
			rec := hs.do(reader, http.MethodGet, path, nil)
			if rec.Code != http.StatusOK {
				t.Fatalf("%s: GET %s = %d", c.name, path, rec.Code)
			}
			t.Logf("%s: stored %d bytes, GET %s answers %d bytes", c.name, model.MaxStoredBytes, path, rec.Body.Len())
			if rec.Body.Len() > model.MaxStoredBytes+answerMargin {
				t.Errorf("%s: GET %s of a dashboard at the stored cap answers %d bytes, past the cap and %d", c.name, path, rec.Body.Len(), answerMargin)
			}
			if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
				t.Errorf("%s: GET %s is %q, want application/json", c.name, path, ct)
			}
		}
		e := readEnvelope(t, hs.do(reader, http.MethodGet, "/"+c.id, nil).Body.Bytes())
		if e.Dashboard.Metadata.Description != strings.Repeat(c.fill, len(e.Dashboard.Metadata.Description)) || len(e.Dashboard.Metadata.Description) < 4<<20-4096 {
			t.Errorf("%s: the description read back is not the one stored", c.name)
		}
	}
}

// The import of a body of 0.1 MiB whose library text panel (markdown of <) is placed 40 times would store about 4 MB,
// past what a person or the AI can save again (model.MaxSpecBytes): the import and its preview answer 413, and the
// import's row keeps the cap as limit_bytes.
func TestTheImportOfALibraryPanelPlacedFortyTimesIsRefusedPastWhatASaveMaySend(t *testing.T) {
	hs := newHarness(t)
	body := fortyPlacements()
	imported := hs.do(writer, http.MethodPost, "/import", body)
	if imported.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("import of a %d-byte body = %d %.300s, want 413", len(body), imported.Code, imported.Body.String())
	}
	tooLargeRow(t, hs, ActionImport, model.MaxSpecBytes)
	if rec := hs.do(writer, http.MethodPost, "/import/preview", body); rec.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("preview of the same body = %d %.300s, want 413", rec.Code, rec.Body.String())
	}
}

// textImport is an import's body of one text panel whose markdown holds n letters.
func textImport(n int) string {
	return `{"grafana":{"title":"Notes","schemaVersion":39,"panels":[{"id":1,"type":"text","title":"Notes",` +
		`"gridPos":{"x":0,"y":0,"w":24,"h":4},"options":{"mode":"markdown","content":"` + strings.Repeat("a", n) + `"}}]},` +
		`"cluster":"c1","visibility":"shared"}`
}

// A dashboard whose stored JSON is just below model.MaxSpecBytes is imported, and one just past it is refused.
func TestTheImportAtTheEdgeOfWhatASaveMaySend(t *testing.T) {
	hs := newHarness(t)
	storedOf := func(n int) int {
		rec := hs.do(writer, http.MethodPost, "/import/preview", textImport(n))
		if rec.Code != http.StatusOK {
			t.Fatalf("preview of %d letters = %d %.300s", n, rec.Code, rec.Body.String())
		}
		var pa previewAnswer
		if err := json.Unmarshal(rec.Body.Bytes(), &pa); err != nil || pa.Dashboard == nil {
			t.Fatalf("preview of %d letters: %v", n, err)
		}
		size, _ := model.StoredSize(pa.Dashboard)
		return size
	}
	s1, s2 := storedOf(1000), storedOf(2000)
	slope := (s2 - s1) / 1000
	if slope < 1 {
		t.Fatalf("a letter adds %d bytes", slope)
	}
	n := 1000 + (model.MaxSpecBytes-s1)/slope
	// the preview refuses what an import would, so the edge is where it stops answering 413
	for hs.do(writer, http.MethodPost, "/import/preview", textImport(n)).Code == http.StatusRequestEntityTooLarge {
		n--
	}
	if rec := hs.do(writer, http.MethodPost, "/import", textImport(n)); rec.Code != http.StatusCreated {
		t.Errorf("import just below the cap = %d %.300s, want 201", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	if rec := hs.do(writer, http.MethodPost, "/import", textImport(n+1)); rec.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("import just past the cap = %d %.300s, want 413", rec.Code, rec.Body.String())
	}
	hs.rows.take()
}

// fortyPlacements is an import's body of 0.1 MiB: a library text panel of 98 000 < placed 40 times.
func fortyPlacements() string {
	var panels []string
	for i := 1; i <= 40; i++ {
		panels = append(panels, fmt.Sprintf(`{"id":%d,"gridPos":{"x":0,"y":%d,"w":24,"h":4},"libraryPanel":{"uid":"lib-notes","name":"Notes"}}`, i, (i-1)*4))
	}
	return `{"grafana":{"title":"Notes everywhere","schemaVersion":39,"__elements":{"lib-notes":{"name":"Notes","uid":"lib-notes","kind":1,` +
		`"model":{"type":"text","title":"Notes","options":{"mode":"markdown","content":"` + strings.Repeat("<", 98000) + `"}}}},` +
		`"panels":[` + strings.Join(panels, ",") + `]},"cluster":"c1","visibility":"shared"}`
}

// A dashboard stored at the stored cap (an import no longer makes one, a restore does), read by a few viewers at once as the pod runs it (GOMEMLIMIT 90 % of its 256
// MiB): the peak of the heap's objects while the reads run stays well inside the pod's limit.
func TestAFewReadsAtOnceOfAHundredKiBImportStayWellInsideThePod(t *testing.T) {
	hs := newHarness(t)
	id := "00000000-0000-4000-8000-000000000906"
	storeAtTheCap(t, hs, id, "<")
	old := debug.SetMemoryLimit(230 << 20)
	defer debug.SetMemoryLimit(old)
	for _, c := range []struct {
		n    int
		path string
	}{{1, "/" + id}, {4, "/" + id}, {1, "/" + id + "/export?format=classic"}, {2, "/" + id + "/export?format=classic"}} {
		p := heapPeak(t, hs, c.n, c.path)
		t.Logf("%d reads at once of GET %s: heap objects peaked %d MiB above the start", c.n, c.path, p>>20)
		if p > wellInsideThePod {
			t.Errorf("%d reads at once of GET %s of a 0.1 MiB import peaked at %d MiB of heap objects, past %d MiB of the pod's 256 MiB", c.n, c.path, p>>20, wellInsideThePod>>20)
		}
	}
}

// wellInsideThePod is a quarter of the pod's 256 MiB.
const wellInsideThePod = 64 << 20

// model.MaxStoredBytes's comment: one read of a dashboard at the cap or of its version holds a few times the document,
// about 13 MiB of the pod's 256 MiB, its text plain or of <. An export holds more, about 30 MiB, of plain text and of a
// text of < alike, since the Grafana writer writes each < as one byte.
func TestOneReadOfADashboardAtTheStoredCapHoldsAFewTimesIt(t *testing.T) {
	hs := newHarness(t)
	old := debug.SetMemoryLimit(230 << 20)
	defer debug.SetMemoryLimit(old)
	for _, c := range []struct {
		name, id, fill string
		export         uint64
	}{
		{"plain letters", "00000000-0000-4000-8000-000000000904", "d", 2 * aFewTimes},
		{"a markdown text of < and >", "00000000-0000-4000-8000-000000000905", "<", 2 * aFewTimes},
	} {
		storeAtTheCap(t, hs, c.id, c.fill)
		for _, read := range []struct {
			path  string
			limit uint64
		}{{"/" + c.id, aFewTimes}, {"/" + c.id + "/versions/1", aFewTimes}, {"/" + c.id + "/export?format=classic", c.export}} {
			p := heapPeak(t, hs, 1, read.path)
			t.Logf("%s: one GET %s: heap objects peaked %d MiB above the start", c.name, read.path, p>>20)
			if p > read.limit {
				t.Errorf("%s: one GET %s of a dashboard at the stored cap peaked at %d MiB of heap objects, past %d MiB", c.name, read.path, p>>20, read.limit>>20)
			}
		}
	}
}

// aFewTimes is six times the stored cap, 24 MiB.
const aFewTimes = 6 * model.MaxStoredBytes

// heapPeak is the peak of the heap's objects above where they started while n reads of path run at once.
func heapPeak(t *testing.T, hs *harness, n int, path string) uint64 {
	t.Helper()
	defer debug.SetGCPercent(debug.SetGCPercent(10))
	runtime.GC()
	sample := []metrics.Sample{{Name: "/memory/classes/heap/objects:bytes"}}
	metrics.Read(sample)
	base := sample[0].Value.Uint64()
	var peak atomic.Uint64
	stop := make(chan struct{})
	sampled := make(chan struct{})
	go func() {
		defer close(sampled)
		s := []metrics.Sample{{Name: "/memory/classes/heap/objects:bytes"}}
		for {
			select {
			case <-stop:
				return
			default:
			}
			metrics.Read(s)
			if v := s[0].Value.Uint64(); v > peak.Load() {
				peak.Store(v)
			}
			time.Sleep(200 * time.Microsecond)
		}
	}()
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if rec := hs.do(reader, http.MethodGet, path, nil); rec.Code != http.StatusOK {
				t.Errorf("GET %s = %d", path, rec.Code)
			}
		}()
	}
	wg.Wait()
	close(stop)
	<-sampled
	if p := peak.Load(); p > base {
		return p - base
	}
	return 0
}

// Node Exporter Full (Grafana 1860, the corpus's largest, 470 KB) imports, and the editor's Save (frontend edit/draft.ts
// copyOf: source.raw sent back) and a one-operation patch both take it: its source is stored compact, so the document
// with it stays under model.MaxSpecBytes.
func TestAnImportedNodeExporterFullTakesAChange(t *testing.T) {
	hs := newHarness(t)
	raw := readFixture(t, "corpus/node-exporter-full/node-exporter-full.json")
	rec, got := hs.importDoc(writer, map[string]any{"grafana": json.RawMessage(raw), "cluster": "c1", "visibility": "shared"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import = %d %.300s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	id := got.Dashboard.Metadata.ID
	read := hs.do(writer, http.MethodGet, "/"+id, nil)
	if read.Code != http.StatusOK {
		t.Fatalf("get = %d", read.Code)
	}
	e := readEnvelope(t, read.Body.Bytes())
	spec, _ := model.SpecSize(&e.Dashboard)
	stored, _ := model.StoredSize(&e.Dashboard)
	t.Logf("source %d bytes, document as a save sends it %d bytes, stored %d bytes, a save may send %d", len(raw), spec, stored, model.MaxSpecBytes)
	edited := e.Dashboard
	edited.Metadata.Title = "Node Exporter Full (ours)"
	put := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": edited})
	hs.rows.take()
	if put.Code != http.StatusOK {
		t.Errorf("the editor's save of an imported Node Exporter Full = %d %.200s", put.Code, put.Body.String())
	}
	patch := hs.do(writer, http.MethodPatch, "/"+id, map[string]any{"version": e.Dashboard.Metadata.Version + 1,
		"operations": []map[string]any{{"op": "replace", "path": "/metadata/title", "value": "Node Exporter Full (patched)"}}})
	hs.rows.take()
	if patch.Code != http.StatusOK {
		t.Errorf("a one-operation patch of an imported Node Exporter Full = %d %.200s", patch.Code, patch.Body.String())
	}
}
