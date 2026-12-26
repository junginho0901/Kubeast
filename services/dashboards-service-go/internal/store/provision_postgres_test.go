package store

import (
	"context"
	"os"
	"reflect"
	"strings"
	"testing"
)

// Down drops the columns and Up again, with rows there: a row whose owner is a source gets its source back, and no
// person's row gets one.
func TestPostgres_DownAndUpKeepARowsSourceByItsOwner(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	b, err := os.ReadFile("../../../pkg/dbmigrate/migrations/00064_dash_provisioning.sql")
	if err != nil {
		t.Fatal(err)
	}
	up, down, ok := strings.Cut(string(b), "-- +goose Down\n")
	if !ok {
		t.Fatal("no Down")
	}
	ids := map[string]string{}
	// a person's id is a UUID: an Up that took a source from any owner would show here
	const person = "7c9f1f2e-5b0a-4a53-9a3e-1d2f3a4b5c6d"
	for name, owner := range map[string]string{"filed": person, "trashed": person, "persons": person} {
		d, err := s.Create(ctx, Dashboard{Doc: testDoc(name, "a"), Owner: owner, Visibility: Shared}, "", keepAll)
		if err != nil {
			t.Fatal(err)
		}
		ids[name] = d.Doc.Metadata.ID
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := s.Pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	for _, name := range []string{"filed", "trashed"} {
		exec(`UPDATE dash_dashboards SET owner_user_id = 'provisioner:platform', provision_source = 'platform', provision_hash = 'h', provision_missing_since = now() WHERE id = $1`, ids[name])
	}
	exec(`UPDATE dash_dashboards SET deleted_at = now() WHERE id = $1`, ids["trashed"])

	exec(down)
	var columns int
	if err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns WHERE table_name = 'dash_dashboards' AND column_name LIKE 'provision%'`).Scan(&columns); err != nil || columns != 0 {
		t.Fatalf("after Down: %d columns %v", columns, err)
	}
	exec(up)
	exec(up) // an Up run again changes nothing

	platform := "platform"
	for name, want := range map[string]*string{"filed": &platform, "trashed": &platform, "persons": nil} {
		var source *string
		var cleared bool
		if err := s.Pool.QueryRow(ctx, `SELECT provision_source, provision_hash IS NULL AND provision_missing_since IS NULL
			FROM dash_dashboards WHERE id = $1`, ids[name]).Scan(&source, &cleared); err != nil || !reflect.DeepEqual(source, want) || !cleared {
			t.Errorf("%s: source %v, cleared %v, %v", name, source, cleared, err)
		}
	}
	var index int
	if err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM pg_indexes WHERE indexname = 'dash_dashboards_provision'`).Scan(&index); err != nil || index != 1 {
		t.Errorf("index = %d %v", index, err)
	}
	d, err := s.Get(ctx, ids["filed"])
	if err != nil || d.Provision == nil || d.Provision.Source != "platform" {
		t.Fatalf("read = %+v %v", d.Provision, err)
	}
}
