package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

var clusterAdmin = person("u-cadmin", nil, auth.PermissionMatrix{"c1": {"*"}})

func (hs *harness) giveTo(who auth.TokenPayload, id, kind, principal, level string) *httptest.ResponseRecorder {
	hs.t.Helper()
	return hs.do(who, http.MethodPut, "/"+id+"/grants/"+kind+"/"+principal, map[string]any{"level": level})
}

func (hs *harness) gave(who auth.TokenPayload, id, kind, principal, level string) {
	hs.t.Helper()
	if rec := hs.giveTo(who, id, kind, principal, level); rec.Code != http.StatusOK {
		hs.t.Fatalf("give = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
}

func (hs *harness) rowsOf(id string) []store.Grant {
	hs.store.mu.Lock()
	defer hs.store.mu.Unlock()
	return hs.store.rows[id].Grants
}

func TestGrantsOpenADashboardAtTheLevelGiven(t *testing.T) {
	for _, c := range []struct {
		name, visibility, access, level string
		who                             auth.TokenPayload
		read, save                      int
		code                            string // the save's refusal
	}{
		{"private, view", "private", "inherit", "view", otherWriter, 200, 403, errViewOnly},
		{"private, edit", "private", "inherit", "edit", otherWriter, 200, 200, ""},
		{"private, edit, no write key", "private", "inherit", "edit", reader, 200, 403, errPermission},
		{"view only, view", "shared", "owner", "view", otherWriter, 200, 403, errViewOnly},
		{"view only, edit", "shared", "owner", "edit", otherWriter, 200, 200, ""},
		{"inherit shared, view takes nothing away", "shared", "inherit", "view", otherWriter, 200, 200, ""},
		{"private, edit, another cluster's person", "private", "inherit", "edit", elsewhere, 404, 404, errNotFound},
	} {
		t.Run(c.name, func(t *testing.T) {
			hs := newHarness(t)
			e := hs.setAccess(writer, hs.create(writer, doc("web"), c.visibility), c.access)
			id := e.Dashboard.Metadata.ID
			hs.gave(writer, id, "user", c.who.UserID, c.level)
			rec := hs.do(c.who, http.MethodGet, "/"+id, nil)
			if rec.Code != c.read {
				t.Fatalf("read = %d %s, want %d", rec.Code, rec.Body.String(), c.read)
			}
			if c.read == 200 {
				var got envelope
				_ = json.Unmarshal(rec.Body.Bytes(), &got)
				if got.CanEdit != (c.save == 200) || got.CanManage || !got.OthersRead {
					t.Errorf("can_edit %v can_manage %v others_read %v", got.CanEdit, got.CanManage, got.OthersRead)
				}
			}
			hs.rows.take()
			rec = hs.do(c.who, http.MethodPut, "/"+id, map[string]any{"dashboard": e.Dashboard})
			if rec.Code != c.save {
				t.Fatalf("save = %d %s, want %d", rec.Code, rec.Body.String(), c.save)
			}
			if c.code != "" {
				if row := one(t, hs.rows.take()); row.Error != c.code {
					t.Errorf("the save's row = %s, want %s", row.Error, c.code)
				}
			}
		})
	}
}

// A write that says what it saw is refused when the line is another by then, so a line taken back is not given again.
func TestGrantsAWriteOverAChangedLine(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "private").Dashboard.Metadata.ID
	path := "/" + id + "/grants/user/" + reader.UserID
	put := func(level string, was any) *httptest.ResponseRecorder {
		body := map[string]any{"level": level}
		if was != nil {
			body["was"] = was
		}
		return hs.do(writer, http.MethodPut, path, body)
	}
	if rec := put("view", "edit"); rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), errLineChanged) || len(hs.store.rows[id].Grants) != 0 {
		t.Fatalf("over a line that is gone = %d %s", rec.Code, rec.Body.String())
	}
	for _, c := range []struct {
		level string
		was   any
		code  int
	}{{"edit", "", 200}, {"view", "", 409}, {"view", "edit", 200}, {"edit", nil, 200}} {
		if rec := put(c.level, c.was); rec.Code != c.code {
			t.Errorf("%s over %v = %d %s, want %d", c.level, c.was, rec.Code, rec.Body.String(), c.code)
		}
	}
}

func TestGrantsRowsThatGiveNothing(t *testing.T) {
	a := &API{}
	folder := ""
	passed, later := time.Now().Add(-time.Minute), time.Now().Add(time.Hour)
	base := store.Grant{Kind: store.GrantUser, Principal: otherWriter.UserID, Origin: store.OriginShare, Level: store.LevelEdit}
	facts := func(g store.Grant) rowFacts {
		return rowFacts{Owner: writer.UserID, Visibility: store.Private, EditAccess: store.EditInherit, Cluster: "c1",
			Teams: []store.TeamRef{}, Folder: &folder, Grants: []store.Grant{g}}
	}
	for _, c := range []struct {
		name   string
		change func(*store.Grant)
		who    auth.TokenPayload
		want   level
	}{
		{"whole", func(*store.Grant) {}, otherWriter, levelEdit},
		{"view", func(g *store.Grant) { g.Level = store.LevelView }, otherWriter, levelView},
		{"not yet passed", func(g *store.Grant) { g.ExpiresAt = &later }, otherWriter, levelEdit},
		{"passed", func(g *store.Grant) { g.ExpiresAt = &passed }, otherWriter, levelNone},
		{"another's", func(*store.Grant) {}, reader, levelNone},
		{"an unknown level", func(g *store.Grant) { g.Level = "own" }, otherWriter, levelNone},
		{"an unknown origin", func(g *store.Grant) { g.Origin = "folder" }, otherWriter, levelNone},
		{"an unknown kind", func(g *store.Grant) { g.Kind = "group" }, otherWriter, levelNone},
		{"a transfer", func(g *store.Grant) { g.Origin = store.OriginTransfer }, otherWriter, levelEdit},
		{"an administrator's own, not one here", func(g *store.Grant) { g.Origin = store.OriginAdmin }, otherWriter, levelNone},
		{"an administrator's own, one here", func(g *store.Grant) { g.Origin, g.Principal = store.OriginAdmin, clusterAdmin.UserID }, clusterAdmin, levelEdit},
		{"a team row, teams not served", func(g *store.Grant) { g.Kind, g.Principal = store.GrantTeam, "1" }, otherWriter, levelNone},
		{"a token of nobody", func(g *store.Grant) { g.Principal = "" }, auth.TokenPayload{}, levelNone},
	} {
		g := base
		c.change(&g)
		if got := a.levelOf(t.Context(), c.who, facts(g)); got != c.want {
			t.Errorf("%s = %v, want %v", c.name, got, c.want)
		}
	}
	unread := facts(base)
	unread.Folder = nil
	if got := a.levelOf(t.Context(), otherWriter, unread); got != levelNone {
		t.Errorf("a grant on a row whose folder was not read = %v", got)
	}
}

func TestGrantsToATeamFollowItsPeople(t *testing.T) {
	th := newTeamHarness(t)
	id := th.create(infraOne, doc("web"), "private").Dashboard.Metadata.ID
	th.gave(infraOne, id, "team", "1", "view")
	if got := th.do(dataOne, http.MethodGet, "/"+id, nil).Code; got != 200 {
		t.Fatalf("a member of the given team reads = %d", got)
	}
	if got := th.do(noTeam, http.MethodGet, "/"+id, nil).Code; got != 404 {
		t.Errorf("a person of no team reads = %d", got)
	}
	th.store.userTeam[dataOne.UserID] = []int{2}
	if got := th.do(dataOne, http.MethodGet, "/"+id, nil).Code; got != 404 {
		t.Errorf("a person who left the team reads = %d", got)
	}
	th.store.userTeam[dataOne.UserID] = []int{1}
	th.teams.fail = true
	if got := th.do(dataOne, http.MethodGet, "/"+id, nil).Code; got != 404 {
		t.Errorf("with the teams not read = %d", got)
	}
}

func TestGrantsWhoMayGive(t *testing.T) {
	for _, c := range []struct {
		name, visibility, access string
		who                      auth.TokenPayload
		give                     int
	}{
		{"owner of a private one", "private", "inherit", writer, 200},
		{"owner of a shared one", "shared", "inherit", writer, 200},
		{"cluster administrator, shared", "shared", "inherit", clusterAdmin, 200},
		{"installation administrator, view only", "shared", "owner", admin, 200},
		{"cluster administrator, private", "private", "inherit", clusterAdmin, 404},
		{"a writer, shared", "shared", "inherit", otherWriter, 403},
		{"a writer, view only", "shared", "owner", otherWriter, 403},
		{"manage without write", "shared", "inherit", person("u-manage", nil, auth.PermissionMatrix{"c1": {kRead, kManage}}), 403},
		{"the owner without write", "shared", "inherit", person(writer.UserID, nil, auth.PermissionMatrix{"c1": {kRead}}), 403},
		{"an administrator limited to namespaces", "shared", "inherit", person("u-nsadmin", map[string][]string{"c1": {"web"}}, auth.PermissionMatrix{"c1": {"*"}}), 403},
	} {
		t.Run(c.name, func(t *testing.T) {
			hs := newHarness(t)
			e := hs.setAccess(writer, hs.create(writer, doc("web"), c.visibility), c.access)
			id := e.Dashboard.Metadata.ID
			rec := hs.giveTo(c.who, id, "user", infraTwo.UserID, "view")
			if rec.Code != c.give {
				t.Fatalf("give = %d %s, want %d", rec.Code, rec.Body.String(), c.give)
			}
			if got := len(hs.rowsOf(id)); (got == 1) != (c.give == 200) {
				t.Errorf("%d rows after %d", got, c.give)
			}
			row := one(t, hs.rows.take())
			if row.Action != ActionGrant || (row.Result == audit.ResultSuccess) != (c.give == 200) {
				t.Errorf("the row = %s %s", row.Action, row.Result)
			}
		})
	}
}

func TestGrantsAGranteeGivesNobodyAndReadsNoList(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "private").Dashboard.Metadata.ID
	hs.gave(writer, id, "user", otherWriter.UserID, "edit")
	if rec := hs.giveTo(otherWriter, id, "user", reader.UserID, "view"); rec.Code != 403 {
		t.Errorf("one given edit gives = %d", rec.Code)
	}
	if rec := hs.do(otherWriter, http.MethodDelete, "/"+id+"/grants/user/"+otherWriter.UserID, nil); rec.Code != 403 {
		t.Errorf("one given takes back = %d", rec.Code)
	}
	if rec := hs.do(otherWriter, http.MethodGet, "/"+id+"/access", nil); rec.Code != 403 {
		t.Errorf("one given reads the list = %d", rec.Code)
	}
	if rec := hs.do(reader, http.MethodGet, "/"+id+"/access", nil); rec.Code != 404 {
		t.Errorf("a stranger reads the list = %d", rec.Code)
	}
	rec := hs.do(writer, http.MethodGet, "/"+id+"/access", nil)
	var got struct {
		Owner  personEnvelope  `json:"owner"`
		Grants []grantEnvelope `json:"grants"`
	}
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &got) != nil || got.Owner.ID != writer.UserID ||
		len(got.Grants) != 1 || got.Grants[0].Principal != otherWriter.UserID || got.Grants[0].Level != "edit" || got.Grants[0].CreatedBy != writer.UserID {
		t.Fatalf("the list = %d %s", rec.Code, rec.Body.String())
	}
}

func TestGrantsWhatIsRefused(t *testing.T) {
	th := newTeamHarness(t)
	id := th.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	for _, c := range []struct {
		name, kind, principal, level string
		who                          auth.TokenPayload
	}{
		{"yourself", "user", writer.UserID, "view", writer},
		{"its owner", "user", writer.UserID, "view", clusterAdmin},
		{"nobody's id", "user", "u-none", "view", writer},
		{"no such team", "team", "99", "view", writer},
		{"a team by another spelling", "team", "01", "view", writer},
		{"an unknown kind", "group", "1", "view", writer},
		{"an unknown level", "user", reader.UserID, "own", writer},
		{"no level", "user", reader.UserID, "", writer},
	} {
		if rec := th.giveTo(c.who, id, c.kind, c.principal, c.level); rec.Code != 400 {
			t.Errorf("%s = %d %s, want 400", c.name, rec.Code, rec.Body.String())
		}
	}
	if got := th.rowsOf(id); len(got) != 0 {
		t.Fatalf("rows after the refusals: %+v", got)
	}
	th.store.rows[id].Provision = &store.Provision{Source: "git"}
	if rec := th.giveTo(admin, id, "user", reader.UserID, "view"); rec.Code != 409 || len(th.rowsOf(id)) != 0 {
		t.Errorf("a dashboard kept from files = %d %s", rec.Code, rec.Body.String())
	}
}

func TestGrantsTheMostADashboardHolds(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	for i := range store.MaxGrantsPerDashboard {
		hs.store.rows[id].Grants = append(hs.store.rows[id].Grants, store.Grant{Kind: store.GrantUser, Principal: "u-" + strings.Repeat("x", i+1),
			Origin: store.OriginShare, Level: store.LevelView})
	}
	rec := hs.giveTo(writer, id, "user", reader.UserID, "view")
	if row := one(t, hs.rows.take()); rec.Code != 409 || row.Error != errGrantLimit {
		t.Fatalf("one over = %d %s", rec.Code, row.Error)
	}
}

func TestGrantsAndPrivateLibraryVariables(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "private").Dashboard.Metadata.ID
	v := hs.createVariable(writer, "job", "c1", "private")
	hs.vars.uses[v.ID] = []store.LibraryVariableUse{{DashboardID: id}}
	rec := hs.giveTo(writer, id, "user", reader.UserID, "view")
	if rec.Code != 409 || !strings.Contains(rec.Body.String(), "job") || len(hs.rowsOf(id)) != 0 {
		t.Fatalf("with a private variable = %d %s", rec.Code, rec.Body.String())
	}
	hs.vars.rows[v.ID].Visibility = store.Shared
	hs.gave(writer, id, "user", reader.UserID, "view")
}

// A private library panel stays its owner's: the dashboard is given and saved, and the panel is missing to who was given it.
func TestGrantsAPrivateLibraryPanelIsMissingToWhoIsGiven(t *testing.T) {
	hs := newHarness(t)
	lib := hs.createLibrary(writer, "cpu", "private", libPanel("up"))
	id := hs.create(writer, linkedDoc("linked", lib.ID, "p1"), "private").Dashboard.Metadata.ID
	hs.gave(writer, id, "user", reader.UserID, "view")
	panel := hs.get(reader, id).Dashboard.Spec.Panels["p1"]
	if panel.Library == nil || !panel.Library.Missing || len(panel.Queries) != 0 {
		t.Fatalf("the panel as who was given it reads it = %+v", panel)
	}
	mine := hs.get(writer, id)
	if rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": mine.Dashboard}); rec.Code != 200 {
		t.Fatalf("a save of the given one = %d %s", rec.Code, rec.Body.String())
	}
}

func TestGrantsOnlyANewReaderHasTheDocumentChecked(t *testing.T) {
	for name, named := range map[string]struct {
		path, message string
		make          func() model.Dashboard
	}{
		"a cluster value": {"spec.variables[0].current", unreadableCluster, func() model.Dashboard { return withCluster(doc("web"), `{"value":"c2"}`, nil) }},
		"a store's name":  {"spec.panels.req-rate.queries[0].source", unreadableStore, func() model.Dashboard { return withSource(doc("web"), "prometheus", "theirs") }},
	} {
		t.Run(name, func(t *testing.T) {
			hs := reachHarness(t)
			id := hs.create(reaches, named.make(), "private").Dashboard.Metadata.ID
			rec := hs.giveTo(reaches, id, "user", reader.UserID, "view")
			refused(t, rec.Code, rec.Body.String(), named.path, named.message)
			if len(hs.rowsOf(id)) != 0 {
				t.Fatal("a refused giving wrote a row")
			}
			// one already given changes level: nobody new reads it
			hs.store.rows[id].Grants = []store.Grant{{Kind: store.GrantUser, Principal: reader.UserID, Origin: store.OriginShare, Level: store.LevelEdit}}
			hs.gave(reaches, id, "user", reader.UserID, "view")
			// a shared one is read already
			hs.store.rows[id].Visibility = store.Shared
			hs.gave(reaches, id, "user", otherWriter.UserID, "view")
		})
	}
}

func TestGrantsOfALockedDashboard(t *testing.T) {
	hs := newHarness(t)
	e := hs.create(writer, lockedDoc(doc("web"), true), "private")
	id := e.Dashboard.Metadata.ID
	hs.gave(writer, id, "user", reader.UserID, "view")
	if rec := hs.do(writer, http.MethodDelete, "/"+id+"/grants/user/"+reader.UserID, nil); rec.Code != 204 {
		t.Fatalf("take back = %d %s", rec.Code, rec.Body.String())
	}
	if got := hs.get(writer, id).Dashboard.Metadata.Version; got != e.Dashboard.Metadata.Version {
		t.Errorf("version %d, was %d", got, e.Dashboard.Metadata.Version)
	}
}

func TestGrantsTakenBackFromADashboardKeptFromFiles(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	hs.gave(writer, id, "user", reader.UserID, "view")
	hs.store.rows[id].Provision = &store.Provision{Source: "git"}
	if rec := hs.do(admin, http.MethodDelete, "/"+id+"/grants/user/"+reader.UserID, nil); rec.Code != 204 {
		t.Errorf("take back = %d %s", rec.Code, rec.Body.String())
	}
}

func TestGrantsWhatAReadSaysOfGiving(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "private").Dashboard.Metadata.ID
	if got := hs.get(writer, id); !got.CanManage || got.OthersRead {
		t.Errorf("the owner of one nobody is given: can_manage %v others_read %v", got.CanManage, got.OthersRead)
	}
	// an administrator given a private one gives it to nobody
	hs.gave(writer, id, "user", clusterAdmin.UserID, "edit")
	if got := hs.get(clusterAdmin, id); got.CanManage {
		t.Error("can_manage of a private one given to an administrator")
	}
	if rec := hs.giveTo(clusterAdmin, id, "user", reader.UserID, "view"); rec.Code != 403 {
		t.Errorf("an administrator given a private one gives = %d", rec.Code)
	}
	shared := hs.create(writer, doc("shared"), "shared").Dashboard.Metadata.ID
	if got := hs.get(clusterAdmin, shared); !got.CanManage || !got.OthersRead {
		t.Errorf("an administrator on a shared one: can_manage %v others_read %v", got.CanManage, got.OthersRead)
	}
}

func TestGrantsATeamDashboardAndTheAdministrator(t *testing.T) {
	th := newTeamHarness(t)
	e := th.shareWithInfra()
	id := e.Dashboard.Metadata.ID
	th.store.userTeam[clusterAdmin.UserID] = []int{2}
	if rec := th.giveTo(clusterAdmin, id, "user", dataOne.UserID, "view"); rec.Code != 403 {
		t.Fatalf("an administrator of the team on an inherit one = %d %s", rec.Code, rec.Body.String())
	}
	th.setAccess(infraOne, e, "owner")
	delete(th.store.userTeam, clusterAdmin.UserID)
	th.gave(clusterAdmin, id, "user", dataOne.UserID, "view")
}

func TestGrantsTheListLeavesPassedRowsOutButAnAdministrators(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "private").Dashboard.Metadata.ID
	passed := time.Now().Add(-time.Minute)
	hs.store.rows[id].Grants = []store.Grant{
		{Kind: store.GrantUser, Principal: reader.UserID, Origin: store.OriginShare, Level: store.LevelView, ExpiresAt: &passed},
		{Kind: store.GrantUser, Principal: clusterAdmin.UserID, Origin: store.OriginAdmin, Level: store.LevelView, ExpiresAt: &passed},
	}
	rec := hs.do(writer, http.MethodGet, "/"+id+"/access", nil)
	var got struct {
		Grants []grantEnvelope `json:"grants"`
	}
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &got) != nil || len(got.Grants) != 1 || got.Grants[0].Origin != store.OriginAdmin {
		t.Fatalf("the list = %d %s", rec.Code, rec.Body.String())
	}
}

func TestGrantsAChangeOfLevelSaysBoth(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "private").Dashboard.Metadata.ID
	hs.gave(writer, id, "user", reader.UserID, "edit")
	if rec := hs.giveTo(writer, id, "user", reader.UserID, "view"); rec.Code != 200 {
		t.Fatalf("lower = %d %s", rec.Code, rec.Body.String())
	}
	row := one(t, hs.rows.take())
	if field(t, row.Before, "level") != "edit" || field(t, row.After, "level") != "view" {
		t.Errorf("the row: before %s after %s", row.Before, row.After)
	}
}

// An administrator's own access makes nobody else a reader: a private variable is still linked. A share row does.
func TestGrantsAnAdministratorsRowIsNoOtherReader(t *testing.T) {
	for origin, want := range map[string]int{store.OriginAdmin: 200, store.OriginShare: 400} {
		hs := newHarness(t)
		e := hs.create(writer, doc("web"), "private")
		id := e.Dashboard.Metadata.ID
		v := hs.createVariable(writer, "job", "c1", "private")
		hs.store.rows[id].Grants = []store.Grant{{Kind: store.GrantUser, Principal: clusterAdmin.UserID, Origin: origin, Level: store.LevelView}}
		d := e.Dashboard
		d.Spec.Variables = []model.Variable{{Name: "job", Kind: model.VarQuery, Library: &model.VariableRef{ID: v.ID}}}
		if rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": d}); rec.Code != want {
			t.Errorf("with a row of origin %s = %d %s, want %d", origin, rec.Code, rec.Body.String(), want)
		}
	}
}

// givenMidSave gives the dashboard between a save's read and its write.
type givenMidSave struct {
	*memStore
	give func()
}

func (s givenMidSave) Update(ctx context.Context, id string, asked int, doc model.Dashboard, visibility, a, m string, k store.Retention, check store.Check) (store.Dashboard, error) {
	s.give()
	return s.memStore.Update(ctx, id, asked, doc, visibility, a, m, k, check)
}

func (s givenMidSave) UpdateWithTeams(ctx context.Context, id string, asked int, doc model.Dashboard, visibility, a, m string, k store.Retention, check store.Check, teams []int) (store.Dashboard, error) {
	s.give()
	return s.memStore.UpdateWithTeams(ctx, id, asked, doc, visibility, a, m, k, check, teams)
}

func (s givenMidSave) UpdateWithAccess(ctx context.Context, id string, asked int, doc model.Dashboard, visibility, access, a, m string, k store.Retention, check store.Check, teams []int, withTeams bool) (store.Dashboard, error) {
	s.give()
	return s.memStore.UpdateWithAccess(ctx, id, asked, doc, visibility, access, a, m, k, check, teams, withTeams)
}

func TestGrantsGivenWhileItIsSavedOrSavedWhileItIsGiven(t *testing.T) {
	hs := newHarness(t)
	e := hs.create(writer, doc("web"), "private")
	id := e.Dashboard.Metadata.ID
	hs.api.Store = givenMidSave{hs.store, func() {
		hs.store.mu.Lock()
		defer hs.store.mu.Unlock()
		hs.store.rows[id].Grants = []store.Grant{{Kind: store.GrantUser, Principal: reader.UserID, Origin: store.OriginShare, Level: store.LevelView}}
	}}
	rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": e.Dashboard})
	if row := one(t, hs.rows.take()); rec.Code != 409 || row.Error != errVersionConflict {
		t.Fatalf("given while saved = %d %s %s", rec.Code, row.Error, rec.Body.String())
	}
	hs.api.Store = hs.store
	// saved between the grant's check and its write
	hs.api.Grants = savedMidGrant{hs.given, func() { hs.store.rows[id].Doc.Metadata.Version++ }}
	hs.store.rows[id].Grants = nil
	rec = hs.giveTo(writer, id, "user", reader.UserID, "view")
	if row := one(t, hs.rows.take()); rec.Code != 409 || row.Error != errVersionConflict || len(hs.rowsOf(id)) != 0 {
		t.Fatalf("saved while given = %d %s %s", rec.Code, row.Error, rec.Body.String())
	}
}

type savedMidGrant struct {
	*memGrants
	save func()
}

func (s savedMidGrant) GrantPut(ctx context.Context, id string, g store.Grant, check store.Check) (*store.Grant, error) {
	s.save()
	return s.memGrants.GrantPut(ctx, id, g, check)
}

func TestGrantsListsAndTheTrash(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "private").Dashboard.Metadata.ID
	lists := func(p auth.TokenPayload, path string) bool {
		t.Helper()
		rec := hs.do(p, http.MethodGet, path, nil)
		if rec.Code != 200 {
			t.Fatalf("GET %s = %d %s", path, rec.Code, rec.Body.String())
		}
		return strings.Contains(rec.Body.String(), id)
	}
	if lists(otherWriter, "/") || lists(reader, "/") {
		t.Fatal("listed before it is given")
	}
	hs.gave(writer, id, "user", otherWriter.UserID, "edit")
	hs.gave(writer, id, "user", reader.UserID, "view")
	hs.gave(writer, id, "user", infraOne.UserID, "view")
	if !lists(otherWriter, "/") || !lists(reader, "/") || lists(elsewhere, "/") {
		t.Fatal("the list of those given")
	}
	if rec := hs.do(writer, http.MethodDelete, "/"+id, nil); rec.Code != 204 {
		t.Fatalf("delete = %d", rec.Code)
	}
	if !lists(otherWriter, "/trash") || lists(infraOne, "/trash") {
		t.Error("the trash is for those given edit")
	}
	if rec := hs.do(infraOne, http.MethodPost, "/"+id+"/undelete", nil); rec.Code == 200 {
		t.Error("one given view brings it back")
	}
	if rec := hs.do(otherWriter, http.MethodPost, "/"+id+"/undelete", nil); rec.Code != 200 {
		t.Errorf("one given edit brings it back = %d %s", rec.Code, rec.Body.String())
	}
}

func TestGrantsTakingBack(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "private").Dashboard.Metadata.ID
	path := "/" + id + "/grants/user/" + otherWriter.UserID
	if rec := hs.do(writer, http.MethodDelete, path, nil); rec.Code != 404 {
		t.Fatalf("take back what was not given = %d", rec.Code)
	}
	hs.rows.take()
	hs.gave(writer, id, "user", otherWriter.UserID, "view")
	rec := hs.do(writer, http.MethodDelete, path, nil)
	row := one(t, hs.rows.take())
	if rec.Code != 204 || row.Action != ActionRevoke || field(t, row.Before, "principal") != otherWriter.UserID || field(t, row.Before, "level") != "view" {
		t.Fatalf("take back = %d, row %s %s", rec.Code, row.Action, row.Before)
	}
	if got := hs.do(otherWriter, http.MethodGet, "/"+id, nil).Code; got != 404 {
		t.Errorf("still reads it: %d", got)
	}
	hs.store.rows[id].Grants = []store.Grant{{Kind: store.GrantUser, Principal: clusterAdmin.UserID, Origin: store.OriginAdmin, Level: store.LevelView}}
	if rec = hs.do(writer, http.MethodDelete, "/"+id+"/grants/user/"+clusterAdmin.UserID, nil); rec.Code != 403 || len(hs.rowsOf(id)) != 1 {
		t.Errorf("an administrator's own access taken as a given one = %d", rec.Code)
	}
}

// Every route of a dashboard answers one who does not see it as if it were not there.
func TestGrantsNoRouteOfAHiddenDashboardAnswers(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "private").Dashboard.Metadata.ID
	router := chi.NewRouter()
	hs.api.Routes(router, func(next http.Handler) http.Handler { return next })
	fill := strings.NewReplacer("{id}", id, "{version}", "1", "{annotation}", "00000000-0000-4000-8000-000000000099", "{kind}", "user", "{principal}", reader.UserID)
	walked := 0
	err := chi.Walk(router, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		// a star is the caller's own mark: taking it off asks nothing of the dashboard
		if !strings.HasPrefix(route, "/{id}") || method == http.MethodDelete && route == "/{id}/star" {
			return nil
		}
		walked++
		var body any
		if method != http.MethodGet && method != http.MethodDelete {
			body = "{}"
		}
		if rec := hs.do(otherWriter, method, fill.Replace(route), body); rec.Code != http.StatusNotFound {
			t.Errorf("%s %s = %d %s, want 404", method, route, rec.Code, rec.Body.String())
		}
		return nil
	})
	if err != nil || walked < 12 {
		t.Fatalf("walked %d routes: %v", walked, err)
	}
}

func TestGrantsThePeopleSearch(t *testing.T) {
	hs := newHarness(t)
	for _, c := range []struct {
		who  auth.TokenPayload
		q    string
		want int
	}{{writer, "infra", 200}, {reader, "infra", 403}, {nobody, "infra", 403}, {writer, "i", 400}, {writer, "%20%20", 400}, {writer, strings.Repeat("a", 101), 400}} {
		if got := hs.do(c.who, http.MethodGet, "/people?q="+c.q, nil); got.Code != c.want {
			t.Errorf("%s searches %q = %d, want %d", c.who.UserID, c.q, got.Code, c.want)
		}
	}
	rec := hs.do(writer, http.MethodGet, "/people?q=infra1", nil)
	var out struct {
		People []personEnvelope `json:"people"`
	}
	if json.Unmarshal(rec.Body.Bytes(), &out) != nil || len(out.People) != 1 || out.People[0].ID != infraOne.UserID {
		t.Errorf("people = %s", rec.Body.String())
	}
}
