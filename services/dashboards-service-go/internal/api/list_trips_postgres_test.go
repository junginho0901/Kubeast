package api

import (
	"net/http"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

// fiveReads is an API with folder lists served, no list made, and the five reads of a person who may read c1: the
// starred list with rows and without, a search that finds nothing, the recent ones, a dashboard's scope and its open.
func fiveReads(t *testing.T) (hs *harness, pool *pgxpool.Pool, paths []string) {
	t.Helper()
	pool = freshMigratedDatabase(t)
	hs = provisionedHarness(pool, t)
	hs.api.Folders = store.PG{Pool: pool}
	var ids []string
	for _, name := range []string{"one", "two", "three"} {
		rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": doc(name), "visibility": "shared"})
		if rec.Code != http.StatusCreated {
			t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
		}
		var id string
		if err := pool.QueryRow(t.Context(), `SELECT id::text FROM dash_dashboards WHERE slug = $1`, name).Scan(&id); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	pg := store.PG{Pool: pool}
	for _, id := range ids {
		if err := pg.StarSet(t.Context(), reader.UserID, id); err != nil {
			t.Fatal(err)
		}
		if err := pg.RecentTouch(t.Context(), reader.UserID, id); err != nil {
			t.Fatal(err)
		}
	}
	return hs, pool, []string{"/?starred=1", "/?starred=1&tag=none", "/?q=nothing-like-it", "/recent", "/" + ids[0] + "/scope", "/" + ids[0]}
}

func answered(t *testing.T, hs *harness, path string) string {
	t.Helper()
	rec := hs.do(reader, http.MethodGet, path, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("%s = %d %s", path, rec.Code, rec.Body.String())
	}
	return rec.Body.String()
}

// With no folder list anywhere each of these reads takes one connection of the pool, once: a second one is a second
// place in the queue when many ask at once.
func TestPostgres_ReadsWithoutFolderListsTakeOneConnection(t *testing.T) {
	hs, pool, paths := fiveReads(t)
	for _, path := range paths {
		before := pool.Stat().AcquireCount()
		body := answered(t, hs, path)
		if took := pool.Stat().AcquireCount() - before; took != 1 {
			t.Errorf("%s took %d connections", path, took)
		}
		rows := strings.Count(body, `"owner_user_id"`)
		switch path {
		case "/?starred=1", "/recent":
			if rows != 3 {
				t.Errorf("%s = %d rows: %s", path, rows, body)
			}
		case "/?starred=1&tag=none", "/?q=nothing-like-it":
			if rows != 0 {
				t.Errorf("%s = %d rows: %s", path, rows, body)
			}
		}
	}
}

// A list says that no folder has a list with "folders": []. With one made, of a folder that holds none of these
// dashboards, the field is gone, also for a person the list does not name, and nothing else of any answer differs.
func TestPostgres_AFolderListElsewhereChangesNothingButTheFoldersField(t *testing.T) {
	hs, pool, paths := fiveReads(t)
	without := map[string]string{}
	for _, path := range paths {
		without[path] = answered(t, hs, path)
		if listed := strings.HasPrefix(path, "/?"); strings.Contains(without[path], `"folders":[]`) != listed {
			t.Errorf("%s = %s", path, without[path])
		}
	}
	pg := store.PG{Pool: pool}
	list, err := pg.CreateFolder(t.Context(), "elsewhere", admin.UserID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pg.RemoveFolderGrant(t.Context(), list.ID, store.GrantEveryone, "", nil); err != nil {
		t.Fatal(err)
	}
	for _, path := range paths {
		if got, want := answered(t, hs, path), strings.Replace(without[path], `"folders":[],`, "", 1); got != want {
			t.Errorf("%s with a folder list = %s, want %s", path, got, want)
		}
	}
}
