package api

import (
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A narrowed folder list holds over the lists, the recent ones, the scope and the open, for a person it names and one it
// does not; a dashboard of another folder stays in the recent ones of both.
func TestPostgres_ANarrowedFolderHoldsOverEveryRead(t *testing.T) {
	pool := freshMigratedDatabase(t)
	hs := foldersOn(t, pool, store.LevelView)
	pg := store.PG{Pool: pool}
	d := doc("web") // in team-a
	id := hs.create(admin, d, "shared").Dashboard.Metadata.ID
	free := doc("free")
	free.Metadata.Folder = "free"
	freeID := hs.create(admin, free, "shared").Dashboard.Metadata.ID
	for _, p := range []auth.TokenPayload{noTeam, reader} {
		for _, x := range []string{id, freeID} {
			if err := pg.StarSet(t.Context(), p.UserID, x); err != nil {
				t.Fatal(err)
			}
			if err := pg.RecentTouch(t.Context(), p.UserID, x); err != nil {
				t.Fatal(err)
			}
		}
	}
	check := func(when string, p auth.TokenPayload, sees bool, folders bool) {
		t.Helper()
		for _, path := range []string{"/", "/?starred=1", "/?stars_first=1", "/?q=web", "/recent"} {
			rec := hs.do(p, http.MethodGet, path, nil)
			body := rec.Body.String()
			if rec.Code != http.StatusOK || strings.Contains(body, id) != sees {
				t.Errorf("%s: %s %s = %d, holds it %v, want %v", when, p.UserID, path, rec.Code, strings.Contains(body, id), sees)
			}
			if path == "/recent" && !strings.Contains(body, freeID) {
				t.Errorf("%s: %s %s does not hold the dashboard of no list: %s", when, p.UserID, path, body)
			}
			if path != "/recent" {
				if strings.Contains(body, `"folders":[]`) != folders {
					t.Errorf("%s: %s %s folders field %v, want %v", when, p.UserID, path, !folders, folders)
				}
			}
		}
		want := http.StatusNotFound
		if sees {
			want = http.StatusOK
		}
		for _, path := range []string{"/" + id + "/scope", "/" + id} {
			if rec := hs.do(p, http.MethodGet, path, nil); rec.Code != want {
				t.Errorf("%s: %s %s = %d, want %d", when, p.UserID, path, rec.Code, want)
			}
		}
	}
	check("narrowed", noTeam, true, false)
	check("narrowed", reader, false, false)
	// the list taken away by hand, the row left stored as "folder": closed to others still
	execSQL(t, pool, `DELETE FROM dash_folders`)
	check("the list gone, the row stored as folder", reader, false, true)
	execSQL(t, pool, `UPDATE dash_dashboards SET visibility = 'shared' WHERE visibility = 'folder'`)
	check("shared again", reader, true, true)
}
