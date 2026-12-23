package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/dbmigrate"
)

// Runs against PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (as internal/store; skipped when unset): a throwaway
// database migrated with the real migrations, dropped after.
const testDatabaseURLEnv = "DBMIGRATE_TEST_DATABASE_URL"

func freshMigratedDatabase(t *testing.T) *pgxpool.Pool {
	t.Helper()
	raw := os.Getenv(testDatabaseURLEnv)
	if raw == "" {
		t.Skipf("%s not set: needs a PostgreSQL server", testDatabaseURLEnv)
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, raw)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	name := fmt.Sprintf("dash_api_test_%d", time.Now().UnixNano())
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		t.Fatalf("create database: %v", err)
	}
	u, _ := url.Parse(raw)
	u.Path = "/" + name
	pool, err := pgxpool.New(ctx, u.String())
	if err != nil {
		t.Fatalf("pool: %v", err)
	}
	t.Cleanup(func() {
		pool.Close()
		_, _ = admin.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)")
		admin.Close(ctx)
	})
	if _, err := dbmigrate.Up(ctx, pool); err != nil {
		t.Fatalf("migrations: %v", err)
	}
	return pool
}

// newHarnessOn is the API on st; its store field stays nil.
func newHarnessOn(t *testing.T, st store.Store) *harness {
	t.Helper()
	hs := &harness{t: t, rows: &rows{}}
	library, _ := st.(store.LibraryStore)
	a := &API{Store: st, Library: library, Audit: hs.rows, Keep: store.Retention{Keep: 50, MaxAge: 30 * 24 * time.Hour}, NewID: uuid.NewString}
	r := chi.NewRouter()
	a.Routes(r, func(next http.Handler) http.Handler { return next })
	hs.h = r
	return hs
}

// On PostgreSQL, which gives a dashboard back through jsonb (each object's keys in its own order), an import answers,
// exports in each format and imports back as it does in memory.
func TestPostgres_AnImportExportsAndImportsBackAsInMemory(t *testing.T) {
	onPG := newHarnessOn(t, store.PG{Pool: freshMigratedDatabase(t)})
	inMem := newHarness(t)
	for i, f := range []string{
		"edge-cases.json", "library-panels.json", "corpus/kube-prometheus/apiserver.json", "corpus/node-exporter-full/node-exporter-full.json",
		"corpus/grafana-13.3.0-v1-resource/kube-prometheus__nodes.json", "grafana-13.3.0-v2/native/v2-features.v2.json",
		"grafana-13.3.0-v2/native/v2-features.v2beta1.json", "grafana-13.3.0-v2/native/v2-tabs-nested.v2.json",
		"grafana-13.3.0-v2/native/v2-rows-mixed.v2.json",
	} {
		body := map[string]any{"grafana": json.RawMessage(readFixture(t, f)), "folder": fmt.Sprintf("first-%d", i), "cluster": "c1"}
		recPG, pg := onPG.importDoc(writer, body)
		recMem, mem := inMem.importDoc(writer, body)
		if recPG.Code != http.StatusCreated || recMem.Code != http.StatusCreated {
			t.Fatalf("%s: import = %d %.300s / %d", f, recPG.Code, recPG.Body.String(), recMem.Code)
		}
		if diff := differ(t, asImported(pg.Dashboard), asImported(mem.Dashboard)); len(diff) > 0 {
			t.Errorf("%s: the stored dashboard differs at %v", f, diff)
		}
		if diff := differ(t, pg.Report, mem.Report); len(diff) > 0 {
			t.Errorf("%s: the report differs at %v", f, diff)
		}
		for format := range exporters {
			recPG, outPG := onPG.export(writer, pg.Dashboard.Metadata.ID, format)
			recMem, outMem := inMem.export(writer, mem.Dashboard.Metadata.ID, format)
			if recPG.Code != http.StatusOK || recMem.Code != http.StatusOK {
				t.Errorf("%s %s: export = %d %.300s / %d", f, format, recPG.Code, recPG.Body.String(), recMem.Code)
				continue
			}
			if diff := differ(t, outPG.Grafana, outMem.Grafana); len(diff) > 0 {
				t.Errorf("%s %s: the export differs at %v", f, format, diff)
			}
			if diff := differ(t, outPG.Report, outMem.Report); len(diff) > 0 {
				t.Errorf("%s %s: the export's report differs at %v: %+v / %+v", f, format, diff, outPG.Report, outMem.Report)
			}
			again := map[string]any{"grafana": outPG.Grafana, "folder": fmt.Sprintf("again-%d-%s", i, format), "cluster": "c1"}
			recPG, backPG := onPG.importDoc(writer, again)
			recMem, backMem := inMem.importDoc(writer, again)
			if recPG.Code != http.StatusCreated || recMem.Code != http.StatusCreated {
				t.Errorf("%s %s: import of the export = %d %.300s / %d", f, format, recPG.Code, recPG.Body.String(), recMem.Code)
				continue
			}
			if diff := differ(t, asImported(backPG.Dashboard), asImported(backMem.Dashboard)); len(diff) > 0 {
				t.Errorf("%s %s: imports back differently at %v", f, format, diff)
			}
		}
	}
	if n := len(onPG.rows.take()); n != 9*5 {
		t.Fatalf("%d audit rows, want one per import (45)", n)
	}
}
