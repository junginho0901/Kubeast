package api

import (
	"context"
	"fmt"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A writer whose edit comes from their own line of the list, in no team the list names: the lists a write holds name the
// team, and the person's teams are read before the row is held, or as many writes as the pool is wide stop each other.
func TestPostgres_WritesByOneInNoTeamOfTheListDoNotWaitOnThePool(t *testing.T) {
	note := map[string]any{"time": "2026-12-30T00:00:00Z", "text": "x"}
	for _, c := range []struct {
		name, method string
		annotation   bool // the dashboard holds one, which the route names
		path         string
		body         any
		want         int
	}{
		{name: "delete", method: http.MethodDelete, want: http.StatusNoContent},
		{name: "annotation create", method: http.MethodPost, path: "/annotations", body: note, want: http.StatusCreated},
		{name: "annotation update", method: http.MethodPut, annotation: true, body: note, want: http.StatusOK},
		{name: "annotation delete", method: http.MethodDelete, annotation: true, want: http.StatusNoContent},
	} {
		t.Run(c.name, func(t *testing.T) {
			wide := freshMigratedDatabase(t)
			cfg := wide.Config().Copy()
			cfg.MaxConns = 2
			pool, err := pgxpool.NewWithConfig(t.Context(), cfg)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(pool.Close)
			foldersOn(t, wide, store.LevelEdit)
			hs := provisionedHarness(pool, t)
			hs.api.Folders = store.PG{Pool: pool}
			who := auth.TokenPayload{UserID: "u-line", Email: "line@example.com", Perms: writer.Perms}
			execSQL(t, wide, `INSERT INTO auth_users (id, name, email, password_hash) VALUES ('u-line', 'Line', 'line@example.com', 'x')`)
			execSQL(t, wide, `INSERT INTO dash_folder_grants (folder_id, kind, principal, level, created_by) SELECT id, 'user', 'u-line', 'edit', 'u-admin' FROM dash_folders`)
			var paths []string
			for i := range 8 {
				id := hs.create(admin, doc(fmt.Sprintf("d%d", i)), "shared").Dashboard.Metadata.ID
				path := "/" + id + c.path
				if c.annotation {
					if rec := hs.do(admin, http.MethodPost, "/"+id+"/annotations", note); rec.Code != http.StatusCreated {
						t.Fatalf("annotation = %d %s", rec.Code, rec.Body.String())
					}
					var of string
					if err := wide.QueryRow(t.Context(), `SELECT id::text FROM dash_annotations WHERE dashboard_id = $1`, id).Scan(&of); err != nil {
						t.Fatal(err)
					}
					path = "/" + id + "/annotations/" + of
				}
				paths = append(paths, path)
			}

			ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
			defer cancel()
			var wg sync.WaitGroup
			codes := make(chan int, len(paths))
			for _, path := range paths {
				wg.Add(1)
				go func() {
					defer wg.Done()
					codes <- hs.doContext(ctx, who, c.method, path, c.body).Code
				}()
			}
			wg.Wait()
			close(codes)
			got := map[int]int{}
			for code := range codes {
				got[code]++
			}
			if got[c.want] != len(paths) {
				t.Errorf("answers = %v, want %d of %d", got, len(paths), c.want)
			}
		})
	}
}
