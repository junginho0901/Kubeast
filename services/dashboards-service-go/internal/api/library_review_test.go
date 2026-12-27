package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

func panelOf(hs *harness, p auditPerson, id, key string) model.Panel {
	hs.t.Helper()
	return hs.get(p, id).Dashboard.Spec.Panels[key]
}

// A library panel its owner made private after others linked it shows to them as one that is not there.
func TestAPrivateLibraryPanelsContentDoesNotReachOtherReadersOfADashboard(t *testing.T) {
	hs := newHarness(t)
	l := hs.createLibrary(writer, "shared-cpu", "shared", libPanel("up"))
	d := hs.create(otherWriter, linkedDoc("d2", l.ID, "lp"), "shared")
	rec := hs.do(writer, http.MethodPut, "/library-panels/"+l.ID, map[string]any{"name": "shared-cpu", "cluster": "c1", "visibility": "private",
		"panel": libPanel(`secret_metric{ns="payroll"}`), "version": l.Version})
	if rec.Code != http.StatusOK {
		t.Fatalf("owner update = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(reader, http.MethodGet, "/library-panels/"+l.ID, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("reader direct read = %d, want 404", rec.Code)
	}
	for _, who := range []auditPerson{reader, otherWriter} {
		p := panelOf(hs, who, d.Dashboard.Metadata.ID, "lp")
		if len(p.Queries) != 0 || p.Title != "" || p.Library == nil || !p.Library.Missing || p.Library.Name != "" {
			t.Fatalf("%s sees %+v %+v", who.UserID, p, p.Library)
		}
	}
	// its owner still reads it through the dashboard
	if p := panelOf(hs, writer, d.Dashboard.Metadata.ID, "lp"); len(p.Queries) != 1 || p.Library.Missing {
		t.Fatalf("owner sees %+v", p)
	}
}

// A library panel of every cluster is read through a dashboard of c1 only by a person who may read it directly.
func TestALibraryPanelOfAnotherClusterIsNotReadThroughADashboard(t *testing.T) {
	hs := newHarness(t)
	rec := hs.do(admin, http.MethodPost, "/library-panels", map[string]any{"name": "all", "cluster": "*", "visibility": "shared", "panel": libPanel("all_only_metric")})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	var l libraryEnvelope
	_ = json.Unmarshal(rec.Body.Bytes(), &l)
	created := hs.create(admin, linkedDoc("dc1", l.ID, "lp"), "shared")
	direct := hs.do(reader, http.MethodGet, "/library-panels/"+l.ID, nil).Code
	p := panelOf(hs, reader, created.Dashboard.Metadata.ID, "lp")
	if (direct == http.StatusOK) != (len(p.Queries) == 1) || (direct != http.StatusOK && !p.Library.Missing) {
		t.Fatalf("direct read %d but the dashboard shows %+v", direct, p)
	}
	if direct == http.StatusOK {
		t.Skip("the reader reads cluster-wide library panels here: nothing to hide")
	}
}

// A dashboard links the library panels of its own cluster or of every cluster, not another's.
func TestADashboardLinksOnlyLibraryPanelsOfItsClusterOrEveryCluster(t *testing.T) {
	hs := newHarness(t)
	rec := hs.do(admin, http.MethodPost, "/library-panels", map[string]any{"name": "c1-only", "cluster": "c1", "visibility": "shared", "panel": libPanel("c1_only_metric")})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	var l libraryEnvelope
	_ = json.Unmarshal(rec.Body.Bytes(), &l)
	d := linkedDoc("dc2", l.ID, "lp")
	d.Metadata.Scope.Cluster = "c2"
	rec = hs.do(admin, http.MethodPost, "/", map[string]any{"dashboard": d, "visibility": "shared"})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "own cluster") {
		t.Fatalf("link of another cluster's library panel = %d %s", rec.Code, rec.Body.String())
	}
	all := hs.do(admin, http.MethodPost, "/library-panels", map[string]any{"name": "all", "cluster": "*", "visibility": "shared", "panel": libPanel("up")})
	var la libraryEnvelope
	_ = json.Unmarshal(all.Body.Bytes(), &la)
	d2 := linkedDoc("dc2b", la.ID, "lp")
	d2.Metadata.Scope.Cluster = "c2"
	hs.rows.take()
	hs.create(admin, d2, "shared")
}

func bigLibrary(hs *harness, n int) libraryEnvelope {
	big := model.Panel{Title: "notes", Kind: "text", Options: json.RawMessage(`{"content":"` + strings.Repeat("x", n) + `"}`)}
	return hs.createLibrary(writer, "big", "private", big)
}

func textLinks(l libraryEnvelope, name string, keys ...string) model.Dashboard {
	d := linkedDoc(name, l.ID, keys...)
	for _, k := range keys {
		d.Spec.Panels[k] = model.Panel{Kind: "text", Library: &model.LibraryRef{ID: l.ID}}
	}
	return d
}

// A small body must not read as tens of MB: links that would fill in more than a read's room are refused when added,
// and a read over the room leaves the later panels as their links, marked tooLarge.
func TestLinkedReadsAreBoundedAndTheLinksOverTheBoundAreRefused(t *testing.T) {
	hs := newHarness(t)
	l := bigLibrary(hs, 300_000)
	keys := []string{"l00", "l01", "l02"}
	d := hs.create(writer, textLinks(l, "amp", keys...), "private")
	// 40 links of the same 500 KB panel were a 6 KB body and a 20 MB answer
	l2 := bigLibrary2(hs, 500_000)
	many := make([]string, 40)
	for i := range many {
		many[i] = "m" + string(rune('a'+i/26)) + string(rune('a'+i%26))
	}
	rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": textLinks(l2, "amp2", many...), "visibility": "private"})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "together") {
		t.Fatalf("40 links = %d %.200s", rec.Code, rec.Body.String())
	}
	// the library panel grows after it was linked: the read stays under the bound
	up := hs.do(writer, http.MethodPut, "/library-panels/"+l.ID, map[string]any{"name": "big", "cluster": "c1", "visibility": "private",
		"panel": model.Panel{Title: "notes", Kind: "text", Options: json.RawMessage(`{"content":"` + strings.Repeat("y", 500_000) + `"}`)}, "version": l.Version})
	if up.Code != http.StatusOK {
		t.Fatalf("grow = %d %.200s", up.Code, up.Body.String())
	}
	get := hs.do(writer, http.MethodGet, "/"+d.Dashboard.Metadata.ID, nil)
	if get.Body.Len() > MaxFilledBytes+64<<10 {
		t.Fatalf("read answers %d bytes", get.Body.Len())
	}
	var got envelope
	_ = json.Unmarshal(get.Body.Bytes(), &got)
	large := 0
	for _, k := range keys {
		if got.Dashboard.Spec.Panels[k].Library.TooLarge {
			large++
		}
	}
	if large != 1 {
		t.Fatalf("%d panels tooLarge, want 1", large)
	}
	// an export says of the panel it could not fill in that its content is not in the file
	exported := hs.do(writer, http.MethodGet, "/"+d.Dashboard.Metadata.ID+"/export", nil)
	if body := exported.Body.String(); exported.Code != http.StatusOK || !strings.Contains(body, "past what a read fills in: it is written as an empty panel") {
		t.Fatalf("export with a panel over the bound = %d %.300s", exported.Code, body)
	}
}

// A panel the read left out for its size is replaced, under its name, by a panel of another kind that is whole without a
// query; unlinked into its own kind or one that reads queries it would be empty.
func TestAPanelTooLargeToReadIsReplacedByAPanelThatNeedsNoQuery(t *testing.T) {
	hs := newHarness(t)
	l := bigLibrary(hs, 300_000)
	keys := []string{"l00", "l01", "l02"}
	id := hs.create(writer, textLinks(l, "amp", keys...), "private").Dashboard.Metadata.ID
	if up := hs.do(writer, http.MethodPut, "/library-panels/"+l.ID, map[string]any{"name": "big", "cluster": "c1", "visibility": "private",
		"panel": model.Panel{Title: "notes", Kind: "text", Options: json.RawMessage(`{"content":"` + strings.Repeat("y", 500_000) + `"}`)}, "version": l.Version}); up.Code != http.StatusOK {
		t.Fatalf("grow = %d %.200s", up.Code, up.Body.String())
	}
	var large string
	for k, p := range hs.get(writer, id).Dashboard.Spec.Panels {
		if p.Library != nil && p.Library.TooLarge {
			large = k
		}
	}
	replace := func(value string) *httptest.ResponseRecorder {
		return hs.do(writer, http.MethodPatch, "/"+id, fmt.Sprintf(`{"version":%d,"operations":[{"op":"replace","path":"/spec/panels/%s","value":%s}],"message":"m"}`,
			hs.get(writer, id).Dashboard.Metadata.Version, large, value))
	}
	for _, empty := range []string{`{"kind":"stat","title":"Alerts"}`, `{"kind":"text","title":"notes"}`} {
		if rec := replace(empty); rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "tooLarge") {
			t.Fatalf("%s = %d %.300s", empty, rec.Code, rec.Body.String())
		}
	}
	// a whole save holds the same line
	for _, kind := range []string{"stat", "text"} {
		doc := hs.get(writer, id).Dashboard
		doc.Spec.Panels[large] = model.Panel{Kind: kind, Title: "x"}
		if rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": doc, "visibility": "private"}); rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "tooLarge") {
			t.Fatalf("save as empty %s = %d %.300s", kind, rec.Code, rec.Body.String())
		}
	}
	if rec := replace(`{"kind":"alertlist","title":"Alerts"}`); rec.Code != http.StatusOK {
		t.Fatalf("patch into an alert list = %d %.300s", rec.Code, rec.Body.String())
	}
}

func bigLibrary2(hs *harness, n int) libraryEnvelope {
	big := model.Panel{Title: "notes2", Kind: "text", Options: json.RawMessage(`{"content":"` + strings.Repeat("z", n) + `"}`)}
	return hs.createLibrary(writer, "big2", "private", big)
}

// A dashboard is saved as read: a linked panel that is its link alone, with its kind, is stored as the link.
func TestALinkOnlyPanelSavesAsTheLink(t *testing.T) {
	hs := newHarness(t)
	l := bigLibrary(hs, 200_000)
	d := hs.create(writer, textLinks(l, "lk", "a", "b", "c"), "private")
	read := hs.get(writer, d.Dashboard.Metadata.ID)
	doc := read.Dashboard
	doc.Metadata.Title = "renamed"
	for k, p := range doc.Spec.Panels {
		if p.Library != nil {
			doc.Spec.Panels[k] = model.Panel{Kind: p.Kind, Library: &model.LibraryRef{ID: p.Library.ID, Version: p.Library.Version}, Repeat: p.Repeat, Show: p.Show}
		}
	}
	rec := hs.do(writer, http.MethodPut, "/"+d.Dashboard.Metadata.ID, map[string]any{"dashboard": doc, "visibility": "private"})
	if rec.Code != http.StatusOK {
		t.Fatalf("save of links = %d %.200s", rec.Code, rec.Body.String())
	}
}

// The uses list names the dashboards the caller may read; another person's private dashboard is only counted.
func TestTheUsesListHidesTheTitleOfADashboardTheCallerMayNotRead(t *testing.T) {
	hs := newHarness(t)
	l := hs.createLibrary(writer, "shared-cpu", "shared", libPanel("up"))
	hs.create(otherWriter, linkedDoc("secret-plan", l.ID, "lp"), "private")
	shown := hs.create(writer, linkedDoc("open-one", l.ID, "lp"), "shared")
	rec := hs.do(writer, http.MethodGet, "/library-panels/"+l.ID+"/uses", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("uses = %d %s", rec.Code, rec.Body.String())
	}
	var got struct {
		Uses   int
		Hidden int
		Items  []struct {
			DashboardID string `json:"dashboard_id"`
			Title       string
		}
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &got)
	if got.Uses != 2 || got.Hidden != 1 || len(got.Items) != 1 || got.Items[0].DashboardID != shown.Dashboard.Metadata.ID {
		t.Fatalf("uses = %+v", got)
	}
	if strings.Contains(rec.Body.String(), "secret-plan") {
		t.Fatalf("the list names a dashboard the caller may not read: %s", rec.Body.String())
	}
}

func ownTextPanel(n int) model.Panel {
	return model.Panel{Title: "own", Kind: "text", Options: json.RawMessage(`{"content":"` + strings.Repeat("o", n) + `"}`)}
}

// A patch of a dashboard whose own panels and filled-in library panels together pass what a save may send is judged
// by the size it would be saved at (links alone), as the same change sent as a save is.
func TestPatchOfADashboardWhoseReadIsBiggerThanASaveIsJudgedByItsStoredSize(t *testing.T) {
	hs := newHarness(t)
	l := bigLibrary(hs, 300_000)
	d := textLinks(l, "p1", "a", "b", "c")
	d.Spec.Panels["own"] = ownTextPanel(200_000)
	d.Spec.Layout.Items = append(d.Spec.Layout.Items, model.LayoutItem{Panel: "own", X: 0, Y: 100, W: 12, H: 8})
	c := hs.create(writer, d, "private")
	id := c.Dashboard.Metadata.ID
	rec := hs.do(writer, http.MethodPatch, "/"+id, map[string]any{"version": c.Dashboard.Metadata.Version,
		"operations": []any{map[string]any{"op": "replace", "path": "/metadata/title", "value": "renamed"}}, "message": "m"})
	if rec.Code != http.StatusOK {
		t.Fatalf("title patch = %d %.200s", rec.Code, rec.Body.String())
	}
	if got := hs.get(writer, id).Dashboard; got.Metadata.Title != "renamed" || got.Spec.Panels["a"].Library == nil || got.Spec.Panels["a"].Library.TooLarge {
		t.Fatalf("after the patch %+v", got.Spec.Panels["a"].Library)
	}
	// a patch that makes the stored document itself too big is still refused
	rec = hs.do(writer, http.MethodPatch, "/"+id, map[string]any{"version": c.Dashboard.Metadata.Version + 1,
		"operations": []any{map[string]any{"op": "add", "path": "/spec/panels/own/description", "value": strings.Repeat("d", 900_000)}}, "message": "m"})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("a patch past a save's size = %d", rec.Code)
	}
}

// A save that adds a link is refused when the links pass the bound together, whatever the order of the panels' names.
func TestAddingALinkIsRefusedWhateverTheOrderOfTheKeys(t *testing.T) {
	hs := newHarness(t)
	l := bigLibrary(hs, 400_000)
	c := hs.create(writer, textLinks(l, "p2", "y", "z"), "private")
	for _, key := range []string{"a", "zz"} {
		read := hs.get(writer, c.Dashboard.Metadata.ID).Dashboard
		read = *linkForm(&read)
		read.Spec.Panels[key] = model.Panel{Kind: "text", Library: &model.LibraryRef{ID: l.ID}}
		read.Spec.Layout.Items = append(read.Spec.Layout.Items, model.LayoutItem{Panel: key, X: 0, Y: 200, W: 12, H: 8})
		rec := hs.do(writer, http.MethodPut, "/"+c.Dashboard.Metadata.ID, map[string]any{"dashboard": read, "visibility": "private"})
		if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "together") {
			t.Fatalf("adding %q = %d %.200s", key, rec.Code, rec.Body.String())
		}
	}
}

// A dashboard moved to another cluster keeps no link to a library panel of the cluster it left.
func TestMovingADashboardToAnotherClusterDropsNoRuleOnItsLinks(t *testing.T) {
	hs := newHarness(t)
	rec := hs.do(admin, http.MethodPost, "/library-panels", map[string]any{"name": "c1-only", "cluster": "c1", "visibility": "shared", "panel": libPanel("c1_only_metric")})
	var l libraryEnvelope
	_ = json.Unmarshal(rec.Body.Bytes(), &l)
	d := hs.create(admin, linkedDoc("dc1", l.ID, "lp"), "shared")
	read := hs.get(admin, d.Dashboard.Metadata.ID).Dashboard
	read.Metadata.Scope.Cluster = "c2"
	read = *linkForm(&read)
	put := hs.do(admin, http.MethodPut, "/"+d.Dashboard.Metadata.ID, map[string]any{"dashboard": read, "visibility": "shared"})
	if put.Code != http.StatusBadRequest || !strings.Contains(put.Body.String(), "own cluster") {
		t.Fatalf("move keeping the link = %d %.200s", put.Code, put.Body.String())
	}
}

// An import into another cluster than the library panel's keeps its own copy and says so.
func TestAnImportLinksOnlyLibraryPanelsOfItsClusterOrEveryCluster(t *testing.T) {
	hs := newHarness(t)
	raw, err := os.ReadFile("../importer/grafana/testdata/library-panels.json")
	if err != nil {
		t.Fatal(err)
	}
	if rec := hs.do(admin, http.MethodPost, "/library-panels", map[string]any{"name": "CPU by pod", "uid": "lib-cpu", "cluster": "c1", "visibility": "shared", "panel": libPanel("up")}); rec.Code != http.StatusCreated {
		t.Fatalf("create = %d", rec.Code)
	}
	linked := func(cluster string) (int, string) {
		rec := hs.do(admin, http.MethodPost, "/import", map[string]any{"grafana": json.RawMessage(raw), "cluster": cluster})
		var answer struct{ Dashboard model.Dashboard }
		_ = json.Unmarshal(rec.Body.Bytes(), &answer)
		n := 0
		for _, p := range answer.Dashboard.Spec.Panels {
			if p.Library != nil {
				n++
			}
		}
		return n, rec.Body.String()
	}
	if n, body := linked("c2"); n != 0 || !strings.Contains(body, "another cluster") {
		t.Fatalf("import into c2 linked %d: %.300s", n, body)
	}
	hs.rows.take()
	if n, body := linked("c1"); n == 0 {
		t.Fatalf("import into c1 linked none: %.300s", body)
	}
}

// An import links library panels only while they fit what a read fills in; the others keep the file's own copy.
func TestAnImportKeepsACopyOfLibraryPanelsPastWhatAReadFillsIn(t *testing.T) {
	hs := newHarness(t)
	raw, err := os.ReadFile("../importer/grafana/testdata/library-panels.json")
	if err != nil {
		t.Fatal(err)
	}
	for uid, name := range map[string]string{"lib-cpu": "CPU by pod", "lib-mem": "Memory"} {
		rec := hs.do(admin, http.MethodPost, "/library-panels", map[string]any{"name": name, "uid": uid, "cluster": "c1", "visibility": "shared", "panel": ownTextPanel(400_000)})
		if rec.Code != http.StatusCreated {
			t.Fatalf("create %s = %d %.200s", uid, rec.Code, rec.Body.String())
		}
	}
	rec := hs.do(admin, http.MethodPost, "/import", map[string]any{"grafana": json.RawMessage(raw), "cluster": "c1"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import = %d %.300s", rec.Code, rec.Body.String())
	}
	var answer struct{ Dashboard model.Dashboard }
	_ = json.Unmarshal(rec.Body.Bytes(), &answer)
	linked, bytes := 0, 0
	for _, p := range answer.Dashboard.Spec.Panels {
		if p.Library != nil {
			linked++
			bytes += 400_000
		}
	}
	if !strings.Contains(rec.Body.String(), "past what a read fills in") || linked == 0 || bytes > MaxFilledBytes {
		t.Fatalf("linked %d (%d bytes of content), report has the note: %v", linked, bytes, strings.Contains(rec.Body.String(), "past what a read fills in"))
	}
}

// A patch of a dashboard with very many links, whose read is far bigger than its stored form, is judged by its stored size.
func TestPatchOfADashboardWithVeryManyLinksIsJudgedByItsStoredSize(t *testing.T) {
	hs := newHarness(t)
	l := hs.createLibrary(writer, strings.Repeat("𝔸", 100), "private", model.Panel{Kind: "text", Title: "t"})
	keys := make([]string, 6000)
	for i := range keys {
		keys[i] = "p" + strings.Repeat("0", 5-len(itoa(i))) + itoa(i)
	}
	c := hs.create(writer, textLinks(l, "many", keys...), "private")
	rec := hs.do(writer, http.MethodPatch, "/"+c.Dashboard.Metadata.ID, map[string]any{"version": c.Dashboard.Metadata.Version,
		"operations": []any{map[string]any{"op": "replace", "path": "/metadata/title", "value": "renamed-longer-title"}}, "message": "m"})
	if rec.Code != http.StatusOK {
		t.Fatalf("title patch = %d %.200s", rec.Code, rec.Body.String())
	}
}

func itoa(i int) string {
	b, _ := json.Marshal(i)
	return string(b)
}

// What the AI's patch is written against is what it read: an unlink keeps the content, an edit of a linked panel is refused.
func TestPatchIsAppliedToTheReadDocumentNotTheStoredLink(t *testing.T) {
	hs := newHarness(t)
	l := hs.createLibrary(writer, "cpu", "shared", libPanel("rate(cpu[5m])"))
	d := hs.create(writer, linkedDoc("dp", l.ID, "lp"), "shared")
	id := d.Dashboard.Metadata.ID
	rec := hs.do(writer, http.MethodPatch, "/"+id, map[string]any{"version": d.Dashboard.Metadata.Version,
		"operations": []any{map[string]any{"op": "replace", "path": "/spec/panels/lp/title", "value": "R"}}, "message": "m"})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("title patch of a linked panel = %d %.200s", rec.Code, rec.Body.String())
	}
	before := panelOf(hs, writer, id, "lp")
	rec = hs.do(writer, http.MethodPatch, "/"+id, map[string]any{"version": d.Dashboard.Metadata.Version,
		"operations": []any{map[string]any{"op": "remove", "path": "/spec/panels/lp/libraryPanel"}}, "message": "unlink"})
	if rec.Code != http.StatusOK {
		t.Fatalf("unlink = %d %.200s", rec.Code, rec.Body.String())
	}
	after := panelOf(hs, writer, id, "lp")
	if after.Title != before.Title || len(after.Queries) != len(before.Queries) || len(after.Queries) != 1 || after.Library != nil {
		t.Fatalf("before %+v after %+v", before, after)
	}
}

// A person who was given none of a library panel's content may not save its panel unlinked and empty: a screen of an
// earlier build and the API both send that. Content of their own and removing the panel stay theirs to do.
func TestAPanelWhoseLibraryPanelWasNotReadIsNotSavedUnlinkedAndEmpty(t *testing.T) {
	hs := newHarness(t)
	l := hs.createLibrary(writer, "shared-cpu", "shared", libPanel("up"))
	d := hs.create(otherWriter, linkedDoc("d2", l.ID, "lp"), "shared")
	id := d.Dashboard.Metadata.ID
	if rec := hs.do(writer, http.MethodPut, "/library-panels/"+l.ID, map[string]any{"name": "shared-cpu", "cluster": "c1", "visibility": "private",
		"panel": libPanel("up"), "version": l.Version}); rec.Code != http.StatusOK {
		t.Fatalf("owner update = %d %s", rec.Code, rec.Body.String())
	}
	put := func(p model.Panel) int {
		now := hs.get(otherWriter, id).Dashboard
		now.Spec.Panels["lp"] = p
		return hs.do(otherWriter, http.MethodPut, "/"+id, map[string]any{"dashboard": now, "visibility": "shared"}).Code
	}
	for name, empty := range map[string]model.Panel{
		"kind alone":                      {Kind: "timeseries"},
		"another kind that reads queries": {Kind: "stat"},
		"a title":                         {Kind: "timeseries", Title: "CPU"},
		"empty options":                   {Kind: "timeseries", Options: json.RawMessage(`{"mode":"markdown","content":""}`)},
	} {
		if code := put(empty); code != http.StatusBadRequest {
			t.Errorf("%s: save = %d, want 400", name, code)
		}
	}
	rec := hs.do(otherWriter, http.MethodPatch, "/"+id, fmt.Sprintf(
		`{"version":%d,"operations":[{"op":"remove","path":"/spec/panels/lp/libraryPanel"}],"message":"m"}`, hs.get(otherWriter, id).Dashboard.Metadata.Version))
	if rec.Code != http.StatusBadRequest || strings.Contains(rec.Body.String(), "shared-cpu") {
		t.Fatalf("patch unlink = %d %s", rec.Code, rec.Body.String())
	}
	rec = hs.do(otherWriter, http.MethodPatch, "/"+id, fmt.Sprintf(
		`{"version":%d,"operations":[{"op":"replace","path":"/spec/panels/lp","value":{"kind":"stat"}}],"message":"m"}`, hs.get(otherWriter, id).Dashboard.Metadata.Version))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("patch into an empty stat = %d %s", rec.Code, rec.Body.String())
	}
	if p := panelOf(hs, writer, id, "lp"); p.Library == nil || len(p.Queries) != 1 {
		t.Fatalf("the panel is now %+v", p)
	}
	if code := put(libPanel("my_own")); code != http.StatusOK {
		t.Fatalf("unlinking with content of one's own = %d", code)
	}
}

// One who reads the library panel unlinks it as before, into an empty panel too.
func TestAReaderOfALibraryPanelStillUnlinksIt(t *testing.T) {
	hs := newHarness(t)
	l := hs.createLibrary(writer, "shared-cpu", "shared", libPanel("up"))
	d := hs.create(writer, linkedDoc("d1", l.ID, "lp"), "shared")
	now := hs.get(writer, d.Dashboard.Metadata.ID).Dashboard
	now.Spec.Panels["lp"] = model.Panel{Kind: "timeseries"}
	if rec := hs.do(writer, http.MethodPut, "/"+d.Dashboard.Metadata.ID, map[string]any{"dashboard": now, "visibility": "shared"}); rec.Code != http.StatusOK {
		t.Fatalf("save = %d %s", rec.Code, rec.Body.String())
	}
}

// The name of a removed panel may be given to the next one added (the API, a screen of an earlier build): a panel of
// another kind that needs no query and no option is saved there, not taken for the unread one unlinked.
func TestAPanelAddedUnderTheNameOfARemovedUnreadOneIsSaved(t *testing.T) {
	for _, kind := range []string{"alertlist", "text"} {
		hs := newHarness(t)
		l := hs.createLibrary(writer, "shared-cpu", "shared", libPanel("up"))
		id := hs.create(otherWriter, linkedDoc("d2", l.ID, "panel-1"), "shared").Dashboard.Metadata.ID
		if rec := hs.do(writer, http.MethodPut, "/library-panels/"+l.ID, map[string]any{"name": "shared-cpu", "cluster": "c1", "visibility": "private",
			"panel": libPanel("up"), "version": l.Version}); rec.Code != http.StatusOK {
			t.Fatalf("owner update = %d %s", rec.Code, rec.Body.String())
		}
		now := hs.get(otherWriter, id).Dashboard
		now.Spec.Panels["panel-1"] = model.Panel{Kind: kind}
		if rec := hs.do(otherWriter, http.MethodPut, "/"+id, map[string]any{"dashboard": now, "visibility": "shared"}); rec.Code != http.StatusOK {
			t.Fatalf("%s: save = %d %s", kind, rec.Code, rec.Body.String())
		}
	}
}
