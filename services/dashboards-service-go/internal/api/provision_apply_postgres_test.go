package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/provision"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/clusterids"
)

// filesWorld is one database and the folders of one pod's source "platform".
type filesWorld struct {
	t    *testing.T
	pool *pgxpool.Pool
}

// pod is one dashboards-service pod: its API, its folders and its runner.
type pod struct {
	*harness
	dir    string
	runner *provision.Runner
}

func newFilesWorld(t *testing.T) *filesWorld {
	pool := freshMigratedDatabase(t)
	execSQL(t, pool, `INSERT INTO clusters (id, display_name, mode) VALUES ('c1', 'c1', 'external'), ('c2', 'c2', 'external')`)
	return &filesWorld{t, pool}
}

func (w *filesWorld) pod(visibility string, teams ...int) *pod {
	w.t.Helper()
	hs := provisionedHarness(w.pool, w.t, "platform")
	p := &pod{harness: hs, dir: w.t.TempDir()}
	if err := os.MkdirAll(filepath.Join(p.dir, "platform", "cm"), 0o755); err != nil {
		w.t.Fatal(err)
	}
	pg := store.PG{Pool: w.pool}
	p.runner = &provision.Runner{Dir: p.dir, NoWatch: true, Ping: w.pool.Ping,
		Sources: []provision.Source{{Name: "platform", ConfigMaps: []string{"cm"}, Visibility: visibility, Teams: teams}},
		Applier: &Provisioner{API: hs.api, Store: pg, Clusters: func(ctx context.Context) (map[string]bool, error) {
			return clusterids.Registered(ctx, w.pool)
		}}}
	hs.api.Provisioning = p.runner
	return p
}

func (p *pod) write(name string, content any) {
	p.t.Helper()
	b, ok := content.([]byte)
	if !ok {
		var err error
		if b, err = json.Marshal(content); err != nil {
			p.t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(p.dir, "platform", "cm", name+".dashboard.json"), b, 0o600); err != nil {
		p.t.Fatal(err)
	}
}

func (p *pod) remove(name string) {
	p.t.Helper()
	if err := os.Remove(filepath.Join(p.dir, "platform", "cm", name+".dashboard.json")); err != nil {
		p.t.Fatal(err)
	}
}

func (p *pod) scan() provision.SourceStatus {
	p.t.Helper()
	if !p.runner.Scan(context.Background()) {
		p.t.Fatalf("the scan did not end: %+v", p.runner.Status())
	}
	return p.runner.Status().Sources[0]
}

// rowOf is the one row the source has of name, as "id version title visibility trashed missing".
type rowState struct {
	id, title, visibility string
	version               int
	trashed, missing      bool
}

func (w *filesWorld) rowOf(name string) rowState {
	w.t.Helper()
	var r rowState
	var n int
	if err := w.pool.QueryRow(w.t.Context(), `SELECT count(*) FROM dash_dashboards WHERE provision_source = 'platform' AND slug = $1`, name).Scan(&n); err != nil || n != 1 {
		w.t.Fatalf("%d rows of %s, %v", n, name, err)
	}
	if err := w.pool.QueryRow(w.t.Context(), `SELECT id::text, title, visibility, version, deleted_at IS NOT NULL, provision_missing_since IS NOT NULL
		FROM dash_dashboards WHERE provision_source = 'platform' AND slug = $1`, name).Scan(&r.id, &r.title, &r.visibility, &r.version, &r.trashed, &r.missing); err != nil {
		w.t.Fatal(err)
	}
	return r
}

func (w *filesWorld) count(sql string, args ...any) (n int) {
	w.t.Helper()
	if err := w.pool.QueryRow(w.t.Context(), sql, args...).Scan(&n); err != nil {
		w.t.Fatal(err)
	}
	return n
}

func titled(name, title string) model.Dashboard {
	d := doc(name)
	d.Metadata.Title = title
	return d
}

func failureOf(s provision.SourceStatus, file string) string {
	for _, f := range s.Failures {
		if f.File == "cm/"+file+".dashboard.json" {
			return f.Reason
		}
	}
	return ""
}

func rowsOf(rows []audit.Record, action string) (out []audit.Record) {
	for _, r := range rows {
		if r.Action == action {
			out = append(out, r)
		}
	}
	return out
}

func TestPostgres_AFileMakesChangesLosesAndGetsBackOneDashboard(t *testing.T) {
	w := newFilesWorld(t)
	p := w.pod(store.Shared)
	first := titled("web", "First")
	first.Metadata.ID = uuid.NewString()
	p.write("web", first)
	if s := p.scan(); s.Created != 1 || len(s.Failures) != 0 {
		t.Fatalf("%+v", s)
	}
	r := w.rowOf("web")
	if r.version != 1 || r.title != "First" || r.visibility != store.Shared || r.id == first.Metadata.ID {
		t.Fatalf("%+v", r)
	}
	made := one(t, p.rows.take())
	if made.Action != ActionProvision || made.ActorUserID != "system" || made.TargetID != r.id || made.Result != audit.ResultSuccess ||
		made.Cluster != "c1" || !strings.Contains(string(made.After), `"outcome":"created"`) || strings.Contains(string(made.After), "secret_metric") {
		t.Fatalf("%+v %s", made, made.After)
	}
	if s := p.scan(); s.Unchanged != 1 || len(p.rows.take()) != 0 || w.rowOf("web").version != 1 {
		t.Fatalf("%+v", s)
	}
	if got := p.get(reader, r.id).Dashboard.Metadata.Title; got != "First" {
		t.Fatal(got)
	}

	p.write("web", titled("web", "Second"))
	if s := p.scan(); s.Updated != 1 || w.rowOf("web").version != 2 || w.rowOf("web").title != "Second" {
		t.Fatalf("%+v %+v", s, w.rowOf("web"))
	}
	// an edit by a release that knows no sources is put back
	if _, err := (store.PG{Pool: w.pool}).Update(t.Context(), r.id, 2, titled("web", "By hand"), store.Shared, "u-writer", "", store.Retention{Keep: 50}, nil); err != nil {
		t.Fatal(err)
	}
	if s := p.scan(); s.Updated != 1 || w.rowOf("web").title != "Second" || w.rowOf("web").version != 4 {
		t.Fatalf("%+v %+v", s, w.rowOf("web"))
	}

	p.rows.take()
	p.remove("web")
	if s := p.scan(); s.Missing != 1 || !w.rowOf("web").missing || w.rowOf("web").trashed {
		t.Fatalf("%+v %+v", s, w.rowOf("web"))
	}
	if gone := one(t, p.rows.take()); gone.Action != ActionProvisionMissing || gone.TargetID != r.id {
		t.Fatalf("%+v", gone)
	}
	if s := p.scan(); s.Missing != 1 || len(p.rows.take()) != 0 {
		t.Fatalf("%+v", s)
	}
	// the same file back: no new version
	p.write("web", titled("web", "Second"))
	if s := p.scan(); s.Unchanged != 1 || w.rowOf("web").missing || w.rowOf("web").version != 4 {
		t.Fatalf("%+v %+v", s, w.rowOf("web"))
	}
	if back := one(t, p.rows.take()); back.Action != ActionProvision || back.TargetID != r.id || !strings.Contains(string(back.After), `"outcome":"found"`) {
		t.Fatalf("%+v %s", back, back.After)
	}
	if s := p.scan(); s.Unchanged != 1 || len(p.rows.take()) != 0 {
		t.Fatalf("%+v", s)
	}
	for i, title := range []string{"Second", "Third"} {
		p.remove("web")
		p.scan()
		if rec := p.do(writer, http.MethodDelete, "/"+r.id, nil); rec.Code != http.StatusNoContent {
			t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
		}
		p.rows.take()
		p.write("web", titled("web", title))
		if s := p.scan(); s.Restored != 1 {
			t.Fatalf("%+v", s)
		}
		if got := w.rowOf("web"); got.id != r.id || got.trashed || got.missing || got.title != title || got.version != 4+i {
			t.Fatalf("%+v", got)
		}
	}
	// missing only, and back changed: one updated row and a new version
	p.remove("web")
	p.scan()
	p.rows.take()
	p.write("web", titled("web", "Fourth"))
	if s := p.scan(); s.Updated != 1 || w.rowOf("web").missing || w.rowOf("web").title != "Fourth" || w.rowOf("web").version != 6 {
		t.Fatalf("%+v %+v", s, w.rowOf("web"))
	}
	if back := one(t, p.rows.take()); back.Action != ActionProvision || back.TargetID != r.id || !strings.Contains(string(back.After), `"outcome":"updated"`) {
		t.Fatalf("%+v %s", back, back.After)
	}
}

func TestPostgres_TwoPodsWriteOneRow(t *testing.T) {
	w := newFilesWorld(t)
	a, b := w.pod(store.Shared), w.pod(store.Shared)
	for i := range 20 {
		name := fmt.Sprintf("web%d", i)
		a.write(name, doc(name))
		b.write(name, doc(name))
		var wg sync.WaitGroup
		var one, two provision.SourceStatus
		wg.Add(2)
		go func() { defer wg.Done(); one = a.scan() }()
		go func() { defer wg.Done(); two = b.scan() }()
		wg.Wait()
		if len(one.Failures)+len(two.Failures) != 0 {
			t.Fatalf("%+v %+v", one, two)
		}
		if got := w.rowOf(name); got.version != 1 {
			t.Fatalf("%s: %+v", name, got)
		}
		a.write(name, titled(name, "changed"))
		b.write(name, titled(name, "changed"))
		wg.Add(2)
		go func() { defer wg.Done(); a.scan() }()
		go func() { defer wg.Done(); b.scan() }()
		wg.Wait()
		if got := w.rowOf(name); got.version != 2 {
			t.Fatalf("%s: %+v", name, got)
		}
		// gone and back as it was: one row for both pods
		a.remove(name)
		b.remove(name)
		a.scan()
		b.scan()
		a.rows.take()
		b.rows.take()
		a.write(name, titled(name, "changed"))
		b.write(name, titled(name, "changed"))
		wg.Add(2)
		go func() { defer wg.Done(); a.scan() }()
		go func() { defer wg.Done(); b.scan() }()
		wg.Wait()
		if back := rowsOf(append(a.rows.take(), b.rows.take()...), ActionProvision); len(back) != 1 || !strings.Contains(string(back[0].After), `"outcome":"found"`) || w.rowOf(name).missing {
			t.Fatalf("%s: %d rows %+v", name, len(back), w.rowOf(name))
		}
	}
}

func TestPostgres_PodsOfOtherFilesAndSettingsEndAtTheNewOnes(t *testing.T) {
	w := newFilesWorld(t)
	old, neu := w.pod(store.Shared), w.pod(store.Shared)
	old.write("web", titled("web", "A"))
	neu.write("web", titled("web", "B"))
	for i, p := range []*pod{old, neu, old, neu} {
		p.scan()
		if got := w.rowOf("web"); got.version != i+1 {
			t.Fatalf("turn %d: %+v", i, got)
		}
	}
	if got := w.rowOf("web"); got.title != "B" {
		t.Fatalf("%+v", got)
	}

	var team int
	if err := w.pool.QueryRow(t.Context(), `INSERT INTO organizations (type, name) VALUES ('team', 'infra') RETURNING id`).Scan(&team); err != nil {
		t.Fatal(err)
	}
	narrowed := w.pod(store.Team, team)
	narrowed.write("web", titled("web", "B"))
	narrowed.scan()
	if got := w.rowOf("web"); got.visibility != store.Team || got.version != 5 {
		t.Fatalf("a change of who sees it writes: %+v", got)
	}
	neu.scan() // a pod of the settings before, on its way out
	if got := w.rowOf("web"); got.visibility != store.Shared {
		t.Fatalf("%+v", got)
	}
	narrowed.scan() // its settle
	if got := w.rowOf("web"); got.visibility != store.Team || w.count(`SELECT count(*) FROM dash_dashboard_teams WHERE team_id = $1`, team) != 1 {
		t.Fatalf("%+v", got)
	}
}

func TestPostgres_AMissingDashboardOfARemovedSourceComesBackAsItself(t *testing.T) {
	w := newFilesWorld(t)
	p := w.pod(store.Shared)
	p.write("web", doc("web"))
	p.scan()
	id := w.rowOf("web").id
	if rec := p.do(writer, http.MethodPost, "/"+id+"/star", nil); rec.Code >= 300 {
		if rec = p.do(writer, http.MethodPut, "/"+id+"/star", nil); rec.Code >= 300 {
			t.Fatalf("star = %d %s", rec.Code, rec.Body.String())
		}
	}
	gone := provisionedHarness(w.pool, t) // the settings without the source
	if rec := gone.do(writer, http.MethodDelete, "/"+id, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
	}
	if rec := gone.do(writer, http.MethodPost, "/"+id+"/undelete", nil); rec.Code != http.StatusOK {
		t.Fatalf("undelete = %d %s", rec.Code, rec.Body.String())
	}
	if s := p.scan(); s.Unchanged != 1 || len(s.Failures) != 0 {
		t.Fatalf("%+v", s)
	}
	if got := w.rowOf("web"); got.id != id || got.version != 1 {
		t.Fatalf("%+v", got)
	}
}

func TestPostgres_UpDownUpKeepsOneRowOfAFile(t *testing.T) {
	w := newFilesWorld(t)
	p := w.pod(store.Shared)
	p.write("web", doc("web"))
	p.scan()
	id := w.rowOf("web").id
	b, err := os.ReadFile("../../../pkg/dbmigrate/migrations/00064_dash_provisioning.sql")
	if err != nil {
		t.Fatal(err)
	}
	up, down, ok := strings.Cut(string(b), "-- +goose Down\n")
	if !ok {
		t.Fatal("no Down")
	}
	execSQL(t, w.pool, down)
	execSQL(t, w.pool, up)
	if s := p.scan(); s.Updated != 1 || len(s.Failures) != 0 {
		t.Fatalf("%+v", s)
	}
	if got := w.rowOf("web"); got.id != id || got.version != 2 {
		t.Fatalf("%+v", got)
	}
}

func TestPostgres_WhatAFileMayNotBeMakesNoDashboardAndStopsNoOther(t *testing.T) {
	w := newFilesWorld(t)
	p := w.pod(store.Shared)
	person := p.create(writer, doc("mine"), store.Private).Dashboard.Metadata.ID

	lib := p.createLibrary(admin, "Requests", store.Shared, model.Panel{Title: "Lib", Kind: "timeseries"})
	execSQL(t, w.pool, `UPDATE dash_library_panels SET uid = 'lib-uid' WHERE id = $1`, lib.ID)
	private := p.createLibrary(admin, "Mine", store.Private, model.Panel{Title: "P", Kind: "timeseries"})
	execSQL(t, w.pool, `UPDATE dash_library_panels SET uid = 'private-uid' WHERE id = $1`, private.ID)
	withPanel := func(name, id, uid string) model.Dashboard {
		d := linkedDoc(name, id, "lib")
		d.Spec.Panels["lib"].Library.UID = uid
		return d
	}
	other := uuid.NewString()
	p.write("by-uid", withPanel("by-uid", other, "lib-uid"))
	p.write("by-id", withPanel("by-id", lib.ID, ""))
	p.write("uid-then-id", withPanel("uid-then-id", lib.ID, "private-uid"))
	p.write("private-uid", withPanel("private-uid", other, "private-uid"))
	p.write("private-id", withPanel("private-id", private.ID, ""))
	p.write("no-panel", withPanel("no-panel", other, "nothing"))

	variable := p.makeVariable(admin, "env", "c1", store.Shared, model.Variable{Kind: model.VarCustom, AllValue: "",
		Options: []model.VariableOption{{Value: "a"}}})
	execSQL(t, w.pool, `UPDATE dash_library_variables SET uid = 'var-uid' WHERE id = $1`, variable.ID)
	hidden := p.makeVariable(admin, "hidden", "c1", store.Private, model.Variable{Kind: model.VarCustom, Options: []model.VariableOption{{Value: "a"}}})
	execSQL(t, w.pool, `UPDATE dash_library_variables SET uid = 'hidden-uid' WHERE id = $1`, hidden.ID)
	withVar := func(name, id, uid string) model.Dashboard {
		return withVariables(doc(name), model.Variable{Name: "env", Kind: model.VarCustom, Library: &model.VariableRef{ID: id, UID: uid}})
	}
	p.write("var-by-uid", withVar("var-by-uid", other, "var-uid"))
	p.write("var-private", withVar("var-private", hidden.ID, "hidden-uid"))

	cluster := func(name, scope, value string) model.Dashboard {
		d := doc(name)
		d.Metadata.Scope.Cluster = scope
		if value != "" {
			d.Spec.Variables = []model.Variable{{Name: "cluster", Kind: model.VarCluster, Current: json.RawMessage(value)}}
		}
		return d
	}
	p.write("unregistered", cluster("unregistered", "c9", ""))
	p.write("names-another", cluster("names-another", "c1", `{"value":["c1","c2"]}`))
	p.write("names-itself", cluster("names-itself", "c1", `{"value":"c1"}`))
	p.write("broken", []byte(`{"apiVersion":"secret_text_of_a_file"`))
	p.write("unknown-field", []byte(`{"queries_secret":1}`))
	p.write("twice-1", doc("twice"))
	p.write("twice-2", titled("twice", "Second"))
	p.write("foreign-id", func() model.Dashboard { d := doc("foreign"); d.Metadata.ID = person; return d }())

	s := p.scan()
	var failed []string
	for _, f := range s.Failures {
		failed = append(failed, strings.TrimSuffix(strings.TrimPrefix(f.File, "cm/"), ".dashboard.json"))
		if strings.Contains(f.Reason, "secret_text") || strings.Contains(f.Reason, "secret_metric") {
			t.Errorf("the reason holds the file's text: %s", f.Reason)
		}
	}
	slices.Sort(failed)
	want := []string{"broken", "names-another", "no-panel", "private-id", "private-uid", "twice-2", "unknown-field", "unregistered", "var-private"}
	if !slices.Equal(failed, want) {
		t.Fatalf("failed %v, want %v: %+v", failed, want, s.Failures)
	}
	if s.Created != 7 {
		t.Fatalf("%+v", s)
	}
	if !strings.Contains(failureOf(s, "private-uid"), "use another uid") || !strings.Contains(failureOf(s, "var-private"), "use another uid") {
		t.Fatalf("%+v", s.Failures)
	}
	if got := w.documentOf(w.rowOf("by-uid").id); got.Spec.Panels["lib"].Library.ID != lib.ID || got.Spec.Panels["lib"].Library.UID != "" {
		t.Fatalf("%+v", got.Spec.Panels["lib"].Library)
	}
	if n := w.count(`SELECT count(*) FROM dash_library_panel_uses WHERE library_panel_id = $1`, lib.ID); n != 3 {
		t.Fatalf("%d uses", n)
	}
	if n := w.count(`SELECT count(*) FROM dash_library_variable_uses WHERE library_variable_id = $1`, variable.ID); n != 1 {
		t.Fatalf("%d uses", n)
	}
	if w.count(`SELECT version FROM dash_dashboards WHERE id = $1`, person) != 1 || w.rowOf("foreign").id == person || w.rowOf("twice").title != "Web twice" {
		t.Fatal("a file reached another row")
	}

	rows := p.rows.take()
	failures := 0
	for _, r := range rowsOf(rows, ActionProvision) {
		if r.Result == audit.ResultFailure {
			failures++
			if r.Error != errInvalid || r.TargetID != "" || strings.Contains(string(r.After), "secret_") {
				t.Errorf("%+v %s", r, r.After)
			}
		}
	}
	if failures != len(want) || len(rowsOf(rows, ActionLibraryConnect)) != 3 || len(rowsOf(rows, ActionVariableConnect)) != 1 {
		t.Fatalf("%d failures, %v", failures, actionsOf(t, rows))
	}
	// the same failures again: no row more; a broken file leaves no dashboard missing
	p.remove("by-id")
	if s := p.scan(); s.Missing != 0 || w.rowOf("by-id").missing || len(rowsOf(p.rows.take(), ActionProvision)) != 0 {
		t.Fatalf("%+v", s)
	}
	p.remove("broken")
	p.remove("unknown-field")
	if s := p.scan(); s.Missing != 1 || !w.rowOf("by-id").missing {
		t.Fatalf("%+v", s)
	}

	// a library panel of a new version: a file written from the version before is its link
	old := withPanel("by-uid", other, "lib-uid")
	old.Spec.Panels["lib"] = model.Panel{Title: "Lib", Kind: "timeseries", Library: &model.LibraryRef{ID: other, UID: "lib-uid", Version: 1}}
	p.write("by-uid", old)
	if s := p.scan(); failureOf(s, "by-uid") != "" {
		t.Fatalf("%+v", s.Failures)
	}
	execSQL(t, w.pool, `UPDATE dash_library_panels SET version = 2, model = jsonb_set(model, '{title}', '"Newer"') WHERE id = $1`, lib.ID)
	p.write("by-uid", old)
	execSQL(t, w.pool, `UPDATE dash_dashboards SET provision_hash = NULL WHERE slug = 'by-uid'`)
	if s := p.scan(); failureOf(s, "by-uid") != "" {
		t.Fatalf("%+v", s.Failures)
	}
}

// documentOf is the document as the row holds it.
func (w *filesWorld) documentOf(id string) model.Dashboard {
	w.t.Helper()
	d, err := (store.PG{Pool: w.pool}).Get(w.t.Context(), id)
	if err != nil {
		w.t.Fatal(err)
	}
	return d.Doc
}

func TestPostgres_TheStatusAndTheReloadAreForThoseWithThePermission(t *testing.T) {
	w := newFilesWorld(t)
	var team int
	if err := w.pool.QueryRow(t.Context(), `INSERT INTO organizations (type, name) VALUES ('team', 'infra') RETURNING id`).Scan(&team); err != nil {
		t.Fatal(err)
	}
	p := w.pod(store.Team, team)
	p.write("web", doc("web"))
	p.write("bad", []byte(`{"spec":"secret_text"}`))
	p.scan()
	id := w.rowOf("web").id
	p.rows.take()

	if rec := p.do(reader, http.MethodGet, "/provisioning/status", nil); rec.Code != http.StatusForbidden || len(p.rows.take()) != 0 {
		t.Fatalf("status = %d", rec.Code)
	}
	if rec := p.do(writer, http.MethodPost, "/provisioning/reload", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("reload = %d", rec.Code)
	}
	if r := one(t, p.rows.take()); r.Error != errPermission || r.ActorUserID != writer.UserID {
		t.Fatalf("%+v", r)
	}
	rec := p.do(admin, http.MethodGet, "/provisioning/status", nil)
	if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), "secret_") || !strings.Contains(rec.Body.String(), `"file":"cm/bad.dashboard.json"`) {
		t.Fatalf("status = %d %s", rec.Code, rec.Body.String())
	}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { defer close(done); p.runner.Run(ctx) }()
	defer func() { cancel(); <-done }()
	if rec := p.do(admin, http.MethodPost, "/provisioning/reload", nil); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"trigger":"reload"`) {
		t.Fatalf("reload = %d %s", rec.Code, rec.Body.String())
	}
	var mine []audit.Record
	for _, r := range p.rows.take() {
		if r.ActorUserID == admin.UserID {
			mine = append(mine, r)
		}
	}
	if r := one(t, mine); r.Result != audit.ResultSuccess || !strings.Contains(string(r.After), `"source":"platform"`) {
		t.Fatalf("%+v %s", r, r.After)
	}
	off := provisionedHarness(w.pool, t)
	for _, call := range [][2]string{{http.MethodGet, "/provisioning/status"}, {http.MethodPost, "/provisioning/reload"}} {
		if rec := off.do(admin, call[0], call[1], nil); rec.Code != http.StatusNotFound {
			t.Fatalf("off: %v = %d", call, rec.Code)
		}
	}

	// a team source: not seen outside the team; once its file is gone, deleted by who holds the permission
	clears := auth.TokenPayload{UserID: "u-clears", Email: "c@example.com", Perms: auth.PermissionMatrix{"*": {PermProvisioning, PermRead, PermWrite}}}
	if rec := p.do(clears, http.MethodGet, "/"+id, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("read = %d", rec.Code)
	}
	if rec := p.do(clears, http.MethodDelete, "/"+id, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("delete while its file is there = %d", rec.Code)
	}
	p.remove("web")
	p.remove("bad")
	p.scan()
	if rec := p.do(writer, http.MethodDelete, "/"+id, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("delete outside the team = %d", rec.Code)
	}
	if rec := p.do(clears, http.MethodGet, "/"+id, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("read of the missing one = %d", rec.Code)
	}
	noWrite := auth.TokenPayload{UserID: "u-nw", Email: "n@example.com", Perms: auth.PermissionMatrix{"*": {PermProvisioning, PermRead}}}
	if rec := p.do(noWrite, http.MethodDelete, "/"+id, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("delete without write = %d", rec.Code)
	}
	if rec := p.do(clears, http.MethodDelete, "/"+id, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
	}
}

func TestPostgres_ASourceOfATeamThatIsNotThereWritesNothing(t *testing.T) {
	w := newFilesWorld(t)
	p := w.pod(store.Team, 999)
	p.write("web", doc("web"))
	if s := p.scan(); len(s.Failures) != 1 || w.count(`SELECT count(*) FROM dash_dashboards`) != 0 {
		t.Fatalf("%+v", s)
	}
}
