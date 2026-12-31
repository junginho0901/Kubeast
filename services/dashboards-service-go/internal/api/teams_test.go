package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The people of the team tests: the team of each is set in teamHarness.
var (
	infraOne = auth.TokenPayload{UserID: "u-infra1", Email: "i1@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.*.read", "resource.dashboard.write"}}}
	infraTwo = auth.TokenPayload{UserID: "u-infra2", Email: "i2@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.*.read"}}}
	dataOne  = auth.TokenPayload{UserID: "u-data1", Email: "d1@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.*.read", "resource.dashboard.write"}}}
	noTeam   = auth.TokenPayload{UserID: "u-noteam", Email: "n@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.*.read"}}}
)

type teamHarness struct {
	*harness
	teams *memTeams
}

func newTeamHarness(t *testing.T) *teamHarness {
	t.Helper()
	hs := &harness{t: t, store: newMemStore(), rows: &rows{}}
	hs.lib = newMemLibrary(hs.store)
	hs.ann = newMemAnnotations(hs.store)
	th := &teamHarness{harness: hs, teams: &memTeams{ds: hs.store, have: []store.TeamRef{teamNamedBy(1), teamNamedBy(2)}}}
	hs.store.userTeam = map[string][]int{infraOne.UserID: {2}, infraTwo.UserID: {2}, dataOne.UserID: {1}}
	hs.given = newMemGrants(hs.store, nil)
	hs.folders = newMemFolders(hs.store)
	a := &API{Admin: newMemAdmin(hs.store, hs.given), Store: hs.store, Library: hs.lib, Annotations: hs.ann, Grants: hs.given, Folders: hs.folders, Teams: th.teams, Playlists: newMemPlaylists(hs.store), Audit: hs.rows, Keep: store.Retention{Keep: 50}, NewID: func() string {
		hs.ids++
		return fmt.Sprintf("00000000-0000-4000-8000-%012d", hs.ids)
	}}
	hs.bin = newMemTrash(hs.store, hs.lib)
	a.Trash, a.Marks = hs.bin, newMemMarks(hs.store)
	hs.api = a
	r := chi.NewRouter()
	a.Routes(r, func(next http.Handler) http.Handler { return next })
	hs.h = r
	return th
}

func (th *teamHarness) shareWithInfra() envelope {
	th.t.Helper()
	rec := th.do(infraOne, http.MethodPost, "/", map[string]any{"dashboard": doc("web"), "visibility": "team", "teams": []int{2}})
	if rec.Code != http.StatusCreated {
		th.t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	var e envelope
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	th.rows.take()
	return e
}

func TestATeamDashboardIsSeenByTheOwnerAndTheTeamAlone(t *testing.T) {
	th := newTeamHarness(t)
	e := th.shareWithInfra()
	id := e.Dashboard.Metadata.ID
	if e.Visibility != "team" || len(e.Teams) != 1 || e.Teams[0].Name != "infra" {
		t.Fatalf("created as %+v", e)
	}
	for _, c := range []struct {
		who  auth.TokenPayload
		want int
	}{{infraOne, 200}, {infraTwo, 200}, {dataOne, 404}, {noTeam, 404}, {otherWriter, 404}} {
		if got := th.do(c.who, http.MethodGet, "/"+id, nil).Code; got != c.want {
			t.Errorf("%s reads it: %d, want %d", c.who.UserID, got, c.want)
		}
	}
	for _, c := range []struct {
		who  auth.TokenPayload
		want int
	}{{infraOne, 1}, {infraTwo, 1}, {dataOne, 0}, {noTeam, 0}} {
		rec := th.do(c.who, http.MethodGet, "/", nil)
		var l struct{ Items []summary }
		_ = json.Unmarshal(rec.Body.Bytes(), &l)
		if rec.Code != 200 || len(l.Items) != c.want {
			t.Errorf("%s lists %d (%d), want %d", c.who.UserID, len(l.Items), rec.Code, c.want)
		}
	}
	if got := th.do(infraTwo, http.MethodGet, "/"+id+"/scope", nil).Code; got != 200 {
		t.Errorf("a team member's scope read = %d", got)
	}
	if got := th.do(dataOne, http.MethodGet, "/"+id+"/scope", nil).Code; got != 404 {
		t.Errorf("another team's scope read = %d, want 404", got)
	}
}

func TestAPersonLeavingTheTeamLosesTheDashboardAtOnce(t *testing.T) {
	th := newTeamHarness(t)
	id := th.shareWithInfra().Dashboard.Metadata.ID
	if th.do(infraTwo, http.MethodGet, "/"+id, nil).Code != 200 {
		t.Fatal("a member does not read it")
	}
	th.store.userTeam[infraTwo.UserID] = []int{1}
	if got := th.do(infraTwo, http.MethodGet, "/"+id, nil).Code; got != 404 {
		t.Fatalf("a person who left the team reads it: %d, want 404", got)
	}
}

func TestATeamThatCannotBeReadIsNoTeam(t *testing.T) {
	th := newTeamHarness(t)
	id := th.shareWithInfra().Dashboard.Metadata.ID
	th.teams.fail = true
	if got := th.do(infraTwo, http.MethodGet, "/"+id, nil).Code; got != 404 {
		t.Fatalf("read with the core down: %d, want 404", got)
	}
	if got := th.do(infraOne, http.MethodGet, "/"+id, nil).Code; got != 200 {
		t.Fatalf("the owner's read needs no team: %d", got)
	}
}

func TestAMemberWritesTheDashboardButNeverItsTeamsOrVisibility(t *testing.T) {
	th := newTeamHarness(t)
	e := th.shareWithInfra()
	id := e.Dashboard.Metadata.ID
	th.store.userTeam[infraTwo.UserID] = []int{2}
	member := auth.TokenPayload{UserID: infraTwo.UserID, Email: "i2@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.*.read", "resource.dashboard.write"}}}
	d := e.Dashboard
	d.Metadata.Title = "Changed by a member"
	rec := th.do(member, http.MethodPut, "/"+id, map[string]any{"dashboard": d})
	if rec.Code != 200 {
		t.Fatalf("a member's save = %d %s", rec.Code, rec.Body.String())
	}
	var got envelope
	_ = json.Unmarshal(rec.Body.Bytes(), &got)
	if got.Visibility != "team" || len(got.Teams) != 1 {
		t.Fatalf("a member's save changed the sharing: %+v", got)
	}
	d.Metadata.Version = got.Dashboard.Metadata.Version
	if code := th.do(member, http.MethodPut, "/"+id, map[string]any{"dashboard": d, "visibility": "team", "teams": []int{2, 1}}).Code; code != 403 {
		t.Errorf("a member widening the teams = %d, want 403", code)
	}
	if code := th.do(member, http.MethodPut, "/"+id, map[string]any{"dashboard": d, "visibility": "shared"}).Code; code != 403 {
		t.Errorf("a member making it shared = %d, want 403", code)
	}
	if code := th.do(dataOne, http.MethodPut, "/"+id, map[string]any{"dashboard": d}).Code; code != 404 {
		t.Errorf("another team's save = %d, want 404", code)
	}
	if code := th.do(dataOne, http.MethodDelete, "/"+id, nil).Code; code != 404 {
		t.Errorf("another team's delete = %d, want 404", code)
	}
}

func TestTheOwnerChangesTheTeamsAndTheDashboardFollows(t *testing.T) {
	th := newTeamHarness(t)
	e := th.shareWithInfra()
	id := e.Dashboard.Metadata.ID
	d := e.Dashboard
	rec := th.do(infraOne, http.MethodPut, "/"+id, map[string]any{"dashboard": d, "visibility": "team", "teams": []int{1}})
	if rec.Code != 200 {
		t.Fatalf("the owner's change = %d %s", rec.Code, rec.Body.String())
	}
	if th.do(infraTwo, http.MethodGet, "/"+id, nil).Code != 404 {
		t.Error("infra still reads it")
	}
	if th.do(dataOne, http.MethodGet, "/"+id, nil).Code != 200 {
		t.Error("data does not read it")
	}
	row := one(t, th.rows.take())
	after := map[string]any{}
	_ = json.Unmarshal(row.After, &after)
	if row.Action != ActionUpdate || row.Result != audit.ResultSuccess || after["visibility"] != "team" || after["teams"] == nil {
		t.Fatalf("the row = %+v after %v", row, after)
	}
	var got envelope
	_ = json.Unmarshal(rec.Body.Bytes(), &got)
	d.Metadata.Version = got.Dashboard.Metadata.Version
	if code := th.do(infraOne, http.MethodPut, "/"+id, map[string]any{"dashboard": d, "visibility": "shared"}).Code; code != 200 {
		t.Fatalf("to shared = %d", code)
	}
	if th.do(noTeam, http.MethodGet, "/"+id, nil).Code != 200 {
		t.Error("a shared one is read by anyone who reads the cluster")
	}
	if len(th.store.rows[id].Teams) != 0 {
		t.Errorf("teams left after leaving team visibility: %v", th.store.rows[id].Teams)
	}
}

func TestATeamWriteThatFailsLeavesNoSavedVersion(t *testing.T) {
	th := newTeamHarness(t)
	e := th.shareWithInfra()
	id := e.Dashboard.Metadata.ID
	th.store.teamsFail = errors.New("the teams could not be written")
	rec := th.do(infraOne, http.MethodPut, "/"+id, map[string]any{"dashboard": e.Dashboard, "visibility": "team", "teams": []int{1}})
	if rec.Code != 500 {
		t.Fatalf("a failed team write = %d, want 500", rec.Code)
	}
	if v := th.store.rows[id].Doc.Metadata.Version; v != e.Dashboard.Metadata.Version {
		t.Fatalf("a version was saved without its teams: %d", v)
	}
	if got := th.store.rows[id].Teams; len(got) != 1 || got[0].Name != "infra" {
		t.Fatalf("the teams changed: %v", got)
	}
	row := one(t, th.rows.take())
	if row.Result == audit.ResultSuccess {
		t.Fatalf("the row = %+v", row)
	}
}

func TestTeamsAreCheckedOnTheWayIn(t *testing.T) {
	th := newTeamHarness(t)
	for name, body := range map[string]map[string]any{
		"no team named":      {"dashboard": doc("a"), "visibility": "team"},
		"a team that is not": {"dashboard": doc("b"), "visibility": "team", "teams": []int{999}},
		"teams without team": {"dashboard": doc("c"), "visibility": "shared", "teams": []int{2}},
		"too many":           {"dashboard": doc("d"), "visibility": "team", "teams": manyTeams(21)},
	} {
		if code := th.do(infraOne, http.MethodPost, "/", body).Code; code != 400 {
			t.Errorf("%s = %d, want 400", name, code)
		}
	}
}

func manyTeams(n int) []int {
	out := make([]int, n)
	for i := range out {
		out[i] = 1000 + i
	}
	return out
}

func TestWithoutTeamSharingTeamIsRefusedAndTheRouteIsNone(t *testing.T) {
	hs := newHarness(t) // no Teams
	rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": doc("web"), "visibility": "team", "teams": []int{2}})
	if rec.Code != 400 {
		t.Fatalf("team without team sharing = %d, want 400", rec.Code)
	}
	if got := hs.do(writer, http.MethodGet, "/teams", nil).Code; got == 200 {
		t.Fatalf("GET /teams answered 200 with no team sharing")
	}
}

func TestTheTeamsRouteNamesTheChoicesToWritersAndTheCallersTeamsToReaders(t *testing.T) {
	th := newTeamHarness(t)
	type answer struct {
		Teams []store.TeamRef `json:"teams"`
		More  bool            `json:"more"`
		Mine  []int           `json:"mine"`
	}
	ask := func(who auth.TokenPayload, query string) (int, answer) {
		rec := th.do(who, http.MethodGet, "/teams"+query, nil)
		var got answer
		_ = json.Unmarshal(rec.Body.Bytes(), &got)
		return rec.Code, got
	}
	code, got := ask(infraOne, "")
	if code != 200 || len(got.Teams) != 2 || got.Teams[0].Name != "infra" || len(got.Mine) != 1 || got.Mine[0] != 2 {
		t.Fatalf("a writer's teams = %d %+v (the caller's own come first)", code, got)
	}
	code, got = ask(infraTwo, "") // reads only: no list to choose from, its own teams all the same
	if code != 200 || len(got.Teams) != 0 || len(got.Mine) != 1 || got.Mine[0] != 2 {
		t.Fatalf("a reader's teams = %d %+v", code, got)
	}
	th.teams.have = nil
	code, got = ask(infraOne, "")
	if code != 200 || len(got.Teams) != 0 {
		t.Fatalf("with no teams there: %d %+v", code, got)
	}
	if code, _ := ask(nobody, ""); code != 403 {
		t.Fatalf("a person with no read = %d, want 403", code)
	}
}

// The sync can make hundreds of teams: the list is searched and capped, the caller's own come first, and a person of 200
// teams is still one query's work for a list of dashboards (store tests) and one read for a request.
func TestTheTeamsRouteSearchesAndCapsAHugeList(t *testing.T) {
	th := newTeamHarness(t)
	th.teams.have = nil
	mine := []int{}
	for i := 100; i < 400; i++ {
		th.teams.have = append(th.teams.have, teamNamedBy(i))
		if i >= 200 {
			mine = append(mine, i)
		}
	}
	th.store.userTeam[infraOne.UserID] = mine
	type answer struct {
		Teams []store.TeamRef `json:"teams"`
		More  bool            `json:"more"`
	}
	ask := func(query string) answer {
		rec := th.do(infraOne, http.MethodGet, "/teams"+query, nil)
		var got answer
		_ = json.Unmarshal(rec.Body.Bytes(), &got)
		return got
	}
	if got := ask(""); len(got.Teams) != 50 || !got.More || got.Teams[0].ID < 200 {
		t.Fatalf("default list = %d more %v first %+v, want 50 of the caller's own first", len(got.Teams), got.More, got.Teams[0])
	}
	if got := ask("?limit=5000"); len(got.Teams) != 200 || !got.More {
		t.Fatalf("limit over the cap = %d more %v, want 200", len(got.Teams), got.More)
	}
	if got := ask("?q=SSO-39"); len(got.Teams) != 10 || got.More {
		t.Fatalf("search = %d more %v, want the ten of sso-390..399", len(got.Teams), got.More)
	}
	if got := ask("?q=nowhere"); len(got.Teams) != 0 || got.More {
		t.Fatalf("search with no hit = %+v", got)
	}
}

func TestAPersonOf200TeamsSeesATeamDashboardOfOneOfThemAndReadsTheirTeamsOnce(t *testing.T) {
	th := newTeamHarness(t)
	th.teams.have = append(th.teams.have, teamNamedBy(300))
	many := []int{}
	for i := 101; i <= 300; i++ {
		many = append(many, i)
	}
	th.store.userTeam[infraTwo.UserID] = many
	th.teams.have = nil
	for i := 100; i <= 300; i++ {
		th.teams.have = append(th.teams.have, teamNamedBy(i))
	}
	rec := th.do(infraOne, http.MethodPost, "/", map[string]any{"dashboard": doc("big"), "visibility": "team", "teams": []int{300}})
	if rec.Code != 201 {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	var e envelope
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	th.teams.reads = 0
	if code := th.do(infraTwo, http.MethodGet, "/"+e.Dashboard.Metadata.ID, nil).Code; code != 200 {
		t.Fatalf("a person of 200 teams reads it: %d", code)
	}
	if th.teams.reads != 1 {
		t.Fatalf("their teams were read %d times", th.teams.reads)
	}
	th.store.userTeam[infraTwo.UserID] = many[:50]
	if code := th.do(infraTwo, http.MethodGet, "/"+e.Dashboard.Metadata.ID, nil).Code; code != 404 {
		t.Fatalf("a person not of team 300 reads it: %d", code)
	}
}

// A request reads the caller's team once, however many rows ask for it, and a request with no team row reads none.
func TestARequestReadsTheCallersTeamAtMostOnce(t *testing.T) {
	th := newTeamHarness(t)
	th.shareWithInfra()
	for i := 0; i < 3; i++ {
		d := doc("more" + string(rune('a'+i)))
		th.do(infraOne, http.MethodPost, "/", map[string]any{"dashboard": d, "visibility": "team", "teams": []int{2}})
	}
	th.teams.reads = 0
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req = req.WithContext(withPayload(req, infraTwo))
	th.h.ServeHTTP(httptest.NewRecorder(), req)
	if th.teams.reads != 1 {
		t.Fatalf("a list of 4 team rows read the team %d times, want 1", th.teams.reads)
	}
	th.teams.reads = 0
	th.do(infraTwo, http.MethodPost, "/validate", map[string]any{"dashboard": doc("v")})
	if th.teams.reads != 0 {
		t.Fatalf("a request with no team row read the team %d times", th.teams.reads)
	}
}

// A search is cut at 100 characters, never inside a letter: a byte cut left invalid UTF-8, which the database refused
// as a 503.
func TestTheTeamsSearchIsCutByCharactersNotBytes(t *testing.T) {
	th := newTeamHarness(t)
	for _, c := range []struct {
		name, q string
		want    string
	}{
		{"korean past the cap", strings.Repeat("가", 120), strings.Repeat("가", 100)},
		{"korean at the cap", strings.Repeat("가", 100), strings.Repeat("가", 100)},
		{"ascii past the cap", strings.Repeat("a", 130), strings.Repeat("a", 100)},
	} {
		th.teams.searches = nil
		rec := th.do(infraOne, http.MethodGet, "/teams?q="+c.q, nil)
		if rec.Code != http.StatusOK || len(th.teams.searches) != 1 {
			t.Fatalf("%s: %d %s searches %d", c.name, rec.Code, rec.Body.String(), len(th.teams.searches))
		}
		got := th.teams.searches[0]
		if !utf8.ValidString(got) || got != c.want {
			t.Errorf("%s: the search read %q (valid %v), want %q", c.name, got, utf8.ValidString(got), c.want)
		}
	}
	// bytes that are no text are refused before any read
	th.teams.searches = nil
	if rec := th.do(infraOne, http.MethodGet, "/teams?q=%ff%fe", nil); rec.Code != http.StatusBadRequest || len(th.teams.searches) != 0 {
		t.Fatalf("bytes that are no text: %d %s searches %d", rec.Code, rec.Body.String(), len(th.teams.searches))
	}
}

// A list that could not read the caller's teams says so: team dashboards are not in it.
func TestAListThatCouldNotReadTheCallersTeamsSaysSo(t *testing.T) {
	th := newTeamHarness(t)
	th.shareWithInfra()
	list := func() (n int, unread bool) {
		rec := th.do(infraTwo, http.MethodGet, "/", nil)
		var out struct {
			Items       []summary `json:"items"`
			TeamsUnread bool      `json:"teams_unread"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return len(out.Items), out.TeamsUnread
	}
	if n, unread := list(); n != 1 || unread {
		t.Fatalf("teams read: %d rows, unread %v", n, unread)
	}
	th.teams.fail = true
	if n, unread := list(); n != 0 || !unread {
		t.Fatalf("teams not read: %d rows, unread %v", n, unread)
	}
}

// The trash, the recent views and the panel search say so too when the caller's teams could not be read.
func TestTrashRecentAndPanelsSayTheCallersTeamsWereNotRead(t *testing.T) {
	th := newTeamHarness(t)
	id := th.shareWithInfra().Dashboard.Metadata.ID
	th.store.userTeam[dataOne.UserID] = []int{2}
	answer := func(who auth.TokenPayload, path string) (n int, unread, more bool) {
		t.Helper()
		rec := th.do(who, http.MethodGet, path, nil)
		var out struct {
			Items       []json.RawMessage `json:"items"`
			TeamsUnread bool              `json:"teams_unread"`
			More        bool              `json:"more"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || rec.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", path, rec.Code, rec.Body.String())
		}
		return len(out.Items), out.TeamsUnread, out.More
	}
	const panels = "/panels?cluster=c1&expr=secret_metric_in_a_query_total"
	if rec := th.do(infraTwo, http.MethodGet, "/"+id+"?opened=1", nil); rec.Code != http.StatusOK {
		t.Fatalf("open: %d", rec.Code)
	}
	if n, unread, _ := answer(infraTwo, "/recent"); n != 1 || unread {
		t.Fatalf("recent, teams read: %d rows, unread %v", n, unread)
	}
	if _, _, more := answer(infraTwo, panels); more {
		t.Fatal("panels, teams read: more")
	}
	th.teams.fail = true
	if n, unread, _ := answer(infraTwo, "/recent"); n != 0 || !unread {
		t.Errorf("recent, teams not read: %d rows, unread %v", n, unread)
	}
	if _, unread, more := answer(infraTwo, panels); !more || !unread {
		t.Errorf("panels, teams not read: unread %v, more %v", unread, more)
	}
	th.teams.fail = false
	// the trash shows a team's deleted dashboard to its people when a file source made it
	th.store.rows[id].Provision = &store.Provision{Source: "git"}
	if rec := th.do(infraOne, http.MethodDelete, "/"+id, nil); rec.Code >= 300 {
		t.Fatalf("delete: %d %s", rec.Code, rec.Body.String())
	}
	if n, unread, _ := answer(dataOne, "/trash"); n != 1 || unread {
		t.Fatalf("trash, teams read: %d rows, unread %v", n, unread)
	}
	th.teams.fail = true
	if n, unread, _ := answer(dataOne, "/trash"); n != 0 || !unread {
		t.Errorf("trash, teams not read: %d rows, unread %v", n, unread)
	}
}
