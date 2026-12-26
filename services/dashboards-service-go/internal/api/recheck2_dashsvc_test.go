package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// Comparing a panel does not write out a number of a large exponent.
func TestComparingANumberOfALargeExponentKeepsItsText(t *testing.T) {
	text := `[` + strings.Repeat("1e999,", 9999) + `1e999]`
	got := contentOf(model.Panel{Kind: "timeseries", Options: json.RawMessage(`{"v":` + text + `}`)})
	if len(got) > 2*len(text) {
		t.Fatalf("%d bytes in, %d compared", len(text), len(got))
	}
}

// docWith is a create's body whose one panel holds number in its options.
func docWith(t *testing.T, number string) string {
	t.Helper()
	d := doc("web")
	p := d.Spec.Panels["req-rate"]
	p.Options = json.RawMessage(`{"v":"NUMBER"}`)
	d.Spec.Panels["req-rate"] = p
	b, err := json.Marshal(map[string]any{"dashboard": d, "visibility": "private"})
	if err != nil {
		t.Fatal(err)
	}
	return strings.Replace(string(b), `"NUMBER"`, number, 1)
}

// A number no 64-bit float holds is a 400 on every way in, and stores nothing.
func TestANumberPastAFloatIsRefusedOnEveryWayIn(t *testing.T) {
	hs := newHarness(t)
	made := hs.create(writer, doc("made"), "private").Dashboard
	grafanaFile := `{"title":"n","schemaVersion":39,"panels":[{"id":1,"type":"text","title":"t","gridPos":{"x":0,"y":0,"w":12,"h":4},"options":{"v":NUMBER}}]}`
	for _, number := range []string{"1e131071", "1e309", "-1e400", "1e-20000", "0e999999999", "2e-400"} {
		file := strings.Replace(grafanaFile, "NUMBER", number, 1)
		for _, c := range []struct{ method, path, body string }{
			{http.MethodPost, "/", docWith(t, number)},
			{http.MethodPut, "/" + made.Metadata.ID, docWith(t, number)},
			{http.MethodPatch, "/" + made.Metadata.ID, `{"version":1,"operations":[{"op":"add","path":"/spec/panels/req-rate/options","value":{"v":` + number + `}}]}`},
			{http.MethodPost, "/validate", `{"spec":{"variables":[` + number + `]}}`},
			{http.MethodPost, "/import", `{"grafana":` + file + `,"cluster":"c1"}`},
			{http.MethodPost, "/import/preview", `{"grafana":` + file + `,"cluster":"c1"}`},
			{http.MethodPost, "/library-panels", `{"name":"n","cluster":"c1","visibility":"shared","panel":{"kind":"timeseries","options":{"v":` + number + `}}}`},
		} {
			rec := hs.do(writer, c.method, c.path, c.body)
			if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "range of a 64-bit float") {
				t.Errorf("%s %s with %s = %d %.200s", c.method, c.path, number, rec.Code, rec.Body.String())
			}
		}
	}
	for _, number := range []string{"1e308", "-1.7e308", "5e-324", "0e5", "1e+100", "9007199254740993"} {
		if rec := hs.do(writer, http.MethodPost, "/validate", `{"spec":{"variables":[`+number+`]}}`); rec.Code != http.StatusOK {
			t.Errorf("%s = %d %.200s", number, rec.Code, rec.Body.String())
		}
	}
}

// A number with an exponent counts for the digits it is written out as, against what a dashboard and a library panel
// may hold.
func TestAnExponentCountsAsItIsWrittenOut(t *testing.T) {
	hs := newHarness(t)
	many := `[` + strings.Repeat("1e308,", 3999) + `1e308]` // 24 KB sent, 1.2 MB written out
	if rec := hs.do(writer, http.MethodPost, "/", docWith(t, many)); rec.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("create = %d %.200s", rec.Code, rec.Body.String())
	}
	some := `[` + strings.Repeat("1e308,", 1999) + `1e308]` // 600 KB written out, past a library panel's 512 KiB
	rec := hs.do(writer, http.MethodPost, "/library-panels", `{"name":"n","cluster":"c1","visibility":"shared","panel":{"kind":"timeseries","options":{"v":`+some+`}}}`)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "a library panel may hold") {
		t.Errorf("library panel = %d %.200s", rec.Code, rec.Body.String())
	}
}

// A version stored with such a number, as the database writes it out, is not restored.
func TestAStoredNumberPastAFloatIsNotRestored(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "private").Dashboard.Metadata.ID
	old := hs.store.versions[id][1]
	p := old.Spec.Panels["req-rate"]
	p.Options = json.RawMessage(`{"v":1` + strings.Repeat("0", 1000) + `}`)
	old.Spec.Panels = map[string]model.Panel{"req-rate": p}
	hs.store.versions[id][1] = old
	rec := hs.do(writer, http.MethodPost, "/"+id+"/versions/1/restore", nil)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "range of a 64-bit float") {
		t.Fatalf("restore = %d %.200s", rec.Code, rec.Body.String())
	}
}

// The handler of a body past the server's cap is handed the failure and none of what was read, so it decodes nothing
// whose values were not counted.
func TestABodyPastTheCapIsNotDecoded(t *testing.T) {
	var got []byte
	var err error
	h := http.MaxBytesHandler(boundedValues(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		got, err = io.ReadAll(r.Body)
	})), 1<<20)
	body := `{"v":[` + strings.Repeat("0,", 1<<19) + `0]}`
	h.ServeHTTP(httptest.NewRecorder(), newRequest(context.Background(), reader, http.MethodPost, "/validate", body))
	var past *http.MaxBytesError
	if len(got) != 0 || !errors.As(err, &past) {
		t.Fatalf("the handler read %d bytes, %v", len(got), err)
	}
}

type readRecorder struct {
	r     io.Reader
	reads int
}

func (s *readRecorder) Read(p []byte) (int, error) { s.reads++; return s.r.Read(p) }

// With the places taken, a large body is not read and the routes on a whole dashboard wait, then answer 503; a small
// body is still served. With the value turns taken, a small body waits too.
func TestTheTurnsBindWhatIsReadAndDecoded(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "private").Dashboard.Metadata.ID
	wait := valuesWait
	valuesWait = 20 * time.Millisecond
	defer func() { valuesWait = wait }()
	do := func(p auth.TokenPayload, method, path, body string) (*httptest.ResponseRecorder, int) {
		req := newRequest(context.Background(), p, method, path, body)
		seen := &readRecorder{r: strings.NewReader(body)}
		req.Body = io.NopCloser(seen)
		return serve(hs, req), seen.reads
	}
	large := `{"description":"` + strings.Repeat("d", smallBody) + `"}`
	refused := func(what string, p auth.TokenPayload, method, path, body string) {
		t.Helper()
		rec, reads := do(p, method, path, body)
		if rec.Code != http.StatusServiceUnavailable || rec.Header().Get("Retry-After") == "" || reads != 0 && len(body) > smallBody {
			t.Errorf("%s = %d after %d reads %.200s", what, rec.Code, reads, rec.Body.String())
		}
	}

	if !heavyPlaces.TryAcquire(maxHeavyAtOnce) {
		t.Fatal("a request kept its place")
	}
	refused("large body", reader, http.MethodPost, "/validate", large)
	refused("export", writer, http.MethodGet, "/"+id+"/export", "")
	refused("patch", writer, http.MethodPatch, "/"+id, `{"version":1,"operations":[]}`)
	refused("restore", writer, http.MethodPost, "/"+id+"/versions/1/restore", "")
	if rec, _ := do(reader, http.MethodPost, "/validate", `{}`); rec.Code != http.StatusOK {
		t.Errorf("small body = %d", rec.Code)
	}
	heavyPlaces.Release(maxHeavyAtOnce)

	if !storedTurns.TryAcquire(maxValuesAtOnce) {
		t.Fatal("a request kept its stored turn")
	}
	for what, c := range map[string]struct{ method, path, body string }{
		"export":  {http.MethodGet, "/" + id + "/export", ""},
		"patch":   {http.MethodPatch, "/" + id, `{"version":1,"operations":[{"op":"replace","path":"/metadata/title","value":"t"}]}`},
		"restore": {http.MethodPost, "/" + id + "/versions/1/restore", ""},
	} {
		if rec, _ := do(writer, c.method, c.path, c.body); rec.Code != http.StatusServiceUnavailable {
			t.Errorf("%s with no stored turn = %d %.200s", what, rec.Code, rec.Body.String())
		}
	}
	storedTurns.Release(maxValuesAtOnce)

	if !valueTurns.TryAcquire(maxValuesAtOnce) {
		t.Fatal("a request kept its value turn")
	}
	if rec, _ := do(reader, http.MethodPost, "/validate", `{}`); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("small body with no value turn = %d", rec.Code)
	}
	valueTurns.Release(maxValuesAtOnce)
	if rec, _ := do(writer, http.MethodGet, "/"+id+"/export", ""); rec.Code != http.StatusOK {
		t.Errorf("export with the places free = %d %.200s", rec.Code, rec.Body.String())
	}
}

// A file of grafana.com is held to the values and the numbers of a body.
func TestAFileOfGrafanaComIsBoundedAsABody(t *testing.T) {
	for _, c := range []struct {
		raw  string
		code int
	}{
		{`{"title":"n","x":[` + strings.Repeat("0,", maxBodyValues) + `0]}`, http.StatusRequestEntityTooLarge},
		{`{"title":"n","x":1e999}`, http.StatusBadRequest},
	} {
		hs := harnessWith(t, &fakeGrafanaCom{raw: c.raw})
		rec := hs.do(writer, http.MethodPost, "/import/grafana-com", map[string]any{"gnet_id": 1, "cluster": "c1"})
		if rec.Code != c.code {
			t.Errorf("import = %d %.200s", rec.Code, rec.Body.String())
		}
	}
}

// An import that could not be saved back for its values is refused.
func TestAnImportPastTheValuesASaveHoldsIsRefused(t *testing.T) {
	// the panel's options are kept twice, in the panel and in the file kept as the source
	panel := `{"id":1,"type":"stat","title":"p","gridPos":{"x":0,"y":0,"w":12,"h":4},"options":{"v":[` + strings.Repeat("0,", 60_000) + `0]}}`
	hs := newHarness(t)
	rec := hs.do(writer, http.MethodPost, "/import", `{"cluster":"c1","grafana":{"title":"many","schemaVersion":39,"panels":[`+panel+`]}}`)
	if rec.Code != http.StatusRequestEntityTooLarge || !strings.Contains(rec.Body.String(), "JSON values as a save sends it back") {
		t.Fatalf("import = %d %.300s", rec.Code, rec.Body.String())
	}
}

// A library panel is measured and compared once however many panels link it.
func TestManyLinksToOneLibraryPanelMeasureItOnce(t *testing.T) {
	hs := newHarness(t)
	big := libPanel("up")
	big.Options = json.RawMessage(`{"v":[` + strings.Repeat("1,", 50<<10) + `1]}`)
	lib := hs.createLibrary(writer, "big", "private", big)
	d := doc("web")
	d.Spec.Panels = map[string]model.Panel{}
	d.Spec.Layout.Items = nil
	for i := range 100 {
		k := fmt.Sprintf("p%03d", i)
		d.Spec.Panels[k] = model.Panel{Kind: lib.Panel.Kind, Library: &model.LibraryRef{ID: lib.ID}}
		d.Spec.Layout.Items = append(d.Spec.Layout.Items, model.LayoutItem{Panel: k, Y: i * 8, W: 12, H: 8})
	}
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	// a kept link the caller may not read adds nothing to the sum, so the save is not refused for its size
	current := d
	_, _, _, err := hs.api.linkLibrary(context.Background(), otherWriter, d, &current, false)
	runtime.ReadMemStats(&after)
	if err != nil {
		t.Fatal(err)
	}
	if got := (after.TotalAlloc - before.TotalAlloc) >> 20; got > 200 {
		t.Fatalf("100 links to one panel allocated %d MiB", got)
	}
}
