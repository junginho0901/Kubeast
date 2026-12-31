package api

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// foldersOn is the API with folder lists on pool, and a folder "team-a" whose list names team "sre" (noTeam's here)
// with level and nobody else.
func foldersOn(t *testing.T, pool *pgxpool.Pool, level string) *harness {
	t.Helper()
	execSQL(t, pool, `INSERT INTO organizations (name, type) VALUES ('sre', 'team')`)
	execSQL(t, pool, `INSERT INTO auth_users (id, name, email, password_hash, team) VALUES ($1, 'In', 'in@example.com', 'x', 'sre')`, noTeam.UserID)
	var team int
	if err := pool.QueryRow(t.Context(), `SELECT id FROM organizations WHERE type = 'team' AND name = 'sre'`).Scan(&team); err != nil {
		t.Fatal(err)
	}
	pg := store.PG{Pool: pool}
	hs := provisionedHarness(pool, t)
	hs.api.Folders = pg
	list, err := pg.CreateFolder(t.Context(), "team-a", admin.UserID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pg.PutFolderGrant(t.Context(), list.ID, store.FolderGrant{Kind: store.GrantTeam, Principal: strconv.Itoa(team), Level: level, CreatedBy: admin.UserID}, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := pg.RemoveFolderGrant(t.Context(), list.ID, store.GrantEveryone, "", nil); err != nil {
		t.Fatal(err)
	}
	return hs
}

// A write judges on the folder lists while it holds a connection: it may not wait for a second one, or as many writes as
// the pool is wide stop each other.
func TestPostgres_WritesUnderATeamLineDoNotWaitOnThePool(t *testing.T) {
	wide := freshMigratedDatabase(t)
	cfg := wide.Config().Copy()
	cfg.MaxConns = 2
	pool, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	hs := foldersOn(t, pool, store.LevelEdit)
	member := auth.TokenPayload{UserID: noTeam.UserID, Email: noTeam.Email, Perms: writer.Perms}

	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	var wg sync.WaitGroup
	codes := make(chan int, 8)
	for _, name := range []string{"a", "b", "c", "d", "e", "f", "g", "h"} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			codes <- hs.doContext(ctx, member, http.MethodPost, "/", map[string]any{"dashboard": doc(name), "visibility": "shared"}).Code
		}()
	}
	wg.Wait()
	close(codes)
	for code := range codes {
		if code != http.StatusCreated {
			t.Errorf("create = %d", code)
		}
	}
}

// An undelete judges on the team lines of the row it holds. It reads the person's teams before, also with no folder
// list anywhere, or as many undeletes as the pool is wide stop each other.
func TestPostgres_UndeletesUnderATeamGrantDoNotWaitOnThePool(t *testing.T) {
	wide := freshMigratedDatabase(t)
	cfg := wide.Config().Copy()
	cfg.MaxConns = 2
	pool, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	execSQL(t, pool, `INSERT INTO organizations (name, type) VALUES ('sre', 'team')`)
	execSQL(t, pool, `INSERT INTO auth_users (id, name, email, password_hash, team) VALUES ($1, 'In', 'in@example.com', 'x', 'sre')`, noTeam.UserID)
	hs := provisionedHarness(pool, t)
	member := auth.TokenPayload{UserID: noTeam.UserID, Email: noTeam.Email, Perms: writer.Perms}
	var ids []string
	for _, name := range []string{"a", "b", "c", "d", "e", "f", "g", "h"} {
		id := hs.create(writer, doc(name), "private").Dashboard.Metadata.ID
		execSQL(t, pool, `INSERT INTO dash_dashboard_grants (dashboard_id, kind, principal, origin, level, created_by)
			SELECT $1, 'team', id::text, 'share', 'edit', $2 FROM organizations WHERE type = 'team' AND name = 'sre'`, id, writer.UserID)
		if rec := hs.do(writer, http.MethodDelete, "/"+id, nil); rec.Code != http.StatusNoContent {
			t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
		}
		ids = append(ids, id)
	}

	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	var wg sync.WaitGroup
	codes := make(chan int, len(ids))
	for _, id := range ids {
		wg.Add(1)
		go func() {
			defer wg.Done()
			codes <- hs.doContext(ctx, member, http.MethodPost, "/"+id+"/undelete", nil).Code
		}()
	}
	wg.Wait()
	close(codes)
	for code := range codes {
		if code != http.StatusOK {
			t.Errorf("undelete = %d", code)
		}
	}
}

// What the API passes to the lists' SQL: the folder texts hidden from and opened to the viewer.
func TestPostgres_TheListsOfTheAPIHoldToTheFolderLists(t *testing.T) {
	pool := freshMigratedDatabase(t)
	hs := foldersOn(t, pool, store.LevelView)
	d := doc("web")
	id := hs.create(admin, d, "shared").Dashboard.Metadata.ID
	free := doc("free")
	free.Metadata.Folder = "free"
	hs.create(admin, free, "shared")
	panels := "/panels?cluster=c1&expr=secret_metric_in_a_query_total"
	for _, path := range []string{"/", panels} {
		if body := hs.do(noTeam, http.MethodGet, path, nil).Body.String(); !strings.Contains(body, d.Metadata.Title) {
			t.Errorf("GET %s of one in the list = %s", path, body)
		}
		if body := hs.do(reader, http.MethodGet, path, nil).Body.String(); strings.Contains(body, d.Metadata.Title) || !strings.Contains(body, free.Metadata.Title) {
			t.Errorf("GET %s of one not in the list = %s", path, body)
		}
	}
	if rec := hs.do(admin, http.MethodDelete, "/"+id, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
	}
	for who, p := range map[string]auth.TokenPayload{"one with view": noTeam, "one not in the list": reader} {
		if body := hs.do(p, http.MethodGet, "/trash", nil).Body.String(); strings.Contains(body, d.Metadata.Title) {
			t.Errorf("the trash of %s = %s", who, body)
		}
	}
}
