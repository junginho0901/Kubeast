package store

import (
	"context"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// afterPaths runs run once, after the first statement of FolderRules.
type afterPaths struct {
	once sync.Once
	run  func()
}

type pathsQuery struct{}

func (a *afterPaths) TraceQueryStart(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryStartData) context.Context {
	return context.WithValue(ctx, pathsQuery{}, strings.Contains(d.SQL, "path FROM dash_folders ORDER BY"))
}

func (a *afterPaths) TraceQueryEnd(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryEndData) {
	if of, _ := ctx.Value(pathsQuery{}).(bool); of {
		a.once.Do(a.run)
	}
}

// A list made between the two statements of a read, open to everyone, lends its lines to no list read before it.
func TestPostgres_AListMadeDuringAReadOpensNoOther(t *testing.T) {
	base := freshMigratedDatabase(t)
	exec := func(q string) {
		if _, err := base.Exec(context.Background(), q); err != nil {
			t.Error(err)
		}
	}
	exec(`INSERT INTO dash_folders (id, path, created_by) VALUES ('00000000-0000-4000-8000-000000000001', 'a', 'x')`)
	ran := false
	after := &afterPaths{run: func() {
		ran = true
		exec(`INSERT INTO dash_folders (id, path, created_by) VALUES ('00000000-0000-4000-8000-000000000002', 'b', 'x')`)
		exec(`INSERT INTO dash_folder_grants (folder_id, kind, principal, level, created_by) VALUES ('00000000-0000-4000-8000-000000000002', 'everyone', '', 'edit', 'x')`)
	}}
	cfg := base.Config().Copy()
	cfg.ConnConfig.Tracer = after
	pool, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	got, err := PG{Pool: pool}.FolderRules(t.Context(), "u")
	if err != nil || !ran {
		t.Fatalf("err %v, ran %v", err, ran)
	}
	if len(got) != 1 || got[0].Path != "a" || !got[0].Narrowed() {
		t.Fatalf("the list with no line was opened: %+v", got)
	}
}
