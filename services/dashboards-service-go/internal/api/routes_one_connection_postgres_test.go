package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

type unasked struct{}

func (unasked) Fetch(context.Context, int) (json.RawMessage, error) {
	return nil, errors.New("not asked here")
}

// On a pool of one connection a request that asks for a second one while it holds a transaction, a row lock or an open
// read waits for itself. Every registered route is asked, by people whose teams are read at different moments, on
// dashboards in different states; a route that is not in the table below fails the test.
func TestPostgres_NoRouteWaitsForASecondConnection(t *testing.T) {
	wide := freshMigratedDatabase(t)
	cfg := wide.Config().Copy()
	cfg.MaxConns = 1
	single, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(single.Close)
	pg := store.PG{Pool: wide}
	setup, one := provisionedHarness(wide, t), provisionedHarness(single, t)
	setup.api.Folders, setup.api.Admin, setup.api.Playlists, setup.api.SavedViews = pg, pg, pg, pg
	of := store.PG{Pool: single}
	one.api.Folders, one.api.Admin, one.api.Playlists, one.api.SavedViews, one.api.Marks, one.api.AIFeedback = of, of, of, of, of, of

	execSQL(t, wide, `INSERT INTO organizations (name, type) VALUES ('sre', 'team'), ('zzz', 'team')`)
	var sre int
	var zzz string
	if err := wide.QueryRow(t.Context(), `SELECT (SELECT id FROM organizations WHERE name = 'sre'), (SELECT id::text FROM organizations WHERE name = 'zzz')`).Scan(&sre, &zzz); err != nil {
		t.Fatal(err)
	}
	perms := func(p ...string) auth.PermissionMatrix {
		return auth.PermissionMatrix{"c1": append([]string{"resource.*.read", "resource.dashboard.write"}, p...)}
	}
	person := func(id string, p auth.PermissionMatrix) auth.TokenPayload {
		return auth.TokenPayload{UserID: id, Email: id + "@example.com", Perms: p}
	}
	// the owner, a cluster's and the installation's administrator, one with a line of their own to edit and one to
	// manage, one in a team of the list, one the dashboard is given to
	people := []auth.TokenPayload{writer, person("u-manager", perms("resource.dashboard.manage")), admin,
		person("u-line", perms()), person("u-keep", perms()), person("u-member", perms()), person("u-given", perms())}
	for _, p := range people {
		var team any
		if p.UserID == "u-member" {
			team = "sre"
		}
		execSQL(t, wide, `INSERT INTO auth_users (id, name, email, password_hash, team) VALUES ($1, $1, $2, 'x', $3)`, p.UserID, p.UserID+"@x", team)
	}
	const list = "00000000-0000-4000-9000-000000000001"
	execSQL(t, wide, `INSERT INTO dash_folders (id, path, created_by) VALUES ($1, 'team-a', 'u-admin')`, list)
	execSQL(t, wide, `INSERT INTO dash_folder_grants (folder_id, kind, principal, level, created_by) VALUES
		($1, 'team', $2, 'edit', 'u-admin'), ($1, 'team', $3, 'manage', 'u-admin'), ($1, 'user', 'u-line', 'edit', 'u-admin'),
		($1, 'user', 'u-keep', 'manage', 'u-admin'), ($1, 'user', 'u-writer', 'edit', 'u-admin')`, list, fmt.Sprint(sre), zzz)

	states := []struct {
		visibility, access string
		given              bool
	}{{"shared", "", false}, {"shared", "owner", true}, {"private", "", true}, {"team", "", true}}
	n := 0
	name := func() string { n++; return fmt.Sprintf("n%d", n) }
	// created answers the id of what the owner makes, for a request to name
	created := func(path string, body any) string {
		t.Helper()
		rec := setup.do(writer, http.MethodPost, path, body)
		var out struct {
			ID        string
			Dashboard model.Dashboard
		}
		if rec.Code != http.StatusCreated || json.Unmarshal(rec.Body.Bytes(), &out) != nil {
			t.Fatalf("make %s = %d %s", path, rec.Code, rec.Body.String())
		}
		setup.rows.take()
		if path == "/" {
			return out.Dashboard.Metadata.ID
		}
		return out.ID
	}
	dashboard := func(state int) (string, model.Dashboard) {
		t.Helper()
		s, d := states[state], doc(name())
		body := map[string]any{"dashboard": d, "visibility": s.visibility, "edit_access": s.access}
		if s.access == "" {
			delete(body, "edit_access")
		}
		if s.visibility == store.Team {
			body["teams"] = []int{sre}
		}
		id := created("/", body)
		if s.given {
			execSQL(t, wide, `INSERT INTO dash_dashboard_grants (dashboard_id, kind, principal, origin, level, created_by)
				VALUES ($1, 'team', $2, 'share', 'view', 'u-writer'), ($1, 'user', 'u-given', 'share', 'edit', 'u-writer'), ($1, 'user', 'u-line', 'share', 'edit', 'u-writer')`, id, zzz)
		}
		d.Metadata.ID, d.Metadata.Version = id, 1
		return id, d
	}
	library := map[string]map[string]any{"/library-panels": {"panel": libPanel("up")}, "/library-variables": {"variable": queryVariable("up")}}
	itemBody := func(kind string) map[string]any {
		body := map[string]any{"name": name(), "folder": "team-a", "cluster": "c1", "visibility": "shared"}
		for k, v := range library[kind] {
			body[k] = v
		}
		return body
	}
	playlist := func() map[string]any {
		id, _ := dashboard(0)
		return map[string]any{"name": name(), "cluster": "c1", "visibility": "shared", "interval_seconds": 30, "dashboards": []string{id}}
	}
	note := map[string]any{"time": "2026-12-30T00:00:00Z", "text": "x"}

	type call struct {
		path string
		body any
	}
	// a route's calls, made anew for each request: of the dashboard of a state, or of none
	type route struct {
		states  int
		call    func(state int) call
		refused bool // on the held row: somebody must be answered 409, nobody is let through
	}
	plain := func(path string) route { return route{states: 1, call: func(int) call { return call{path: path} }} }
	sends := func(f func() call) route { return route{states: 1, call: func(int) call { return f() }} }
	// of is a route of one dashboard: tail follows its id, prepare leaves it as the route needs it
	ofOne := func(tail string, body any, prepare ...func(id string)) route {
		return route{states: len(states), call: func(s int) call {
			id, _ := dashboard(s)
			for _, p := range prepare {
				p(id)
			}
			return call{"/" + id + tail, body}
		}}
	}
	save := func(change func(d *model.Dashboard, body map[string]any), prepare ...func(id string)) route {
		return route{states: len(states), call: func(s int) call {
			id, d := dashboard(s)
			for _, p := range prepare {
				p(id)
			}
			body := map[string]any{}
			change(&d, body)
			body["dashboard"] = d
			return call{"/" + id, body}
		}}
	}
	noted := func(body any) route {
		return route{states: len(states), call: func(s int) call {
			id, _ := dashboard(s)
			of := uuid.NewString()
			execSQL(t, wide, `INSERT INTO dash_annotations (id, dashboard_id, at_time, text, author_user_id) VALUES ($1, $2, now(), 'x', 'u-writer')`, of, id)
			return call{"/" + id + "/annotations/" + of, body}
		}}
	}
	// item is a route of a library panel or variable the owner made
	item := func(kind, tail string, change map[string]any) route {
		return sends(func() call {
			made := itemBody(kind)
			id := created(kind, made)
			var body any
			if change != nil {
				made["version"] = 1
				for k, v := range change {
					made[k] = v
				}
				body = made
			}
			if tail == "/owner" {
				body = map[string]any{"owner_user_id": "u-keep"}
			}
			return call{kind + "/" + id + tail, body}
		})
	}
	ofPlaylist := func(change bool) route {
		return sends(func() call {
			made := playlist()
			path := "/playlists/" + created("/playlists", made)
			if !change {
				return call{path: path}
			}
			made["version"], made["interval_seconds"] = 1, 60
			return call{path, made}
		})
	}
	ofView := func(body any) route {
		return sends(func() call {
			return call{"/saved-views/" + created("/saved-views", viewBody(name())), body}
		})
	}
	stale := func(r route) route {
		r.refused = true
		return r
	}
	as := func(visibility string) func(*model.Dashboard, map[string]any) {
		return func(_ *model.Dashboard, b map[string]any) { b["visibility"] = visibility }
	}
	newer := func(id string) { execSQL(t, wide, `UPDATE dash_dashboards SET version = 2 WHERE id = $1`, id) }
	deleted := func(id string) { execSQL(t, wide, `UPDATE dash_dashboards SET deleted_at = now() WHERE id = $1`, id) }
	given := func(id string) {
		execSQL(t, wide, `INSERT INTO dash_dashboard_grants (dashboard_id, kind, principal, origin, level, created_by)
			VALUES ($1, 'user', 'u-member', 'share', 'view', 'u-writer')`, id)
	}
	opened := func(id string) {
		execSQL(t, wide, `INSERT INTO dash_dashboard_grants (dashboard_id, kind, principal, origin, level, created_by, expires_at)
			VALUES ($1, 'user', 'u-manager', 'admin', 'edit', 'u-manager', now() + interval '1 hour')`, id)
	}
	grafana := func() map[string]any {
		return map[string]any{"grafana": json.RawMessage(readFixture(t, "edge-cases.json")), "folder": "team-a", "cluster": "c1", "visibility": "shared"}
	}
	line := "/folders/" + list + "/grants/user/u-nobody"
	execSQL(t, wide, `INSERT INTO auth_users (id, name, email, password_hash) VALUES ('u-nobody', 'n', 'n@x', 'x')`)

	// a route with no calls is left out, for the reason beside it
	var left route
	routes := map[string][]route{
		"GET /":                                 {plain("/")},
		"POST /":                                {sends(func() call { return call{"/", map[string]any{"dashboard": doc(name()), "visibility": "shared"}} })},
		"GET /panels":                           {plain("/panels?cluster=c1&expr=secret_metric_in_a_query_total")},
		"POST /validate":                        {sends(func() call { return call{"/validate", doc(name())} })},
		"POST /import/preview":                  {sends(func() call { return call{"/import/preview", grafana()} })},
		"POST /import":                          {sends(func() call { return call{"/import", grafana()} })},
		"GET /import/grafana-com":               {left}, // off without a client of grafana.com
		"POST /import/grafana-com":              {left}, // the same; what it stores goes the way of /import
		"GET /{id}":                             {ofOne("", nil)},
		"GET /{id}/scope":                       {ofOne("/scope", nil)},
		"GET /{id}/versions":                    {ofOne("/versions", nil)},
		"GET /{id}/versions/{version}":          {ofOne("/versions/1", nil)},
		"GET /{id}/export":                      {ofOne("/export", nil)},
		"POST /{id}/versions/{version}/restore": {ofOne("/versions/1/restore", nil)},
		"PUT /{id}": {
			save(func(d *model.Dashboard, _ map[string]any) { d.Metadata.Title += " again" }),
			save(as("private")), stale(save(as("private"), newer)), save(as("shared")), stale(save(as("shared"), newer)),
			save(func(d *model.Dashboard, b map[string]any) { d.Metadata.Folder, b["confirm_widen"] = "free", true }),
			save(func(_ *model.Dashboard, b map[string]any) { b["edit_access"] = "owner" }),
		},
		"PATCH /{id}":                            {ofOne("", map[string]any{"version": 1, "operations": []map[string]any{{"op": "replace", "path": "/metadata/title", "value": "P"}}})},
		"DELETE /{id}":                           {ofOne("", nil)},
		"POST /{id}/undelete":                    {ofOne("/undelete", nil, deleted)},
		"GET /trash":                             {plain("/trash")},
		"GET /{id}/annotations":                  {ofOne("/annotations", nil)},
		"POST /{id}/annotations":                 {ofOne("/annotations", note)},
		"PUT /{id}/annotations/{annotation}":     {noted(note)},
		"DELETE /{id}/annotations/{annotation}":  {noted(nil)},
		"GET /people":                            {plain("/people?q=u-")},
		"GET /teams":                             {plain("/teams")},
		"GET /{id}/access":                       {ofOne("/access", nil)},
		"PUT /{id}/grants/{kind}/{principal}":    {ofOne("/grants/team/"+zzz, map[string]any{"level": "view"})},
		"DELETE /{id}/grants/{kind}/{principal}": {ofOne("/grants/user/u-member", nil, given)},
		"GET /managed":                           {plain("/managed")},
		"POST /{id}/admin-access":                {ofOne("/admin-access", nil)},
		"DELETE /{id}/admin-access":              {ofOne("/admin-access", nil, opened)},
		"PUT /{id}/owner":                        {ofOne("/owner", map[string]any{"owner_user_id": "u-keep"})},
		"GET /folders":                           {plain("/folders")},
		"POST /folders":                          {sends(func() call { return call{"/folders", map[string]any{"path": "made/" + name()}} })},
		"GET /folders/{id}":                      {plain("/folders/" + list)},
		"DELETE /folders/{id}": {sends(func() call {
			f, err := pg.CreateFolder(t.Context(), "gone/"+name(), admin.UserID)
			if err != nil {
				t.Fatal(err)
			}
			return call{path: "/folders/" + f.ID}
		})},
		"PUT /folders/{id}/grants/{kind}/{principal}": {sends(func() call { return call{line, map[string]any{"level": "view"}} })},
		"DELETE /folders/{id}/grants/{kind}/{principal}": {sends(func() call {
			execSQL(t, wide, `INSERT INTO dash_folder_grants (folder_id, kind, principal, level, created_by) VALUES ($1, 'user', 'u-nobody', 'view', 'u-admin') ON CONFLICT DO NOTHING`, list)
			return call{path: line}
		})},
		"GET /library-panels":               {plain("/library-panels")},
		"POST /library-panels":              {sends(func() call { return call{"/library-panels", itemBody("/library-panels")} })},
		"GET /library-panels/{id}":          {item("/library-panels", "", nil)},
		"GET /library-panels/{id}/uses":     {item("/library-panels", "/uses", nil)},
		"PUT /library-panels/{id}":          {item("/library-panels", "", map[string]any{}), item("/library-panels", "", map[string]any{"folder": "free", "confirm_widen": true})},
		"DELETE /library-panels/{id}":       {item("/library-panels", "", nil)},
		"PUT /library-panels/{id}/owner":    {item("/library-panels", "/owner", nil)},
		"GET /library-variables":            {plain("/library-variables")},
		"POST /library-variables":           {sends(func() call { return call{"/library-variables", itemBody("/library-variables")} })},
		"GET /library-variables/{id}":       {item("/library-variables", "", nil)},
		"GET /library-variables/{id}/uses":  {item("/library-variables", "/uses", nil)},
		"PUT /library-variables/{id}":       {item("/library-variables", "", map[string]any{}), item("/library-variables", "", map[string]any{"folder": "free", "confirm_widen": true})},
		"DELETE /library-variables/{id}":    {item("/library-variables", "", nil)},
		"PUT /library-variables/{id}/owner": {item("/library-variables", "/owner", nil)},
		"GET /playlists":                    {plain("/playlists")},
		"POST /playlists":                   {sends(func() call { return call{"/playlists", playlist()} })},
		"GET /playlists/{id}":               {ofPlaylist(false)},
		"PUT /playlists/{id}":               {ofPlaylist(true)},
		"DELETE /playlists/{id}":            {ofPlaylist(false)},
		"GET /saved-views":                  {plain("/saved-views?signal=logs&cluster=c1")},
		"POST /saved-views":                 {sends(func() call { return call{"/saved-views", viewBody(name())} })},
		"GET /saved-views/{view}":           {ofView(nil)},
		"PATCH /saved-views/{view}":         {ofView(map[string]any{"title": "renamed"})},
		"DELETE /saved-views/{view}":        {ofView(nil)},
		"GET /recent":                       {plain("/recent")},
		"PUT /{id}/star":                    {ofOne("/star", nil)},
		"DELETE /{id}/star":                 {ofOne("/star", nil)},
		"GET /templates":                    {plain("/templates")},
		"POST /ai-feedback":                 {sends(func() call { return call{"/ai-feedback", feedbackBody(map[string]any{"answer_id": uuid.NewString()})} })},
		"GET /ai-feedback/summary":          {plain("/ai-feedback/summary")},
		"GET /temporary":                    {left}, // the settings' limits, no database
		"GET /provisioning/status":          {left}, // the scans are off here
		"POST /provisioning/reload":         {left}, // the same; a scan's writes ask of no person
	}

	var registered []string
	// every route there is: the ones a setting turns on too
	all := chi.NewRouter()
	(&API{GrafanaCom: unasked{}, Temporary: &Temporary{}}).Routes(all, func(next http.Handler) http.Handler { return next })
	if err := chi.Walk(all, func(method, path string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		registered = append(registered, method+" "+path)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for _, key := range registered {
		if _, ok := routes[key]; !ok {
			t.Errorf("%s is registered and not in this test's table: add the calls that walk it", key)
		}
	}
	for key, of := range routes {
		if !slices.Contains(registered, key) {
			t.Errorf("%s is in this test's table and not registered", key)
			continue
		}
		method, _, _ := strings.Cut(key, " ")
		for i, r := range of {
			if r.call == nil {
				continue
			}
			taken := false
			var waited []string
		asking:
			for s := range r.states {
				for _, p := range people {
					c := r.call(s)
					ctx, cancel := context.WithTimeout(t.Context(), time.Second)
					rec := one.doContext(ctx, p, method, c.path, c.body)
					stuck := ctx.Err() != nil
					cancel()
					one.rows.take()
					if r.refused {
						taken = taken || rec.Code == http.StatusConflict
					} else {
						taken = taken || rec.Code < http.StatusMultipleChoices
					}
					if stuck {
						// one is enough to fail on: each waits its whole second
						waited = append(waited, fmt.Sprintf("by %s on state %d = %d", p.UserID, s, rec.Code))
						break asking
					}
				}
			}
			switch {
			case len(waited) > 0:
				t.Errorf("%s (call %d) waited for a second connection: %s", key, i, waited[0])
			case !taken:
				t.Errorf("%s (call %d): nobody reached what it asks for, so the route was not walked", key, i)
			}
		}
	}
}
