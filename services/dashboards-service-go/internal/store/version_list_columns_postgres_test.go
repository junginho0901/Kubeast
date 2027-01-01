package store

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"math/rand/v2"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// The versions list reads the version rows' own columns, never a document: a dashboard keeping 50 versions of a large
// document each (50 × 256 KiB) is listed whole by a database role that may not read dash_versions.document at all,
// each version with the cluster of the document it saved, while that role's read of a document is refused.
func TestPostgres_TheVersionListOfFiftyLargeVersionsReadsNoDocument(t *testing.T) {
	ctx := context.Background()
	pool := freshMigratedDatabase(t)
	s := PG{Pool: pool}
	clusterOf := func(version int) string { return []string{"c1", "c2", "*"}[(version-1)%3] }
	large := func(d *Dashboard, version int) {
		p := d.Doc.Spec.Panels["req-rate"]
		p.Description = randomHex(256<<10, uint64(version))
		d.Doc.Spec.Panels = map[string]model.Panel{"req-rate": p}
		d.Doc.Metadata.Scope.Cluster = clusterOf(version)
	}
	d := Dashboard{Doc: testDoc("web", ""), Owner: "u1", Visibility: Shared}
	large(&d, 1)
	d, err := s.Create(ctx, d, "version 1", keepAll)
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	for v := 2; v <= 50; v++ {
		next := d
		large(&next, v)
		if d, err = s.Update(ctx, d.Doc.Metadata.ID, d.Doc.Metadata.Version, next.Doc, Shared, "u2", fmt.Sprintf("version %d", v), keepAll, nil); err != nil {
			t.Fatalf("save %d: %v", v, err)
		}
	}
	id := d.Doc.Metadata.ID

	var rows, documentBytes int
	if err := pool.QueryRow(ctx, `SELECT count(*), sum(octet_length(document::text)) FROM dash_versions WHERE dashboard_id = $1`, id).
		Scan(&rows, &documentBytes); err != nil {
		t.Fatal(err)
	}
	if rows != 50 || documentBytes < 50*(256<<10) {
		t.Fatalf("kept %d versions of %d document bytes, want 50 of at least %d", rows, documentBytes, 50*(256<<10))
	}

	reader := roleWithoutDocuments(t, pool)
	vs, err := PG{Pool: reader}.Versions(ctx, id)
	if err != nil {
		t.Fatalf("the versions list as a role that may not read a document: %v", err)
	}
	if len(vs) != 50 {
		t.Fatalf("%d versions listed, want 50", len(vs))
	}
	for i, v := range vs {
		want := 50 - i
		if v.Version != want || v.Cluster != clusterOf(want) || v.Message != fmt.Sprintf("version %d", want) {
			t.Fatalf("listed %d: %+v, want version %d of cluster %q", i, v, want, clusterOf(want))
		}
	}
	full, err := s.Versions(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	same := func(a, b Version) bool {
		return a.Version == b.Version && a.Author == b.Author && a.Message == b.Message && a.Cluster == b.Cluster && a.CreatedAt.Equal(b.CreatedAt)
	}
	if !slices.EqualFunc(vs, full, same) {
		t.Fatalf("the list without the documents differs from the one with them")
	}
	// the role is really kept from the documents: a version's document is refused to it
	_, err = PG{Pool: reader}.VersionDocument(ctx, id, 50)
	if pgErr := (*pgconn.PgError)(nil); !errors.As(err, &pgErr) || pgErr.Code != "42501" {
		t.Fatalf("a document read as that role = %v, want permission denied (42501)", err)
	}
}

// A create's and an update's version row (a restore and an import save through them) holds the scope cluster of the
// document it keeps, "*" for a dashboard of every cluster.
func TestPostgres_EachVersionRowHoldsTheClusterOfItsDocument(t *testing.T) {
	ctx := context.Background()
	pool := freshMigratedDatabase(t)
	s := PG{Pool: pool}
	d := create(t, s, testDoc("web", ""), "u1", Shared)
	for _, cluster := range []string{"c2", "*", "c1"} {
		next := d.Doc
		next.Metadata.Scope.Cluster = cluster
		got, err := s.Update(ctx, d.Doc.Metadata.ID, d.Doc.Metadata.Version, next, Shared, "u1", "to "+cluster, keepAll, nil)
		if err != nil {
			t.Fatalf("save to %s: %v", cluster, err)
		}
		d = got
	}
	rows, err := pool.Query(ctx, `SELECT version, scope_cluster, COALESCE(document->'metadata'->'scope'->>'cluster', '')
		FROM dash_versions WHERE dashboard_id = $1 ORDER BY version`, d.Doc.Metadata.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var got []string
	for rows.Next() {
		var v int
		var column, inDocument string
		if err := rows.Scan(&v, &column, &inDocument); err != nil {
			t.Fatal(err)
		}
		if column != inDocument {
			t.Errorf("version %d: scope_cluster %q, the document's %q", v, column, inDocument)
		}
		got = append(got, column)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if want := []string{"c1", "c2", "*", "c1"}; !slices.Equal(got, want) {
		t.Fatalf("scope_cluster of versions 1 to 4 = %v, want %v", got, want)
	}
}

// roleWithoutDocuments is a pool whose connections act as a new role that reads dash_dashboards and every column of
// dash_versions but document; the role is dropped after the test.
func roleWithoutDocuments(t *testing.T, pool *pgxpool.Pool) *pgxpool.Pool {
	t.Helper()
	ctx := context.Background()
	role := fmt.Sprintf("dash_versions_lister_%d", time.Now().UnixNano())
	for _, stmt := range []string{
		"CREATE ROLE " + role + " NOLOGIN",
		"GRANT SELECT ON dash_dashboards TO " + role,
		// the teams of a row are read with it (teamsColumn), whatever its visibility, and whether any folder has a list
		"GRANT SELECT ON dash_dashboard_teams, dash_dashboard_grants, organizations, dash_folders TO " + role,
		"GRANT SELECT (dashboard_id, version, scope_cluster, author_user_id, message, created_at) ON dash_versions TO " + role,
	} {
		if _, err := pool.Exec(ctx, stmt); err != nil {
			t.Fatalf("%s: %v", stmt, err)
		}
	}
	cfg := pool.Config()
	cfg.AfterConnect = func(ctx context.Context, c *pgx.Conn) error {
		_, err := c.Exec(ctx, "SET ROLE "+role)
		return err
	}
	reader, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatalf("pool as %s: %v", role, err)
	}
	t.Cleanup(func() {
		reader.Close()
		_, _ = pool.Exec(ctx, "DROP OWNED BY "+role)
		_, _ = pool.Exec(ctx, "DROP ROLE "+role)
	})
	return reader
}

// randomHex is n hexadecimal digits from a fixed seed: text the database cannot compress much.
func randomHex(n int, seed uint64) string {
	r := rand.New(rand.NewPCG(seed, seed+1))
	b := make([]byte, (n+1)/2)
	for i := range b {
		b[i] = byte(r.UintN(256))
	}
	return hex.EncodeToString(b)[:n]
}
