package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A linked panel that names its library panel in capitals saves: the store gives ids in lower case.
func TestASaveTakesALibraryIDInCapitals(t *testing.T) {
	hs := newHarness(t)
	// ids with letters, so capitals are another spelling
	hs.api.NewID = func() string { hs.ids++; return fmt.Sprintf("abcdef00-0000-4000-8000-%012d", hs.ids) }
	lib := hs.createLibrary(writer, "cpu", "shared", libPanel("up"))
	rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": linkedDoc("web", strings.ToUpper(lib.ID), "lp"), "visibility": "shared"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
}

// What a save says of a linked library panel the writer may not read names neither it nor its size.
func TestASaveSaysNothingOfAnUnreadableLibraryPanel(t *testing.T) {
	hs := newHarness(t)
	big := libPanel("up")
	big.Description = strings.Repeat("d", 400<<10)
	secret := hs.createLibrary(writer, "secret-name", "shared", big)
	d := hs.create(writer, linkedDoc("web", secret.ID, "a"), "shared")
	id := d.Dashboard.Metadata.ID
	// then it is another person's private panel
	hs.lib.rows[secret.ID].Owner, hs.lib.rows[secret.ID].Visibility = "u-third", "private"

	moved := d.Dashboard
	moved.Metadata.Scope.Cluster = "c2"
	both := auth.TokenPayload{UserID: writer.UserID, Perms: auth.PermissionMatrix{"c1": {"resource.*.read", "resource.dashboard.write"}, "c2": {"resource.*.read", "resource.dashboard.write"}}}
	rec := hs.do(both, http.MethodPut, "/"+id, map[string]any{"dashboard": linkForm(&moved), "visibility": "shared"})
	if rec.Code != http.StatusBadRequest || strings.Contains(rec.Body.String(), "secret-name") {
		t.Fatalf("moved = %d %.300s", rec.Code, rec.Body.String())
	}

	// with the unreadable one kept, the writer's own links are bounded by their own sizes alone
	own := hs.createLibrary(otherWriter, "mine", "shared", big)
	mine := hs.get(otherWriter, id).Dashboard
	mine.Spec.Panels["b"] = model.Panel{Kind: "timeseries", Library: &model.LibraryRef{ID: own.ID}}
	mine.Spec.Panels["c"] = model.Panel{Kind: "timeseries", Library: &model.LibraryRef{ID: own.ID}}
	mine.Spec.Layout.Items = append(mine.Spec.Layout.Items, model.LayoutItem{Panel: "b", Y: 20, W: 6, H: 4}, model.LayoutItem{Panel: "c", Y: 30, W: 6, H: 4})
	rec = hs.do(otherWriter, http.MethodPut, "/"+id, map[string]any{"dashboard": linkForm(&mine), "visibility": "shared"})
	if rec.Code != http.StatusOK {
		t.Fatalf("own links beside an unreadable one = %d %.300s", rec.Code, rec.Body.String())
	}
}

// The same number written another way is the same content; another number is not.
func TestALinkedPanelsNumbersCompareByValue(t *testing.T) {
	p := func(n string) model.Panel {
		return model.Panel{Kind: "timeseries", Options: json.RawMessage(`{"v":` + n + `}`)}
	}
	for _, same := range [][2]string{{"1", "1.0"}, {"100", "1e2"}, {"0.5", "5e-1"}} {
		if contentOf(p(same[0])) != contentOf(p(same[1])) {
			t.Errorf("%s and %s differ", same[0], same[1])
		}
	}
	for _, other := range [][2]string{{"1", "1.0000000000000000000000001"}, {"9007199254740993", "9007199254740992"}, {"1", `"1"`}} {
		if contentOf(p(other[0])) == contentOf(p(other[1])) {
			t.Errorf("%s and %s are the same", other[0], other[1])
		}
	}
}

// A library panel deeper than a dashboard may nest, with a NUL below that depth, is refused as a body, not stored.
func TestADeepLibraryPanelIsRefused(t *testing.T) {
	hs := newHarness(t)
	deep := strings.Repeat(`{"a":`, 80) + `"\u0000"` + strings.Repeat("}", 80)
	body := `{"name":"deep","cluster":"c1","visibility":"shared","panel":{"kind":"timeseries","title":"t","options":` + deep + `}}`
	rec := hs.do(writer, http.MethodPost, "/library-panels", body)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "64 levels") {
		t.Fatalf("create = %d %.300s", rec.Code, rec.Body.String())
	}
}

// A role that writes a cluster's dashboards and does not read them learns nothing of a library panel from a write.
func TestAWriteWithoutReadAnswersNothingOfALibraryPanel(t *testing.T) {
	hs := newHarness(t)
	lib := hs.createLibrary(writer, "cpu", "shared", libPanel("up"))
	hs.create(writer, linkedDoc("web", lib.ID, "a"), "shared")
	writeOnly := auth.TokenPayload{UserID: "u-wo", Perms: auth.PermissionMatrix{"c1": {"resource.dashboard.write"}}}
	for method, body := range map[string]any{
		http.MethodDelete: nil,
		http.MethodPut:    map[string]any{"name": "cpu", "cluster": "c1", "visibility": "shared", "panel": libPanel("up"), "version": 1},
	} {
		rec := hs.do(writeOnly, method, "/library-panels/"+lib.ID, body)
		if rec.Code != http.StatusForbidden || strings.Contains(rec.Body.String(), "uses") {
			t.Errorf("%s = %d %s", method, rec.Code, rec.Body.String())
		}
	}
}

// The uses of a library panel list a team dashboard to its team.
func TestTheUsesListATeamDashboardForItsTeam(t *testing.T) {
	th := newTeamHarness(t)
	lib := th.createLibrary(infraOne, "cpu", "shared", libPanel("up"))
	rec := th.do(infraOne, http.MethodPost, "/", map[string]any{"dashboard": linkedDoc("web", lib.ID, "a"), "visibility": "team", "teams": []int{2}})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	for _, c := range []struct {
		who    auth.TokenPayload
		items  int
		hidden int
	}{{infraTwo, 1, 0}, {dataOne, 0, 1}} {
		rec := th.do(c.who, http.MethodGet, "/library-panels/"+lib.ID+"/uses", nil)
		var got struct {
			Items  []any `json:"items"`
			Hidden int   `json:"hidden"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &got)
		if rec.Code != http.StatusOK || len(got.Items) != c.items || got.Hidden != c.hidden {
			t.Errorf("%s: %d %s", c.who.UserID, rec.Code, rec.Body.String())
		}
	}
}

// A team member takes a team dashboard out of a playlist: it is not kept as one they may not read.
func TestATeamMemberRemovesATeamDashboardFromAPlaylist(t *testing.T) {
	th := newTeamHarness(t)
	id := th.shareWithInfra().Dashboard.Metadata.ID
	other := th.create(infraOne, doc("other"), "shared").Dashboard.Metadata.ID
	member := auth.TokenPayload{UserID: infraTwo.UserID, Perms: auth.PermissionMatrix{"c1": {"resource.*.read", "resource.dashboard.write"}}}
	pl := th.playlist(member, map[string]any{"name": "wall", "cluster": "c1", "visibility": "shared", "dashboards": []string{id, other}})
	rec := th.do(member, http.MethodPut, "/playlists/"+pl.ID, map[string]any{"name": "wall", "cluster": "c1", "visibility": "shared", "dashboards": []string{other}, "version": pl.Version})
	var got playlistEnvelope
	_ = json.Unmarshal(rec.Body.Bytes(), &got)
	if rec.Code != http.StatusOK || got.Hidden != 0 || len(got.Items) != 1 {
		t.Fatalf("update = %d %s", rec.Code, rec.Body.String())
	}
}

// An export past what a read fills in says so of the panel, not that it may not be read.
func TestAnExportSaysALibraryPanelIsPastTheBound(t *testing.T) {
	hs := newHarness(t)
	lib := hs.createLibrary(writer, "cpu", "shared", libPanel("up"))
	id := hs.create(writer, linkedDoc("web", lib.ID, "a", "b", "c"), "shared").Dashboard.Metadata.ID
	big := libPanel("up")
	big.Description = strings.Repeat("d", 450<<10)
	rec := hs.do(writer, http.MethodPut, "/library-panels/"+lib.ID, map[string]any{"name": "cpu", "cluster": "c1", "visibility": "shared", "panel": big, "version": 1})
	if rec.Code != http.StatusOK {
		t.Fatalf("update = %d %.300s", rec.Code, rec.Body.String())
	}
	rec = hs.do(writer, http.MethodGet, "/"+id+"/export", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "past what a read fills in") {
		t.Fatalf("export = %d %.600s", rec.Code, rec.Body.String())
	}
}

// Long names are cut where a check's report names them.
func TestAReportCutsLongNames(t *testing.T) {
	long := strings.Repeat("n", 500)
	d := doc("web")
	d.Spec.Panels["req-rate"] = model.Panel{Kind: "timeseries", Options: json.RawMessage(`{"` + long + `":"\u0000"}`)}
	d.Spec.Layout.Items = []model.LayoutItem{{Panel: long, W: 12, H: 8}}
	problems := model.Validate(&d)
	var nul, layout bool
	for _, p := range problems {
		if len(p.Path)+len(p.Message) > 300 {
			t.Errorf("a problem of %d bytes: %.200s", len(p.Path)+len(p.Message), p.Path)
		}
		nul = nul || p.Message == model.NulMessage
		layout = layout || strings.HasPrefix(p.Message, "names no panel")
	}
	if !nul || !layout {
		t.Fatalf("problems = %+v", problems)
	}
}

// An undelete answers its linked panels filled in, as a read does.
func TestAnUndeleteAnswersTheLinkedPanels(t *testing.T) {
	hs := newHarness(t)
	lib := hs.createLibrary(writer, "cpu", "shared", libPanel("secret_up"))
	id := hs.create(writer, linkedDoc("web", lib.ID, "a"), "shared").Dashboard.Metadata.ID
	if rec := hs.do(writer, http.MethodDelete, "/"+id, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
	}
	rec := hs.do(writer, http.MethodPost, "/"+id+"/undelete", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "secret_up") {
		t.Fatalf("undelete = %d %s", rec.Code, rec.Body.String())
	}
}

// A body of more values than one may hold is refused before it is decoded, and requests wait their turn past the
// values all of them may hold.
func TestABodyOfTooManyValuesIsRefused(t *testing.T) {
	hs := newHarness(t)
	for _, c := range []struct{ name, element string }{{"zeros", "0"}, {"objects", "{}"}, {"nulls", "null"}} {
		body := `{"spec":{"variables":[` + strings.Repeat(c.element+",", maxBodyValues) + c.element + `]}}`
		for _, path := range []string{"/validate", "/import/preview"} {
			rec := hs.do(reader, http.MethodPost, path, body)
			if rec.Code != http.StatusRequestEntityTooLarge || !strings.Contains(rec.Body.String(), "JSON values") {
				t.Errorf("%s %s = %d %.200s", c.name, path, rec.Code, rec.Body.String())
			}
		}
	}
	if rec := hs.do(writer, http.MethodPost, "/", `{"dashboard":{"spec":{"variables":[`+strings.Repeat("0,", maxBodyValues)+`0]}}}`); rec.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("create = %d %.200s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	if got := jsonValues([]byte(`{"a,{[":"\",{","b":[1,2]}`)); got != 4 {
		t.Errorf("values = %d, want 4", got)
	}
	if !valueTurns.TryAcquire(maxValuesAtOnce) {
		t.Fatal("a request kept its turn")
	}
	defer valueTurns.Release(maxValuesAtOnce)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	req := newRequest(ctx, reader, http.MethodPost, "/validate", `{}`)
	rec := serve(hs, req)
	if rec.Code != http.StatusServiceUnavailable || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("with no turn = %d %s", rec.Code, rec.Body.String())
	}
}

func newRequest(ctx context.Context, p auth.TokenPayload, method, path, body string) *http.Request {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	return req.WithContext(context.WithValue(ctx, auth.TokenPayloadContextKey(), p))
}

func serve(hs *harness, req *http.Request) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	hs.h.ServeHTTP(rec, req)
	return rec
}

// The largest dashboard of the importer's Grafana files (node-exporter-full) imports and saves back within the values a
// body may hold.
func TestALargeRealDashboardSaves(t *testing.T) {
	raw, err := os.ReadFile("../importer/grafana/testdata/corpus/node-exporter-full/node-exporter-full.json")
	if err != nil {
		t.Fatal(err)
	}
	hs := newHarness(t)
	rec := hs.do(writer, http.MethodPost, "/import", map[string]any{"grafana": json.RawMessage(raw), "cluster": "c1"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import of %d values = %d %.300s", jsonValues(raw), rec.Code, rec.Body.String())
	}
	var made struct {
		Dashboard model.Dashboard `json:"dashboard"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &made); err != nil {
		t.Fatal(err)
	}
	body, err := json.Marshal(map[string]any{"dashboard": made.Dashboard, "visibility": "private"})
	if err != nil {
		t.Fatal(err)
	}
	rec = hs.do(writer, http.MethodPut, "/"+made.Dashboard.Metadata.ID, string(body))
	t.Logf("saved back: %d bytes, %d values", len(body), jsonValues(body))
	if rec.Code != http.StatusOK {
		t.Fatalf("save = %d %.300s", rec.Code, rec.Body.String())
	}
}
