package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// valuePanel is a text panel of about 2n values (an object and a comma each).
func valuePanel(n int) model.Panel {
	return model.Panel{Title: "v", Kind: "text", Options: json.RawMessage(`{"x":[` + strings.Repeat("{},", n-1) + `{}]}`)}
}

// linkedValues is a dashboard that links six library panels, each then grown to 30 000 values.
func linkedValues(hs *harness) (envelope, []string) {
	hs.t.Helper()
	d := doc("web")
	var libs []libraryEnvelope
	var keys []string
	for i := range 6 {
		key := fmt.Sprintf("l%d", i)
		l := hs.createLibrary(writer, key, "private", valuePanel(1))
		d.Spec.Panels[key] = model.Panel{Kind: "text", Library: &model.LibraryRef{ID: l.ID}}
		d.Spec.Layout.Items = append(d.Spec.Layout.Items, model.LayoutItem{Panel: key, Y: 8 * (i + 1), W: 12, H: 8})
		libs, keys = append(libs, l), append(keys, key)
	}
	c := hs.create(writer, d, "private")
	for i, l := range libs {
		rec := hs.do(writer, http.MethodPut, "/library-panels/"+l.ID, map[string]any{"name": keys[i], "cluster": "c1",
			"visibility": "private", "panel": valuePanel(15_000), "version": l.Version})
		if rec.Code != http.StatusOK {
			hs.t.Fatalf("grow = %d %.200s", rec.Code, rec.Body.String())
		}
	}
	hs.rows.take()
	return c, keys
}

// A read fills in library panels only while the dashboard and they hold 100 000 values together.
func TestAReadFillsInNoMoreValuesThanABodyMayHold(t *testing.T) {
	hs := newHarness(t)
	c, keys := linkedValues(hs)
	id := c.Dashboard.Metadata.ID
	rec := hs.do(writer, http.MethodGet, "/"+id, nil)
	if got := jsonValues(rec.Body.Bytes()); got > maxBodyValues+1_000 {
		t.Fatalf("the read answers %d values", got)
	}
	var got envelope
	_ = json.Unmarshal(rec.Body.Bytes(), &got)
	for i, k := range keys {
		if large := got.Dashboard.Spec.Panels[k].Library.TooLarge; large != (i >= 3) {
			t.Errorf("panel %s tooLarge = %v", k, large)
		}
	}
	out := hs.do(writer, http.MethodGet, "/"+id+"/export", nil)
	if n := strings.Count(out.Body.String(), "past what a read fills in"); out.Code != http.StatusOK || n != 3 {
		t.Fatalf("export = %d with %d panels past the read", out.Code, n)
	}

	// the links still save as they are, and no further one is added
	doc := linkForm(&got.Dashboard)
	doc.Metadata.Title = "renamed"
	rec = hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": doc, "visibility": "private"})
	if rec.Code != http.StatusOK {
		t.Fatalf("save of links = %d %.200s", rec.Code, rec.Body.String())
	}
	extra := hs.createLibrary(writer, "extra", "private", valuePanel(10_000))
	doc.Metadata.Version++
	doc.Spec.Panels["x"] = model.Panel{Kind: "text", Library: &model.LibraryRef{ID: extra.ID}}
	doc.Spec.Layout.Items = append(doc.Spec.Layout.Items, model.LayoutItem{Panel: "x", Y: 100, W: 12, H: 8})
	rec = hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": doc, "visibility": "private"})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "JSON values together") {
		t.Fatalf("one more link = %d %.200s", rec.Code, rec.Body.String())
	}
}

// What the read filled in does not count against a patch, which saves it as links; what it saves does.
func TestAPatchIsBoundedByWhatItSavesNotByTheFilledPanels(t *testing.T) {
	hs := newHarness(t)
	c, _ := linkedValues(hs)
	id := c.Dashboard.Metadata.ID
	add := func(version, n int, more ...string) int {
		p, _ := json.Marshal(valuePanel(n))
		ops := append([]string{`{"op":"add","path":"/spec/panels/own","value":` + string(p) + `}`,
			`{"op":"add","path":"/spec/layout/items/-","value":{"panel":"own","x":0,"y":100,"w":12,"h":8}}`}, more...)
		return hs.do(writer, http.MethodPatch, "/"+id,
			fmt.Sprintf(`{"version":%d,"operations":[%s],"message":"m"}`, version, strings.Join(ops, ","))).Code
	}
	v := c.Dashboard.Metadata.Version
	if code := add(v, 30_000, `{"op":"copy","from":"/spec/panels/own","path":"/spec/panels/two"}`,
		`{"op":"add","path":"/spec/layout/items/-","value":{"panel":"two","x":0,"y":200,"w":12,"h":8}}`); code != http.StatusRequestEntityTooLarge {
		t.Errorf("a patch that saves 120 000 values = %d", code)
	}
	if code := add(v, 10_000); code != http.StatusOK {
		t.Errorf("a patch that adds 20 000 values beside 90 000 filled in = %d", code)
	}
}

// An export takes one of the places before it reads anything.
func TestAnExportTakesAPlace(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "private").Dashboard.Metadata.ID
	wait := valuesWait
	valuesWait = 100 * time.Millisecond
	defer func() { valuesWait = wait }()
	if !heavyPlaces.TryAcquire(maxHeavyAtOnce) {
		t.Fatal("a request kept its place")
	}
	defer heavyPlaces.Release(maxHeavyAtOnce)
	if rec := hs.do(writer, http.MethodGet, "/"+id+"/export", nil); rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("export with no place left = %d", rec.Code)
	}
}

// A restore brings back links past the bound; the read leaves them tooLarge. A patch may not unlink such a panel into
// an empty one.
func TestARestoreBringsBackLinksPastTheBoundAndAPatchKeepsTheirContent(t *testing.T) {
	hs := newHarness(t)
	c, keys := linkedValues(hs)
	id := c.Dashboard.Metadata.ID
	patch := func(version int, op string) int {
		return hs.do(writer, http.MethodPatch, "/"+id, fmt.Sprintf(`{"version":%d,"operations":[%s],"message":"m"}`, version, op)).Code
	}
	v := c.Dashboard.Metadata.Version
	if code := patch(v, `{"op":"remove","path":"/spec/panels/l5/libraryPanel"}`); code != http.StatusBadRequest {
		t.Errorf("unlinking a tooLarge panel alone = %d", code)
	}
	if code := patch(v, `{"op":"remove","path":"/spec/panels/l5/libraryPanel"},{"op":"add","path":"/spec/panels/l5/title","value":"mine"}`); code != http.StatusBadRequest {
		t.Errorf("unlinking a tooLarge panel into a title alone = %d", code)
	}
	if code := patch(v, `{"op":"remove","path":"/spec/panels/l5/libraryPanel"},{"op":"replace","path":"/spec/panels/l5/kind","value":"stat"}`); code != http.StatusBadRequest {
		t.Errorf("unlinking a tooLarge panel into an empty one of another kind = %d", code)
	}
	if code := patch(v, `{"op":"remove","path":"/spec/panels/l5"},{"op":"remove","path":"/spec/layout/items/`+fmt.Sprint(len(c.Dashboard.Spec.Layout.Items)-1)+`"}`); code != http.StatusOK {
		t.Fatalf("removing a tooLarge panel = %d", code)
	}
	rec := hs.do(writer, http.MethodPost, "/"+id+"/versions/1/restore", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("restore = %d %.300s", rec.Code, rec.Body.String())
	}
	if ref := hs.get(writer, id).Dashboard.Spec.Panels[keys[5]].Library; ref == nil || !ref.TooLarge {
		t.Errorf("after the restore %+v", ref)
	}
}

// What a save takes, a read fills in: the save counts the dashboard with its id and version, as the read does.
func TestASaveAtTheBoundIsReadWhole(t *testing.T) {
	hs := newHarness(t)
	l := hs.createLibrary(writer, "half", "private", valuePanel(45_000))
	taken, refused := 0, 0
	for n := 9_900; n <= 10_000; n++ {
		d := doc(fmt.Sprintf("edge-%d", n))
		d.Spec.Panels["own"] = model.Panel{Kind: "text", Options: json.RawMessage(`{"x":[` + strings.Repeat("0,", n-1) + `0]}`)}
		d.Spec.Panels["lib"] = model.Panel{Kind: "text", Library: &model.LibraryRef{ID: l.ID}}
		d.Spec.Layout.Items = append(d.Spec.Layout.Items, model.LayoutItem{Panel: "own", Y: 8, W: 12, H: 8}, model.LayoutItem{Panel: "lib", Y: 16, W: 12, H: 8})
		rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": d, "visibility": "private"})
		if rec.Code != http.StatusCreated {
			refused++
			continue
		}
		taken++
		var e envelope
		_ = json.Unmarshal(rec.Body.Bytes(), &e)
		if ref := hs.get(writer, e.Dashboard.Metadata.ID).Dashboard.Spec.Panels["lib"].Library; ref.TooLarge {
			t.Fatalf("saved with %d values of its own and read without the library panel", n)
		}
	}
	if taken == 0 || refused == 0 {
		t.Fatalf("the sweep does not cross the bound: %d taken, %d refused", taken, refused)
	}
}
