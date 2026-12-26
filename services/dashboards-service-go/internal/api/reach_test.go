package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/importer/grafana"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The people of these tests hold cluster c1 and not c2.
var (
	reaches = auth.TokenPayload{UserID: "u-reach", Email: "reach@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.*.read", "resource.dashboard.write"}}}
	noPods  = auth.TokenPayload{UserID: "u-nopods", Email: "nopods@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.dashboard.read", "resource.dashboard.write", "resource.objects.read"}}}
)

type namedStores struct {
	*memStore
	names map[string][]store.StoreName
	err   *error
	// stale is what Get answers in place of the row: a read older than the row a write then holds.
	stale *store.Dashboard
}

func (s *namedStores) StoreNames(_ context.Context, cluster string) ([]store.StoreName, error) {
	if s.err != nil {
		return nil, *s.err
	}
	return s.names[cluster], nil
}

func (s *namedStores) Get(ctx context.Context, id string) (store.Dashboard, error) {
	if s.stale != nil && s.stale.Doc.Metadata.ID == id {
		return *s.stale, nil
	}
	return s.memStore.Get(ctx, id)
}

func reachStores(hs *harness) *namedStores {
	return &namedStores{memStore: hs.store, names: map[string][]store.StoreName{
		"c1": {{Signal: "metrics", Name: "mine"}, {Signal: "metrics", Name: "far", External: true}, {Signal: "logs", Name: "lines"}},
		"c2": {{Signal: "metrics", Name: "theirs"}},
	}}
}

func reachHarness(t *testing.T) *harness {
	t.Helper()
	return newHarnessWith(t, func(hs *harness, a *API) { a.Store = reachStores(hs) })
}

func withCluster(d model.Dashboard, current string, ext map[string]json.RawMessage) model.Dashboard {
	d.Spec.Variables = []model.Variable{{Name: "cluster", Kind: model.VarCluster, Current: json.RawMessage(current), Ext: ext}}
	return d
}

func withSource(d model.Dashboard, kind, source string) model.Dashboard {
	p := d.Spec.Panels["req-rate"]
	p.Queries = []model.Query{{RefID: "A", Store: kind, Source: source, Expr: "up"}}
	d.Spec.Panels = map[string]model.Panel{"req-rate": p}
	return d
}

// refused asserts a 400 naming path with message, and that nothing but its failure row came of it.
func refused(t *testing.T, code int, body, path, message string) {
	t.Helper()
	var got struct{ Problems []model.Problem }
	_ = json.Unmarshal([]byte(body), &got)
	if code != http.StatusBadRequest || !slices.Contains(got.Problems, model.Problem{Path: path, Message: message}) {
		t.Errorf("= %d %s, want 400 with %s: %s", code, body, path, message)
	}
}

var unreachable = []struct {
	name, path, message string
	who                 auth.TokenPayload
	make                func(name string) model.Dashboard
}{
	{"variable", "spec.variables[0].current", unreadableCluster, reaches, func(n string) model.Dashboard { return withCluster(doc(n), `{"value":"c2"}`, nil) }},
	{"variable list", "spec.variables[0].current", unreadableCluster, reaches, func(n string) model.Dashboard { return withCluster(doc(n), `{"value":["c1","c2"]}`, nil) }},
	{"another cluster's store", "spec.panels.req-rate.queries[0].source", unreadableStore, reaches, func(n string) model.Dashboard { return withSource(doc(n), "prometheus", "theirs") }},
	{"a store of another signal", "spec.panels.req-rate.queries[0].source", unreadableStore, reaches, func(n string) model.Dashboard { return withSource(doc(n), "loki", "mine") }},
	{"external metrics without pods", "spec.panels.req-rate.queries[0].source", unreadableStore, noPods, func(n string) model.Dashboard { return withSource(doc(n), "", "far") }},
	{"logs without pods", "spec.panels.req-rate.queries[0].source", unreadableStore, noPods, func(n string) model.Dashboard { return withSource(doc(n), "loki", "lines") }},
	{"install logs without pods", "spec.panels.req-rate.queries[0].source", unreadableStore, noPods, func(n string) model.Dashboard { return withSource(doc(n), "loki", "install") }},
	{"a variable's source", "spec.variables[0].source", unreadableStore, reaches, func(n string) model.Dashboard {
		d := doc(n)
		d.Spec.Variables = []model.Variable{{Name: "pod", Kind: model.VarQuery, Store: "prometheus", Source: "theirs", Query: &model.VariableQuery{Fn: "label_values", Label: "pod"}}}
		return d
	}},
	{"a section variable's source", "spec.layout.rows[0].variables[0].source", unreadableStore, reaches, func(n string) model.Dashboard {
		d := doc(n)
		d.Spec.Layout.Rows = []model.LayoutRow{{Title: "r", Y: 20, Variables: []model.Variable{{Name: "pod", Kind: model.VarQuery, Store: "prometheus", Source: "theirs", Query: &model.VariableQuery{Fn: "label_values", Label: "pod"}}}}}
		return d
	}},
}

func TestASaveOthersReadNamesOnlyWhatTheSaverReads(t *testing.T) {
	for _, c := range unreachable {
		t.Run(c.name, func(t *testing.T) {
			hs := reachHarness(t)
			// a private save is not looked at
			private := hs.create(c.who, c.make("private"), "private")
			rec := hs.do(c.who, http.MethodPost, "/", map[string]any{"dashboard": c.make("shared"), "visibility": "shared"})
			refused(t, rec.Code, rec.Body.String(), c.path, c.message)
			if row := one(t, hs.rows.take()); row.Action != ActionCreate || row.Error != errInvalid {
				t.Errorf("row = %+v", row)
			}
			// raising it to shared looks at all of it
			rec = hs.do(c.who, http.MethodPut, "/"+private.Dashboard.Metadata.ID, map[string]any{"dashboard": private.Dashboard, "visibility": "shared"})
			refused(t, rec.Code, rec.Body.String(), c.path, c.message)
			// and so does adding it to a shared one
			shared := hs.create(c.who, doc("plain"), "shared")
			d := c.make("plain")
			d.Metadata.ID, d.Metadata.Version = shared.Dashboard.Metadata.ID, shared.Dashboard.Metadata.Version
			rec = hs.do(c.who, http.MethodPut, "/"+d.Metadata.ID, map[string]any{"dashboard": d})
			refused(t, rec.Code, rec.Body.String(), c.path, c.message)
			// the administrator reads every cluster and the pods of each
			if c.message == unreadableCluster {
				hs.create(admin, c.make("admins"), "shared")
			}
		})
	}
}

func TestAPatchAndARestoreAreSavesToo(t *testing.T) {
	hs := reachHarness(t)
	e := hs.create(reaches, doc("web"), "shared")
	id := e.Dashboard.Metadata.ID
	rec := hs.do(reaches, http.MethodPatch, "/"+id, map[string]any{"version": 1, "operations": []map[string]any{
		{"op": "add", "path": "/spec/panels/req-rate/queries/0/source", "value": "theirs"}}})
	refused(t, rec.Code, rec.Body.String(), "spec.panels.req-rate.queries[0].source", unreadableStore)

	// a version kept from the private time of the dashboard holds what a shared one may not
	p := hs.create(reaches, withCluster(doc("old"), `{"value":"c2"}`, nil), "private")
	next := p.Dashboard
	next.Spec.Variables = nil
	if rec := hs.do(reaches, http.MethodPut, "/"+next.Metadata.ID, map[string]any{"dashboard": next, "visibility": "shared"}); rec.Code != http.StatusOK {
		t.Fatalf("share without the variable = %d %s", rec.Code, rec.Body.String())
	}
	rec = hs.do(reaches, http.MethodPost, "/"+next.Metadata.ID+"/versions/1/restore", nil)
	refused(t, rec.Code, rec.Body.String(), "spec.variables[0].current", unreadableCluster)
}

func TestWhatTheStoredDocumentHeldIsNotRefusedAgain(t *testing.T) {
	hs := reachHarness(t)
	e := hs.create(admin, withSource(withCluster(doc("web"), `{"value":"c2"}`, nil), "prometheus", "far"), "shared")
	d := e.Dashboard
	d.Metadata.Title = "Renamed panel set"
	rec := hs.do(noPods, http.MethodPut, "/"+d.Metadata.ID, map[string]any{"dashboard": d})
	if rec.Code != http.StatusOK {
		t.Fatalf("a save that keeps them = %d %s", rec.Code, rec.Body.String())
	}
	// at a version that is not the one read, the answer is the conflict's, whatever the document names
	d.Spec.Variables[0].Current = json.RawMessage(`{"value":"c3"}`)
	if rec := hs.do(noPods, http.MethodPut, "/"+d.Metadata.ID, map[string]any{"dashboard": d}); rec.Code != http.StatusConflict {
		t.Errorf("a stale save = %d %s, want 409", rec.Code, rec.Body.String())
	}
}

// The words for a cluster or store that is not there are those for one the saver may not read, and one who may not write
// the scope's cluster learns nothing of its stores.
func TestARefusalTellsNothingOfWhatIsThere(t *testing.T) {
	hs := reachHarness(t)
	var answers []string
	for _, d := range []model.Dashboard{withCluster(doc("a"), `{"value":"c2"}`, nil), withCluster(doc("a"), `{"value":"no-such"}`, nil)} {
		answers = append(answers, hs.do(reaches, http.MethodPost, "/", map[string]any{"dashboard": d, "visibility": "shared"}).Body.String())
	}
	for _, d := range []model.Dashboard{withSource(doc("a"), "", "far"), withSource(doc("a"), "", "no-such")} {
		answers = append(answers, hs.do(noPods, http.MethodPost, "/", map[string]any{"dashboard": d, "visibility": "shared"}).Body.String())
	}
	if answers[0] != answers[1] || answers[2] != answers[3] {
		t.Errorf("answers differ: %q", answers)
	}
	d := withSource(doc("b"), "", "theirs")
	d.Metadata.Scope.Cluster = "c2"
	for _, source := range []string{"theirs", "no-such"} {
		d = withSource(d, "", source)
		rec := hs.do(reaches, http.MethodPost, "/", map[string]any{"dashboard": d, "visibility": "shared"})
		if rec.Code != http.StatusForbidden || strings.Contains(rec.Body.String(), "store") {
			t.Errorf("on a cluster not written = %d %s", rec.Code, rec.Body.String())
		}
	}
}

func TestWhatPassesTheReachCheck(t *testing.T) {
	grafanaFile := json.RawMessage(`{"title":"From Grafana","schemaVersion":39,"templating":{"list":[{"name":"datasource","type":"datasource","query":"prometheus","current":{"text":"default","value":"default"}},{"name":"cluster","type":"query","datasource":{"type":"prometheus","uid":"x"},"query":"label_values(up, cluster)","current":{"text":"prod","value":"prod"}}]},"panels":[{"id":1,"type":"timeseries","title":"Up","gridPos":{"x":0,"y":0,"w":12,"h":8},"targets":[{"refId":"A","expr":"up"}]}]}`)
	hs := reachHarness(t)
	for _, visibility := range []string{"shared", "private"} {
		rec := hs.do(reaches, http.MethodPost, "/import", map[string]any{"grafana": grafanaFile, "cluster": "c1", "visibility": visibility, "name": "g-" + visibility})
		if rec.Code != http.StatusCreated {
			t.Fatalf("a Grafana import as %s = %d %s", visibility, rec.Code, rec.Body.String())
		}
		var e envelope
		_ = json.Unmarshal(rec.Body.Bytes(), &e)
		if got := namedClusters(e.Dashboard); len(got) != 0 {
			t.Errorf("a Grafana file's variables name %v", got)
		}
		if visibility == "private" {
			rec = hs.do(reaches, http.MethodPut, "/"+e.Dashboard.Metadata.ID, map[string]any{"dashboard": e.Dashboard, "visibility": "shared"})
			if rec.Code != http.StatusOK {
				t.Fatalf("private to shared = %d %s", rec.Code, rec.Body.String())
			}
		}
	}
	hs.create(noPods, withCluster(doc("nopods"), `{"value":["c1","$__all",""]}`, nil), "shared")
	hs.create(noPods, withSource(doc("service"), "", "mine"), "shared")
	hs.create(noPods, withSource(doc("install"), "", "install"), "shared")
	// the cluster of a "*" dashboard's reads is picked at the view
	d := withSource(doc("star"), "", "theirs")
	d.Metadata.Scope.Cluster = "*"
	hs.create(admin, d, "shared")
}

func TestATeamDashboardIsCheckedAsASharedOne(t *testing.T) {
	th := newTeamHarness(t)
	rec := th.do(infraOne, http.MethodPost, "/", map[string]any{"dashboard": withCluster(doc("web"), `{"value":"c2"}`, nil), "visibility": "team", "teams": []int{2}})
	refused(t, rec.Code, rec.Body.String(), "spec.variables[0].current", unreadableCluster)
}

func TestNamedClusters(t *testing.T) {
	d := withCluster(doc("a"), `{"value":["b","c1","b",7,"$__all",""],"text":"x"}`, nil)
	d.Spec.Variables = append(d.Spec.Variables, model.Variable{Name: "other", Kind: model.VarCustom, Current: json.RawMessage(`{"value":"no"}`)})
	if got, want := namedClusters(d), []string{"b", "c1", "7"}; !slices.Equal(got, want) {
		t.Errorf("namedClusters = %v, want %v", got, want)
	}
}

func TestASharedLibraryPanelNamesOnlyStoresTheSaverReads(t *testing.T) {
	hs := reachHarness(t)
	panel := func(source string) model.Panel {
		return withSource(doc("p"), "", source).Spec.Panels["req-rate"]
	}
	body := func(name, visibility, source string) map[string]any {
		return map[string]any{"name": name, "cluster": "c1", "visibility": visibility, "panel": panel(source)}
	}
	const path = "panel.queries[0].source"
	rec := hs.do(reaches, http.MethodPost, "/library-panels", body("shared", "shared", "theirs"))
	refused(t, rec.Code, rec.Body.String(), path, unreadableStore)
	rec = hs.do(reaches, http.MethodPost, "/library-panels", body("mine", "private", "theirs"))
	if rec.Code != http.StatusCreated {
		t.Fatalf("a private one = %d %s", rec.Code, rec.Body.String())
	}
	var made libraryEnvelope
	_ = json.Unmarshal(rec.Body.Bytes(), &made)
	up := body("mine", "shared", "theirs")
	up["version"] = made.Version
	rec = hs.do(reaches, http.MethodPut, "/library-panels/"+made.ID, up)
	refused(t, rec.Code, rec.Body.String(), path, unreadableStore)

	// what a shared one already holds stays
	rec = hs.do(admin, http.MethodPost, "/library-panels", body("admins", "shared", "far"))
	if rec.Code != http.StatusCreated {
		t.Fatalf("the owner's create = %d %s", rec.Code, rec.Body.String())
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &made)
	up = body("admins", "shared", "far")
	up["version"] = made.Version
	if rec := hs.do(admin, http.MethodPut, "/library-panels/"+made.ID, up); rec.Code != http.StatusOK {
		t.Fatalf("the owner's = %d %s", rec.Code, rec.Body.String())
	}
	up["version"] = made.Version + 1
	if rec := hs.do(noPods, http.MethodPut, "/library-panels/"+made.ID, up); rec.Code != http.StatusOK {
		t.Errorf("a save that keeps the source = %d %s", rec.Code, rec.Body.String())
	}
}

func TestAValueAScreenWouldReadAsTextIsAName(t *testing.T) {
	hs := reachHarness(t)
	for name, d := range map[string]model.Dashboard{
		"a list in a list": withCluster(doc("a"), `{"value":[["c2"]]}`, nil),
		"an object":        withCluster(doc("a"), `{"value":{"id":"c2"}}`, nil),
		"a boolean":        withCluster(doc("a"), `{"value":true}`, nil),
		"an ext of null":   withCluster(doc("a"), `{"value":"c2"}`, map[string]json.RawMessage{"clusterQuery": json.RawMessage(`null`)}),
		"an ext no text":   withCluster(doc("a"), `{"value":"c2"}`, map[string]json.RawMessage{"datasource.query": json.RawMessage(`{}`)}),
	} {
		rec := hs.do(reaches, http.MethodPost, "/", map[string]any{"dashboard": d, "visibility": "shared"})
		t.Log(name)
		refused(t, rec.Code, rec.Body.String(), "spec.variables[0].current", unreadableCluster)
	}
	hs.create(reaches, withCluster(doc("nulls"), `{"value":[null,"c1"]}`, nil), "shared")
}

// Any grant on a cluster reaches it, as the screen's list of clusters has it.
func TestAClusterWithAnyGrantMayBeNamed(t *testing.T) {
	hs := reachHarness(t)
	some := auth.TokenPayload{UserID: "u-some", Email: "some@example.com", Perms: auth.PermissionMatrix{"c1": noPods.Perms["c1"], "c2": {"resource.objects.read"}}}
	hs.create(some, withCluster(doc("web"), `{"value":"c2"}`, nil), "shared")
}

func TestEverySignalAndScopeIsHeld(t *testing.T) {
	const source = "spec.panels.req-rate.queries[0].source"
	hs := reachHarness(t)
	for i, kind := range []string{"tempo", "victorialogs"} {
		rec := hs.do(reaches, http.MethodPost, "/", map[string]any{"dashboard": withSource(doc(fmt.Sprintf("k%d", i)), kind, "no-such"), "visibility": "shared"})
		refused(t, rec.Code, rec.Body.String(), source, unreadableStore)
	}
	// a name kept for one signal is not kept for another
	e := hs.create(reaches, withSource(doc("lines"), "loki", "lines"), "shared")
	d := withSource(e.Dashboard, "prometheus", "lines")
	rec := hs.do(reaches, http.MethodPut, "/"+d.Metadata.ID, map[string]any{"dashboard": d})
	refused(t, rec.Code, rec.Body.String(), source, unreadableStore)
	// nor a store of the cluster a dashboard leaves
	e = hs.create(admin, withSource(doc("moving"), "", "mine"), "shared")
	d = e.Dashboard
	d.Metadata.Scope.Cluster = "c2"
	rec = hs.do(admin, http.MethodPut, "/"+d.Metadata.ID, map[string]any{"dashboard": d})
	refused(t, rec.Code, rec.Body.String(), source, unreadableStore)

	body := map[string]any{"name": "moving", "cluster": "c1", "visibility": "shared", "panel": withSource(doc("p"), "", "mine").Spec.Panels["req-rate"]}
	rec = hs.do(admin, http.MethodPost, "/library-panels", body)
	var made libraryEnvelope
	_ = json.Unmarshal(rec.Body.Bytes(), &made)
	body["cluster"], body["version"] = "c2", made.Version
	rec = hs.do(admin, http.MethodPut, "/library-panels/"+made.ID, body)
	refused(t, rec.Code, rec.Body.String(), "panel.queries[0].source", unreadableStore)
	// a library panel of every cluster has no cluster to look a store up on
	rec = hs.do(admin, http.MethodPost, "/library-panels", map[string]any{"name": "star", "cluster": "*", "visibility": "shared", "panel": body["panel"]})
	if rec.Code != http.StatusCreated {
		t.Errorf("a panel of every cluster = %d %s", rec.Code, rec.Body.String())
	}
}

// A save whose read is older than the row it writes is looked at whole: what that read held may be gone.
func TestAnOlderReadKeepsNothing(t *testing.T) {
	var stores *namedStores
	var lib *staleLibrary
	hs := newHarnessWith(t, func(hs *harness, a *API) {
		stores = reachStores(hs)
		lib = &staleLibrary{LibraryStore: hs.lib}
		a.Store, a.Library = stores, lib
	})
	e := hs.create(admin, withCluster(doc("web"), `{"value":"c2"}`, nil), "shared")
	old, _ := hs.store.Get(context.Background(), e.Dashboard.Metadata.ID)
	d := e.Dashboard
	d.Spec.Variables = nil
	if rec := hs.do(admin, http.MethodPut, "/"+d.Metadata.ID, map[string]any{"dashboard": d}); rec.Code != http.StatusOK {
		t.Fatalf("the second version = %d %s", rec.Code, rec.Body.String())
	}
	stores.stale = &old
	d = withCluster(d, `{"value":"c2"}`, nil)
	d.Metadata.Version = 2
	rec := hs.do(reaches, http.MethodPut, "/"+d.Metadata.ID, map[string]any{"dashboard": d})
	refused(t, rec.Code, rec.Body.String(), "spec.variables[0].current", unreadableCluster)

	panel := func(source string) model.Panel { return withSource(doc("p"), "", source).Spec.Panels["req-rate"] }
	body := map[string]any{"name": "p", "cluster": "c1", "visibility": "shared", "panel": panel("far")}
	rec = hs.do(admin, http.MethodPost, "/library-panels", body)
	var made libraryEnvelope
	_ = json.Unmarshal(rec.Body.Bytes(), &made)
	first, _ := hs.lib.LibraryGet(context.Background(), made.ID)
	body["panel"], body["version"] = panel("mine"), made.Version
	if rec := hs.do(admin, http.MethodPut, "/library-panels/"+made.ID, body); rec.Code != http.StatusOK {
		t.Fatalf("the panel's second version = %d %s", rec.Code, rec.Body.String())
	}
	lib.stale = &first
	body["panel"], body["version"] = panel("far"), made.Version+1
	rec = hs.do(noPods, http.MethodPut, "/library-panels/"+made.ID, body)
	refused(t, rec.Code, rec.Body.String(), "panel.queries[0].source", unreadableStore)
}

// A store list that cannot be read is an error, never a list with nothing in it.
func TestAStoreListThatCannotBeReadIsAnError(t *testing.T) {
	down := errors.New("the core is down")
	broken := newHarnessWith(t, func(hs *harness, a *API) {
		s := reachStores(hs)
		s.err = &down
		a.Store = s
	})
	for name, hs := range map[string]*harness{"a failed read": broken, "a store with no list": newHarness(t)} {
		rec := hs.do(admin, http.MethodPost, "/", map[string]any{"dashboard": withSource(doc("web"), "", "mine"), "visibility": "shared"})
		if rec.Code != http.StatusInternalServerError {
			t.Errorf("%s = %d %s, want 500", name, rec.Code, rec.Body.String())
		}
	}
}

func TestASaveThatWidensWhoReadsLooksAtAll(t *testing.T) {
	// a teammate who reads c2, as the owner does not
	mate := auth.TokenPayload{UserID: "u-mate", Email: "m@example.com", Perms: auth.PermissionMatrix{"c1": infraOne.Perms["c1"], "c2": {"resource.*.read"}}}
	const path = "spec.variables[0].current"
	shared := func(teams ...int) (*teamHarness, model.Dashboard) {
		th := newTeamHarness(t)
		th.store.userTeam[mate.UserID] = []int{2}
		rec := th.do(infraOne, http.MethodPost, "/", map[string]any{"dashboard": doc("web"), "visibility": "team", "teams": teams})
		var e envelope
		_ = json.Unmarshal(rec.Body.Bytes(), &e)
		d := withCluster(e.Dashboard, `{"value":"c2"}`, nil)
		rec = th.do(mate, http.MethodPut, "/"+d.Metadata.ID, map[string]any{"dashboard": d})
		if rec.Code != http.StatusOK {
			t.Fatalf("the teammate's save = %d %s", rec.Code, rec.Body.String())
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &e)
		return th, e.Dashboard
	}
	save := func(th *teamHarness, d model.Dashboard, visibility string, teams ...int) *httptest.ResponseRecorder {
		body := map[string]any{"dashboard": d, "visibility": visibility}
		if teams != nil {
			body["teams"] = teams
		}
		return th.do(infraOne, http.MethodPut, "/"+d.Metadata.ID, body)
	}

	th, d := shared(2)
	rec := save(th, d, "shared")
	refused(t, rec.Code, rec.Body.String(), path, unreadableCluster)
	rec = save(th, d, "team", 1, 2)
	refused(t, rec.Code, rec.Body.String(), path, unreadableCluster)
	rec = save(th, d, "team", 1)
	refused(t, rec.Code, rec.Body.String(), path, unreadableCluster)
	d.Metadata.Title = "Renamed"
	if rec := save(th, d, "team", 2); rec.Code != http.StatusOK {
		t.Errorf("the same teams = %d %s", rec.Code, rec.Body.String())
	}

	th, d = shared(1, 2)
	if rec := save(th, d, "team", 2); rec.Code != http.StatusOK {
		t.Errorf("fewer teams = %d %s", rec.Code, rec.Body.String())
	}
}

func TestWidens(t *testing.T) {
	for _, c := range []struct {
		from      string
		fromTeams []int
		to        string
		toTeams   []int
		want      bool
	}{
		{"private", nil, "private", nil, false},
		{"private", nil, "team", []int{1}, true},
		{"private", nil, "shared", nil, true},
		{"team", []int{1}, "shared", nil, true},
		{"team", []int{1}, "team", []int{2}, true},
		{"team", []int{1}, "team", []int{1, 2}, true},
		{"team", []int{1, 2}, "team", []int{2}, false},
		{"team", []int{1}, "private", nil, false},
		{"shared", nil, "team", []int{1}, false},
		{"shared", nil, "shared", nil, false},
	} {
		if got := widens(c.from, c.fromTeams, c.to, c.toTeams); got != c.want {
			t.Errorf("widens(%s %v, %s %v) = %v", c.from, c.fromTeams, c.to, c.toTeams, got)
		}
	}
}

// No Grafana file holds anything the check refuses: the importer writes no source, and marks every cluster variable as
// a Grafana one. The import's own check is there for the day that changes, and this test says when.
func TestAnImportNamesNoClusterAndNoStore(t *testing.T) {
	files, variables := 0, 0
	err := filepath.WalkDir(fixtures, func(path string, e fs.DirEntry, err error) error {
		if err != nil || e.IsDir() || !strings.HasSuffix(path, ".json") {
			return err
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		d, _, err := grafana.Import(raw)
		if err != nil {
			return nil // a fixture that is no dashboard
		}
		files++
		for _, va := range d.Spec.Variables {
			if va.Kind == model.VarCluster {
				variables++
			}
		}
		if names, stores := namedClusters(*d), storeRefs(d); len(names) != 0 || len(stores) != 0 {
			t.Errorf("%s names clusters %v and stores %v", path, names, stores)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if files < 50 || variables < 50 {
		t.Fatalf("read %d files and %d cluster variables", files, variables)
	}
	t.Logf("%d files, %d cluster variables", files, variables)
}
