package api

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// provisionedHarness is the API on a real database with the sources its settings hold.
func provisionedHarness(pool *pgxpool.Pool, t *testing.T, sources ...string) *harness {
	t.Helper()
	pg := store.PG{Pool: pool}
	hs := &harness{t: t, rows: &rows{}}
	a := &API{Store: pg, Library: pg, LibraryVariables: pg, Annotations: pg, Marks: pg, Trash: pg, TrashKeepDays: 30, Teams: pg,
		Audit: hs.rows, Keep: store.Retention{Keep: 50}, NewID: uuid.NewString, Sources: sources}
	r := chi.NewRouter()
	a.Routes(r, func(next http.Handler) http.Handler { return next })
	hs.api, hs.h = a, r
	return hs
}

// fromFiles makes the row one kept from the files of source, as the scan would leave it.
func fromFiles(t *testing.T, pool *pgxpool.Pool, id, source string) {
	t.Helper()
	execSQL(t, pool, `UPDATE dash_dashboards SET provision_source = $2, owner_user_id = 'provisioner:' || $2 WHERE id = $1`, id, source)
}

type markedAnswer struct {
	Provisioned *provisionedMark `json:"provisioned"`
}

func markOf(t *testing.T, body []byte) *provisionedMark {
	t.Helper()
	var a markedAnswer
	if err := json.Unmarshal(body, &a); err != nil {
		t.Fatalf("%v: %s", err, body)
	}
	return a.Provisioned
}

func stateOf(t *testing.T, pool *pgxpool.Pool, id string) (state string) {
	t.Helper()
	if err := pool.QueryRow(t.Context(), `SELECT concat_ws(' ', version, title, visibility, folder, slug, scope_cluster, spec::text,
		deleted_at IS NULL, (SELECT count(*) FROM dash_versions v WHERE v.dashboard_id = d.id),
		(SELECT string_agg(team_id::text, ',') FROM dash_dashboard_teams t WHERE t.dashboard_id = d.id))
		FROM dash_dashboards d WHERE id = $1`, id).Scan(&state); err != nil {
		t.Fatal(err)
	}
	return state
}

// Every way a person changes a stored dashboard answers 409 dashboard_provisioned and leaves the row as it was.
func TestPostgres_ADashboardKeptFromFilesTakesNoChangeFromAPerson(t *testing.T) {
	pool := freshMigratedDatabase(t)
	hs := provisionedHarness(pool, t, "platform")
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	current := hs.get(writer, id).Dashboard
	current.Metadata.Title = "Second"
	if rec, _ := hs.put(writer, current, "shared"); rec.Code != http.StatusOK {
		t.Fatalf("save before = %d %s", rec.Code, rec.Body.String())
	}
	fromFiles(t, pool, id, "platform")
	was := stateOf(t, pool, id)
	hs.rows.take()

	read := hs.get(writer, id)
	moved, renamed, private, unlocked, stale := read.Dashboard, read.Dashboard, read.Dashboard, read.Dashboard, read.Dashboard
	moved.Metadata.Scope.Cluster = "c2"
	renamed.Metadata.Name, renamed.Metadata.Folder = "other", "elsewhere"
	unlocked.Spec.Ext = map[string]json.RawMessage{"editable": json.RawMessage("true")}
	stale.Metadata.Version = 1
	patch := map[string]any{"version": 2, "operations": operations(t, `[{"op":"replace","path":"/metadata/title","value":"Patched"}]`)}
	save := func(d model.Dashboard, visibility string) any {
		return map[string]any{"dashboard": d, "visibility": visibility}
	}
	for _, c := range []struct {
		name, method, path string
		body               any
		action             string
	}{
		{"update", http.MethodPut, "/" + id, save(read.Dashboard, "shared"), ActionUpdate},
		{"rename and folder", http.MethodPut, "/" + id, save(renamed, "shared"), ActionUpdate},
		{"move", http.MethodPut, "/" + id, save(moved, "shared"), ActionUpdate},
		{"visibility", http.MethodPut, "/" + id, save(private, "private"), ActionUpdate},
		{"unlock", http.MethodPut, "/" + id, save(unlocked, "shared"), ActionUpdate},
		{"an update out of date", http.MethodPut, "/" + id, save(stale, "shared"), ActionUpdate},
		{"an update with a body that is not one", http.MethodPut, "/" + id, map[string]any{"nothing": 1}, ActionUpdate},
		{"patch", http.MethodPatch, "/" + id, patch, ActionUpdate},
		{"a patch out of date", http.MethodPatch, "/" + id, map[string]any{"version": 1, "operations": patch["operations"]}, ActionUpdate},
		{"a patch with no operations", http.MethodPatch, "/" + id, map[string]any{"version": 2}, ActionUpdate},
		{"restore", http.MethodPost, "/" + id + "/versions/1/restore", nil, ActionRestore},
		{"restore of no version", http.MethodPost, "/" + id + "/versions/9/restore", nil, ActionRestore},
		{"delete", http.MethodDelete, "/" + id, nil, ActionDelete},
	} {
		rec := hs.do(admin, c.method, c.path, c.body)
		if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), `"code":"dashboard_provisioned"`) || !strings.Contains(rec.Body.String(), `source \"platform\"`) {
			t.Errorf("%s = %d %s", c.name, rec.Code, rec.Body.String())
		}
		rows := hs.rows.take()
		if len(rows) != 1 || rows[0].Action != c.action || rows[0].Error != errProvisioned || rows[0].TargetID != id || !strings.Contains(string(rows[0].After), `"provision_source":"platform"`) {
			t.Errorf("%s: rows = %+v", c.name, rows)
		}
		if now := stateOf(t, pool, id); now != was {
			t.Errorf("%s changed the row: %s", c.name, now)
		}
	}
}

// The held row decides: a write that read the dashboard before it became one kept from files is refused too.
func TestPostgres_ARowTakenByFilesDuringAWriteIsNotWritten(t *testing.T) {
	pool := freshMigratedDatabase(t)
	for _, method := range []string{http.MethodPut, http.MethodDelete} {
		var late *takenLate
		hs := provisionedHarness(pool, t, "platform")
		late = &takenLate{PG: store.PG{Pool: pool}}
		hs.api.Store = late
		id := hs.create(writer, doc("web-"+strings.ToLower(method)), "shared").Dashboard.Metadata.ID
		read := hs.get(writer, id)
		// the version moves too, as a scan's write moves it: the files are told before the version
		late.take = func() {
			fromFiles(t, pool, id, "platform")
			execSQL(t, pool, `UPDATE dash_dashboards SET version = version + 1 WHERE id = $1`, id)
		}
		var body any
		if method == http.MethodPut {
			body = map[string]any{"dashboard": read.Dashboard, "visibility": "shared"}
		}
		rec := hs.do(admin, method, "/"+id, body)
		if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), errProvisioned) {
			t.Errorf("%s = %d %s", method, rec.Code, rec.Body.String())
		}
	}
}

// takenLate hands out the row as it was and takes it for the files right after.
type takenLate struct {
	store.PG
	take func()
}

func (s *takenLate) Get(ctx context.Context, id string) (store.Dashboard, error) {
	d, err := s.PG.Get(ctx, id)
	if s.take != nil {
		s.take()
		s.take = nil
	}
	return d, err
}

func TestPostgres_ADashboardKeptFromFilesSaysSoInItsAnswers(t *testing.T) {
	pool := freshMigratedDatabase(t)
	hs := provisionedHarness(pool, t, "platform")
	plain := hs.create(writer, doc("plain"), "shared").Dashboard.Metadata.ID
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	gone := hs.create(writer, doc("gone"), "shared").Dashboard.Metadata.ID
	other := hs.create(writer, doc("other"), "shared").Dashboard.Metadata.ID
	fromFiles(t, pool, id, "platform")
	fromFiles(t, pool, gone, "platform")
	execSQL(t, pool, `UPDATE dash_dashboards SET provision_missing_since = now() WHERE id = $1`, gone)
	fromFiles(t, pool, other, "removed")

	want := map[string]provisionedMark{id: {Source: "platform"}, gone: {Source: "platform", Missing: true}, other: {Source: "removed", Missing: true}}
	for _, one := range []string{plain, id, gone, other} {
		for _, path := range []string{"/" + one, "/" + one + "?view=summary", "/" + one + "?opened=1"} {
			rec := hs.do(writer, http.MethodGet, path, nil)
			mark := markOf(t, rec.Body.Bytes())
			if one == id && !strings.Contains(rec.Body.String(), `"missing":false`) {
				t.Errorf("GET %s leaves out missing: %s", path, rec.Body.String())
			}
			if w, ok := want[one]; ok != (mark != nil) || ok && *mark != w {
				t.Errorf("GET %s = %+v: %s", path, mark, rec.Body.String())
			}
			if _, ok := want[one]; !ok && strings.Contains(rec.Body.String(), "provisioned") {
				t.Errorf("GET %s of a dashboard of a person names the key: %s", path, rec.Body.String())
			}
		}
	}
	for _, path := range []string{"/", "/recent"} {
		var list struct {
			Items []struct {
				ID string `json:"id"`
				markedAnswer
			} `json:"items"`
		}
		rec := hs.do(writer, http.MethodGet, path, nil)
		if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil || len(list.Items) != 4 {
			t.Fatalf("GET %s = %v %s", path, err, rec.Body.String())
		}
		for _, item := range list.Items {
			if w, ok := want[item.ID]; ok != (item.Provisioned != nil) || ok && *item.Provisioned != w {
				t.Errorf("GET %s: %s = %+v", path, item.ID, item.Provisioned)
			}
		}
	}
	// a person's copy, note and star stay theirs to make
	read := hs.get(writer, id).Dashboard
	read.Metadata.ID, read.Metadata.Version, read.Metadata.Name = "", 0, "web-copy"
	if rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": read, "visibility": "private"}); rec.Code != http.StatusCreated || markOf(t, rec.Body.Bytes()) != nil {
		t.Errorf("copy = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(writer, http.MethodPut, "/"+id+"/star", nil); rec.Code >= 300 {
		t.Errorf("star = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(writer, http.MethodPost, "/"+id+"/annotations", map[string]any{"text": "deploy", "time": "2026-12-01T10:00:00Z"}); rec.Code >= 300 {
		t.Errorf("note = %d %s", rec.Code, rec.Body.String())
	}
	// a source's name is for who reads the dashboard: a writer who does not read is not told it
	writeOnly := auth.TokenPayload{UserID: "u-write-only", Perms: auth.PermissionMatrix{"c1": {"resource.dashboard.write"}}}
	for _, method := range []string{http.MethodDelete, http.MethodPost} {
		path := "/" + id
		if method == http.MethodPost {
			path += "/versions/1/restore"
		}
		rec := hs.do(writeOnly, method, path, nil)
		if rec.Code != http.StatusConflict || strings.Contains(rec.Body.String(), "platform") {
			t.Errorf("%s by a writer who does not read = %d %s", method, rec.Code, rec.Body.String())
		}
	}
}

// Once its file is gone a row is deleted as any other, locked or not, and it comes back from the trash as it was.
func TestPostgres_ADashboardWhoseFileIsGoneIsDeletedAndBroughtBack(t *testing.T) {
	pool := freshMigratedDatabase(t)
	hs := provisionedHarness(pool, t, "platform")
	locked := doc("locked")
	locked.Spec.Ext = map[string]json.RawMessage{"editable": json.RawMessage("false")}
	missing := hs.create(writer, locked, "shared").Dashboard.Metadata.ID
	removed := hs.create(writer, doc("removed"), "shared").Dashboard.Metadata.ID
	fromFiles(t, pool, missing, "platform")
	execSQL(t, pool, `UPDATE dash_dashboards SET provision_missing_since = now() WHERE id = $1`, missing)
	fromFiles(t, pool, removed, "removed")
	for _, id := range []string{missing, removed} {
		if rec := hs.do(writer, http.MethodDelete, "/"+id, nil); rec.Code != http.StatusNoContent {
			t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
		}
		var list struct {
			Items []struct {
				ID string `json:"id"`
				markedAnswer
			} `json:"items"`
		}
		rec := hs.do(writer, http.MethodGet, "/trash", nil)
		if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil || !slices.ContainsFunc(list.Items, func(i struct {
			ID string `json:"id"`
			markedAnswer
		}) bool {
			return i.ID == id && i.Provisioned != nil && i.Provisioned.Missing
		}) {
			t.Fatalf("trash = %v %s", err, rec.Body.String())
		}
		rec = hs.do(writer, http.MethodPost, "/"+id+"/undelete", nil)
		if m := markOf(t, rec.Body.Bytes()); rec.Code != http.StatusOK || m == nil || !m.Missing {
			t.Errorf("undelete = %d %s", rec.Code, rec.Body.String())
		}
		var owner string
		if err := pool.QueryRow(t.Context(), `SELECT owner_user_id FROM dash_dashboards WHERE id = $1 AND provision_source IS NOT NULL`, id).Scan(&owner); err != nil || !strings.HasPrefix(owner, "provisioner:") {
			t.Errorf("after the undelete: %q %v", owner, err)
		}
	}
}

// A team source's rows have no person as owner: the trash shows them to the team, and to nobody else.
func TestPostgres_TheTrashShowsATeamSourcesDashboardToTheTeam(t *testing.T) {
	pool := freshMigratedDatabase(t)
	execSQL(t, pool, `INSERT INTO organizations (name, type) VALUES ('sre', 'team')`)
	var team int
	if err := pool.QueryRow(t.Context(), `SELECT id FROM organizations WHERE name = 'sre' AND type = 'team'`).Scan(&team); err != nil {
		t.Fatal(err)
	}
	inTeam := writer
	inTeam.UserID = "u-in-team"
	execSQL(t, pool, `INSERT INTO auth_users (id, name, email, password_hash, team) VALUES ($1, 'In', 'in@example.com', 'x', 'sre')`, inTeam.UserID)
	hs := provisionedHarness(pool, t, "platform")
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	mine := hs.create(writer, doc("mine"), "shared").Dashboard.Metadata.ID
	fromFiles(t, pool, id, "platform")
	for _, one := range []string{id, mine} {
		execSQL(t, pool, `UPDATE dash_dashboards SET visibility = 'team', deleted_at = now() WHERE id = $1`, one)
		execSQL(t, pool, `INSERT INTO dash_dashboard_teams (dashboard_id, team_id) VALUES ($1, $2)`, one, team)
	}
	listed := func(p auth.TokenPayload) string {
		rec := hs.do(p, http.MethodGet, "/trash", nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("trash = %d %s", rec.Code, rec.Body.String())
		}
		return rec.Body.String()
	}
	if body := listed(inTeam); !strings.Contains(body, id) || !strings.Contains(body, `"name":"sre"`) || strings.Contains(body, mine) {
		t.Errorf("trash of a person of the team = %s", body)
	}
	// the store asks the same: a person's team dashboard stays its owner's, before the API looks at the lines
	found, _, err := hs.api.Trash.TrashList(t.Context(), store.TrashQuery{Viewer: inTeam.UserID, Clusters: store.Clusters{Every: true}, KeepDays: 30, ByTeam: true})
	if err != nil || len(found) != 1 || found[0].ID != id {
		t.Errorf("store trash of a person of the team = %+v %v", found, err)
	}
	// a person's team dashboard in its owner's trash shows no teams, as before
	if body := listed(writer); !strings.Contains(body, mine) || strings.Count(body, `"teams"`) != 0 {
		t.Errorf("trash of the owner = %s", body)
	}
	if body := listed(otherWriter); strings.Contains(body, id) {
		t.Errorf("trash of a person outside the team = %s", body)
	}
	if rec := hs.do(otherWriter, http.MethodPost, "/"+id+"/undelete", nil); rec.Code != http.StatusNotFound {
		t.Errorf("undelete outside the team = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(inTeam, http.MethodPost, "/"+id+"/undelete", nil); rec.Code != http.StatusOK {
		t.Errorf("undelete by the team = %d %s", rec.Code, rec.Body.String())
	}
}
