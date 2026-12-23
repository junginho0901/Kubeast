package api

import (
	"encoding/json"
	"net/http"
	"runtime"
	"strings"
	"testing"
)

// A preview and an import of a small file whose constant would fill to tens of MB answer 413 and store nothing.
func TestAFileThatFillsPastTheStoredSizeIsRefused(t *testing.T) {
	hs := newHarness(t)
	file := map[string]any{"title": "x", "schemaVersion": 39,
		"__inputs": []any{map[string]any{"type": "constant", "name": "A", "value": strings.Repeat("\U0001F600", 1000)}},
		"panels":   []any{map[string]any{"type": "text", "id": 1, "title": strings.Repeat("${A}", 15000)}}}
	body := map[string]any{"grafana": file, "cluster": "c1"}
	rec := hs.do(reader, http.MethodPost, "/import/preview", body)
	if rec.Code != http.StatusRequestEntityTooLarge || rec.Body.Len() > 4<<10 || !strings.Contains(rec.Body.String(), "constant inputs") {
		t.Fatalf("preview = %d %.300s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(writer, http.MethodPost, "/import", body); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("import = %d %.300s", rec.Code, rec.Body.String())
	}
}

type checkAnswer struct {
	Valid    bool `json:"valid"`
	Problems []struct {
		Path    string `json:"path"`
		Message string `json:"message"`
	} `json:"problems"`
}

// manyEmptyQueries is n queries with nothing in them: two problems each.
func manyEmptyQueries(n int) []any {
	out := make([]any, n)
	for i := range out {
		out[i] = map[string]any{}
	}
	return out
}

func withPanel(t *testing.T, name string, panel any) map[string]any {
	t.Helper()
	raw, _ := json.Marshal(doc("long-name"))
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	m["spec"].(map[string]any)["panels"].(map[string]any)[name] = panel
	return m
}

// The check of a document copies a very long panel name into no problem whole, names at most 100 of them and says how
// many more there are.
func TestTheCheckOfALongPanelNameIsBounded(t *testing.T) {
	hs := newHarness(t)
	panel := map[string]any{"kind": "timeseries", "title": "t", "queries": manyEmptyQueries(100)}
	rec := hs.do(reader, http.MethodPost, "/validate", withPanel(t, strings.Repeat("n", 30000), panel))
	var got checkAnswer
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || got.Valid {
		t.Fatalf("validate = %d %.300s", rec.Code, rec.Body.String())
	}
	t.Logf("validate: %d problems, %d bytes", len(got.Problems), rec.Body.Len())
	if rec.Body.Len() > 64<<10 || len(got.Problems) > 101 {
		t.Fatalf("%d problems in %d bytes", len(got.Problems), rec.Body.Len())
	}
	found := false
	for _, p := range got.Problems {
		found = found || strings.Contains(p.Message, "more problems are not listed")
	}
	if !found {
		t.Error("no problem says how many more there are")
	}
}

// The most queries a body of the check's cap holds, all empty, allocate in proportion to the body: the figure a test
// of a smaller body gives for the 1 MiB one.
func TestTheCheckOfManyEmptyQueriesAllocatesInProportion(t *testing.T) {
	hs := newHarness(t)
	var first uint64
	for _, n := range []int{16 << 10, 64 << 10} {
		body, err := json.Marshal(withPanel(t, "p", map[string]any{"kind": "timeseries", "queries": manyEmptyQueries(n / 3)}))
		if err != nil {
			t.Fatal(err)
		}
		var a, b runtime.MemStats
		runtime.GC()
		runtime.ReadMemStats(&a)
		rec := hs.do(reader, http.MethodPost, "/validate", string(body))
		runtime.ReadMemStats(&b)
		per := (b.TotalAlloc - a.TotalAlloc) / uint64(len(body))
		t.Logf("a body of %d bytes: %d bytes allocated, %d for each byte of the body, answer %d bytes", len(body), b.TotalAlloc-a.TotalAlloc, per, rec.Body.Len())
		if rec.Code != http.StatusOK || rec.Body.Len() > 64<<10 {
			t.Fatalf("validate = %d, %d bytes", rec.Code, rec.Body.Len())
		}
		if first == 0 {
			first = per
		} else if per > 2*first {
			t.Errorf("%d bytes allocated for each byte, %d for a smaller body", per, first)
		}
	}
}
