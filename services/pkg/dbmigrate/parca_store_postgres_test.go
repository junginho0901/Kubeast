package dbmigrate

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/stdlib"
)

// 00067 lets a profiles store be a Parca server; Down takes those rows alone and the check back.
func TestPostgresParcaStoreUpDownUp(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	p, err := newProvider(stdlib.OpenDBFromPool(pool))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 67); err != nil {
		t.Fatal(err)
	}
	const store = `INSERT INTO cluster_stores (cluster_id, signal, name, kind, url, cluster_value, is_default) VALUES `
	if _, err := pool.Exec(ctx, `INSERT INTO clusters (id, display_name, mode) VALUES ('c1', 'c1', 'external')`); err != nil {
		t.Fatal(err)
	}
	for _, row := range []string{`('c1','profiles','a','parca','http://a','v',false)`, `('c1','profiles','b','pyroscope','http://b','v',true)`} {
		if _, err := pool.Exec(ctx, store+row); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := p.DownTo(ctx, 66); err != nil {
		t.Fatal(err)
	}
	var names string
	if err := pool.QueryRow(ctx, `SELECT string_agg(name, ',' ORDER BY name) FROM cluster_stores WHERE signal = 'profiles'`).Scan(&names); err != nil || names != "b" {
		t.Fatalf("profile stores after Down = %q, %v", names, err)
	}
	if _, err := pool.Exec(ctx, store+`('c1','profiles','a','parca','http://a','v',false)`); err == nil {
		t.Fatal("a Parca row is saved under the check before")
	}
	if _, err := p.UpTo(ctx, 67); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, store+`('c1','profiles','a','parca','http://a','v',false)`); err != nil {
		t.Fatal(err)
	}
}
