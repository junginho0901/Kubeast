package api

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

func variablesHarnessOn(pool *pgxpool.Pool, t *testing.T) *harness {
	pg := store.PG{Pool: pool}
	hs := &harness{t: t, rows: &rows{}}
	a := &API{Store: pg, Library: pg, LibraryVariables: pg, Trash: pg, TrashKeepDays: 30, Audit: hs.rows,
		Keep: store.Retention{Keep: 50}, NewID: uuid.NewString}
	r := chi.NewRouter()
	a.Routes(r, func(next http.Handler) http.Handler { return next })
	hs.h = r
	return hs
}

// docRollback is the SQL of the upgrade page's way back.
func docRollback(t *testing.T, file string) string {
	t.Helper()
	b, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	_, rest, ok := strings.Cut(string(b), "```sql\n")
	sql, _, ok2 := strings.Cut(rest, "```")
	if !ok || !ok2 {
		t.Fatal("no SQL block")
	}
	return sql
}

func migrationDown(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile("../../../pkg/dbmigrate/migrations/00063_dash_library_variables.sql")
	if err != nil {
		t.Fatal(err)
	}
	_, down, ok := strings.Cut(string(b), "-- +goose Down\n")
	if !ok {
		t.Fatal("no Down")
	}
	return down
}

func TestPostgres_WhatASaveStoredIsGivenBackItsDefinitionsOnTheWayBack(t *testing.T) {
	en := docRollback(t, "../../../../docs/upgrade-0.10.0.md")
	if ko := docRollback(t, "../../../../docs/ko/upgrade-0.10.0.md"); ko != en {
		t.Fatal("the two pages give different SQL")
	}
	for name, back := range map[string]string{"the upgrade page": en, "the migration's Down": migrationDown(t)} {
		t.Run(name, func(t *testing.T) { rollBack(t, back) })
	}
}

func rollBack(t *testing.T, back string) {
	pool := freshMigratedDatabase(t)
	hs := variablesHarnessOn(pool, t)
	ctx := context.Background()
	shared := hs.makeVariable(writer, "job", "c1", "shared", queryVariable("up"))
	mine := hs.makeVariable(writer, "mine", "c1", "private", queryVariable("mine"))
	lowered := hs.makeVariable(writer, "lowered", "c1", "shared", queryVariable("secret_after_lowering"))

	picked := linkTo("job", shared)
	picked.Current, picked.Hide = json.RawMessage(`{"value":"picked"}`), 1
	open := hs.create(writer, withVariables(doc("open"), picked), "shared").Dashboard.Metadata.ID
	own := hs.create(writer, withVariables(doc("own"), linkTo("mine", mine)), "private").Dashboard.Metadata.ID
	trashed := hs.create(writer, withVariables(doc("trashed"), linkTo("job", shared)), "shared").Dashboard.Metadata.ID
	if rec := hs.do(writer, http.MethodDelete, "/"+trashed, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
	}
	// linked, unlinked, then the library variable made private: its definition must not come to the old version
	past := hs.create(writer, withVariables(doc("past"), linkTo("lowered", lowered)), "shared").Dashboard.Metadata.ID
	e := hs.get(writer, past)
	e.Dashboard.Spec.Variables = nil
	if rec, _ := hs.put(writer, e.Dashboard, "shared"); rec.Code != http.StatusOK {
		t.Fatalf("unlink = %d %s", rec.Code, rec.Body.String())
	}
	low := variableReq("lowered", "c1", "private", queryVariable("secret_after_lowering"))
	low["version"] = 1
	if rec := hs.do(writer, http.MethodPut, "/library-variables/"+lowered.ID, low); rec.Code != http.StatusOK {
		t.Fatalf("lower = %d %s", rec.Code, rec.Body.String())
	}

	// rows kept from files: the page's way back clears the hash of the one it rewrites, so the scan after the next
	// upgrade writes it again
	plain := hs.create(writer, doc("plain"), "shared").Dashboard.Metadata.ID
	execSQL(t, pool, `UPDATE dash_dashboards SET provision_source = 'platform', provision_hash = 'h' WHERE id = ANY($1::uuid[])`, []string{open, plain})

	if _, err := pool.Exec(ctx, back); err != nil {
		t.Fatalf("back: %v", err)
	}
	if strings.HasPrefix(back, "BEGIN;") {
		for id, want := range map[string]bool{open: false, plain: true} {
			var kept bool
			if err := pool.QueryRow(ctx, `SELECT provision_hash IS NOT NULL FROM dash_dashboards WHERE id = $1`, id).Scan(&kept); err != nil || kept != want {
				t.Errorf("hash of %s kept = %v %v, want %v", id, kept, err, want)
			}
		}
	}

	variablesOf := func(query, id string) []model.Variable {
		t.Helper()
		var raw []byte
		if err := pool.QueryRow(ctx, query, id).Scan(&raw); err != nil {
			t.Fatal(err)
		}
		var out []model.Variable
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	const now = `SELECT spec->'variables' FROM dash_dashboards WHERE id = $1`
	const first = `SELECT document->'spec'->'variables' FROM dash_versions WHERE dashboard_id = $1 AND version = 1`
	for name, c := range map[string]struct{ query, id, expr string }{
		"open": {now, open, "up"}, "open v1": {first, open, "up"}, "private": {now, own, "mine"}, "private v1": {first, own, "mine"},
		"trash": {now, trashed, "up"}, "trash v1": {first, trashed, "up"},
	} {
		vars := variablesOf(c.query, c.id)
		if len(vars) != 1 || vars[0].Library != nil || vars[0].Query == nil || vars[0].Query.Expr != c.expr {
			t.Errorf("%s = %+v", name, vars)
			continue
		}
		d := doc("checked")
		d.Spec.Variables = vars
		if problems := model.Validate(&d); len(problems) > 0 {
			t.Errorf("%s: %+v", name, problems)
		}
	}
	if v := variablesOf(now, open)[0]; v.Name != "job" || v.Hide != 1 || !strings.Contains(string(v.Current), "picked") {
		t.Errorf("the dashboard's own = %+v", v)
	}
	if v := variablesOf(first, past)[0]; v.Library == nil || v.Query != nil {
		t.Errorf("a lowered definition came to a shared dashboard's old version: %+v", v)
	}
}
