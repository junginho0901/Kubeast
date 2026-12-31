package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/provision"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

const strayField = "kubeast_unknown_field"

// Every write route on the router: a body naming a field its handler does not read is refused naming that field, and a
// route that reads no body takes an empty body and {}. A new write route goes into the table or the test fails.
func TestEveryWriteRouteRefusesAFieldItDoesNotRead(t *testing.T) {
	d := doc("fields")
	own := map[string]any{
		"POST /validate":                                 d,
		"POST /":                                         map[string]any{"dashboard": d, "visibility": "private"},
		"POST /import":                                   map[string]any{"grafana": map[string]any{"title": "t", "panels": []any{}}},
		"POST /import/preview":                           map[string]any{"grafana": map[string]any{"title": "t", "panels": []any{}}},
		"PUT /{id}":                                      map[string]any{"dashboard": d, "message": "m"},
		"PATCH /{id}":                                    map[string]any{"version": 1, "operations": []any{}, "message": "m"},
		"POST /{id}/versions/{version}/restore":          map[string]any{"message": "m"},
		"DELETE /{id}":                                   nil,
		"POST /{id}/undelete":                            nil,
		"POST /library-panels":                           map[string]any{"name": "fields", "cluster": "c1", "panel": d.Spec.Panels["req-rate"]},
		"PUT /library-panels/{id}":                       map[string]any{"name": "fields", "cluster": "c1", "panel": d.Spec.Panels["req-rate"], "version": 1},
		"DELETE /library-panels/{id}":                    nil,
		"POST /library-variables":                        map[string]any{"name": "fields", "cluster": "c1", "variable": queryVariable("up")},
		"PUT /library-variables/{id}":                    map[string]any{"name": "fields", "cluster": "c1", "variable": queryVariable("up"), "version": 1},
		"DELETE /library-variables/{id}":                 nil,
		"POST /playlists":                                map[string]any{"name": "fields", "cluster": "c1", "dashboards": []string{}},
		"PUT /playlists/{id}":                            map[string]any{"name": "fields", "cluster": "c1", "dashboards": []string{}, "version": 1},
		"DELETE /playlists/{id}":                         nil,
		"POST /{id}/annotations":                         map[string]any{"time": "2026-12-01T10:00:00Z", "text": "fields"},
		"PUT /{id}/annotations/{annotation}":             map[string]any{"time": "2026-12-01T10:00:00Z", "text": "fields"},
		"DELETE /{id}/annotations/{annotation}":          nil,
		"PUT /{id}/grants/{kind}/{principal}":            map[string]any{"level": "view"},
		"DELETE /{id}/grants/{kind}/{principal}":         nil,
		"POST /{id}/admin-access":                        nil,
		"DELETE /{id}/admin-access":                      nil,
		"PUT /{id}/owner":                                map[string]any{"owner_user_id": writer.UserID}, // its owner already: nothing moves
		"PUT /library-panels/{id}/owner":                 map[string]any{"owner_user_id": writer.UserID},
		"PUT /library-variables/{id}/owner":              map[string]any{"owner_user_id": writer.UserID},
		"POST /folders":                                  map[string]any{"path": "team"},
		"DELETE /folders/{id}":                           nil,
		"PUT /folders/{id}/grants/{kind}/{principal}":    map[string]any{"level": "view"},
		"DELETE /folders/{id}/grants/{kind}/{principal}": nil,
		"POST /saved-views":                              map[string]any{"cluster": "c1", "signal": "logs", "title": "fields", "state": map[string]any{}},
		"PATCH /saved-views/{view}":                      map[string]any{"title": "fields"},
		"DELETE /saved-views/{view}":                     nil,
		"PUT /{id}/star":                                 nil,
		"DELETE /{id}/star":                              nil,
		"POST /provisioning/reload":                      nil,
		"POST /ai-feedback":                              map[string]any{"cluster": "c1", "surface": "editor", "task": "explain_panel", "answer_id": "00000000-0000-4000-8000-0000000000a1", "value": "up"},
	}
	hs, _ := marksHarness(t)
	hs.api.AIFeedback = newMemAIFeedback()
	id := hs.create(writer, d, "private").Dashboard.Metadata.ID
	// the library panel routes' {id} is a library panel's: one of the dashboard's id is stored for them
	if _, err := hs.lib.LibraryCreate(context.Background(), store.LibraryPanel{ID: id, Name: "seed", Cluster: "c1", Owner: writer.UserID,
		Visibility: store.Private, Panel: d.Spec.Panels["req-rate"]}); err != nil {
		t.Fatal(err)
	}
	if _, err := hs.vars.LibraryVariableCreate(context.Background(), store.LibraryVariable{ID: id, Name: "seed", Cluster: "c1", Owner: writer.UserID,
		Visibility: store.Private, Variable: queryVariable("up")}); err != nil {
		t.Fatal(err)
	}
	if _, err := hs.pl.PlaylistCreate(context.Background(), store.Playlist{ID: id, Name: "seed", Cluster: "c1", Owner: writer.UserID, Visibility: store.Private, IntervalSeconds: 60}); err != nil {
		t.Fatal(err)
	}
	// the saved view routes' {view} is a view of the writer's: one is made through the route
	var view struct {
		ID string `json:"id"`
	}
	if rec := hs.do(writer, http.MethodPost, "/saved-views", map[string]any{"cluster": "c1", "signal": "logs", "title": "seed", "state": map[string]any{}}); rec.Code != http.StatusCreated ||
		json.Unmarshal(rec.Body.Bytes(), &view) != nil {
		t.Fatalf("seed view = %d %s", rec.Code, rec.Body.String())
	}
	fill := strings.NewReplacer("{id}", id, "{version}", "1", "{annotation}", "00000000-0000-4000-8000-0000000000aa", "{view}", view.ID, "{kind}", "user", "{principal}", reader.UserID)
	// a list under the id the routes are walked with
	hs.folders.lists = []store.Folder{{ID: id, Path: "seed"}}
	refusedForField := func(body string) bool {
		return strings.Contains(body, `unknown field \"`+strayField+`\"`)
	}
	seen := map[string]bool{}
	err := chi.Walk(hs.h.(chi.Routes), func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if method == http.MethodGet || method == http.MethodHead || method == http.MethodOptions {
			return nil
		}
		key := method + " " + strings.TrimSuffix(route, "/")
		if route == "/" {
			key = method + " /"
		}
		seen[key] = true
		fields, known := own[key]
		if !known {
			t.Errorf("%s is a write route with no body listed here", key)
			return nil
		}
		path := fill.Replace(route)
		caller := writer
		if strings.HasPrefix(route, "/folders") || key == "POST /{id}/admin-access" {
			caller = admin // the installation's administrator alone makes a list, an administrator alone opens
		}
		if fields == nil {
			who := caller
			if route == "/provisioning/reload" { // asked of admin.dashboards.provisioning, while the files are on
				who, hs.api.Provisioning = admin, &provision.Runner{}
			}
			if rec := hs.do(who, method, path, `{"`+strayField+`":1}`); rec.Code != http.StatusBadRequest || !refusedForField(rec.Body.String()) {
				t.Errorf("%s with a field = %d %s", key, rec.Code, rec.Body.String())
			}
			return nil
		}
		raw, err := json.Marshal(fields)
		if err != nil {
			t.Fatal(err)
		}
		var withField map[string]json.RawMessage
		if err := json.Unmarshal(raw, &withField); err != nil {
			t.Fatal(err)
		}
		withField[strayField] = json.RawMessage(`1`)
		more, err := json.Marshal(withField)
		if err != nil {
			t.Fatal(err)
		}
		if rec := hs.do(caller, method, path, string(more)); !refusedForField(rec.Body.String()) {
			t.Errorf("%s with a field more = %d %s", key, rec.Code, rec.Body.String())
		}
		if rec := hs.do(caller, method, path, string(raw)); refusedForField(rec.Body.String()) {
			t.Errorf("%s with its own fields = %d %s", key, rec.Code, rec.Body.String())
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for key := range own {
		if !seen[key] {
			t.Errorf("%s is listed here and is not on the router", key)
		}
	}
}

// What jsonbody.Decode says that the hand-written read it replaced did not: the refusal's words with no "json:" in
// front of the field, and a value followed by a stray "}", which a More() check lets through.
func TestABodyIsReadThroughJSONBodyDecode(t *testing.T) {
	hs := newHarness(t)
	raw, err := json.Marshal(map[string]any{"dashboard": doc("decoded")})
	if err != nil {
		t.Fatal(err)
	}
	more := string(raw[:len(raw)-1]) + `,"` + strayField + `":1}`
	rec := hs.do(writer, http.MethodPost, "/", more)
	want := `is not a JSON body of this route: unknown field \"` + strayField + `\"`
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), want) {
		t.Errorf("a body with a field more = %d %s, want it to hold %s", rec.Code, rec.Body.String(), want)
	}
	if rec := hs.do(writer, http.MethodPost, "/", string(raw)+"}"); rec.Code != http.StatusBadRequest {
		t.Errorf("a body followed by a stray } = %d %s, want 400", rec.Code, rec.Body.String())
	}
	if rec := hs.do(writer, http.MethodPost, "/", string(raw)); rec.Code != http.StatusCreated {
		t.Errorf("the body itself = %d %s, want 200", rec.Code, rec.Body.String())
	}
}
