package cluster

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
)

func TestAlertingRowPostgres(t *testing.T) {
	r, _ := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "alerting")

	got, err := r.GetAlerting(ctx, id)
	if err != nil || got != DefaultAlerting(id) {
		t.Fatalf("no row: %+v %v", got, err)
	}
	want := got
	want.WriteTarget, want.RuleNamespace = WriteTargetDirect, "monitoring"
	first, err := r.PutAlerting(ctx, want)
	if err != nil || first.Version == 0 || first.RuleNamespace != "monitoring" {
		t.Fatalf("first write: %+v %v", first, err)
	}
	if _, err := r.PutAlerting(ctx, want); !errors.Is(err, ErrAlertingChanged) {
		t.Fatalf("a second first write: %v", err)
	}
	next := first
	next.RuleNamespace = ""
	second, err := r.PutAlerting(ctx, next)
	if err != nil || second.Version == first.Version || second.RuleNamespace != "" {
		t.Fatalf("update: %+v %v", second, err)
	}
	if _, err := r.PutAlerting(ctx, next); !errors.Is(err, ErrAlertingChanged) {
		t.Fatalf("an update over an old version: %v", err)
	}
	if _, err := r.PutAlerting(ctx, DefaultAlerting("gone")); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a cluster that is gone: %v", err)
	}
	if err := r.Remove(ctx, id, nil); err != nil {
		t.Fatal(err)
	}
	if got, err = r.GetAlerting(ctx, id); err != nil || got != DefaultAlerting(id) {
		t.Fatalf("after the cluster is gone: %+v %v", got, err)
	}
}

func TestPostgresClusterAlertingChecks(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	a, b := addTestCluster(t, r, "alerting-a"), addTestCluster(t, r, "alerting-b")
	insert := func(id ID, columns, values string) error {
		_, err := pool.Exec(ctx, `INSERT INTO cluster_alerting (cluster_id, `+columns+`) VALUES ($1, `+values+`)`, string(id))
		return err
	}
	refusedBy := func(constraint string, err error) {
		t.Helper()
		var pgErr *pgconn.PgError
		if !errors.As(err, &pgErr) || pgErr.ConstraintName != constraint {
			t.Errorf("want a refusal by %s, got %v", constraint, err)
		}
	}
	refusedBy("cluster_alerting_pr_git", insert(a, "write_target", "'pr'"))
	refusedBy("cluster_alerting_git_path", insert(a, "git_path", "'../a'"))
	if err := insert(a, "write_target, git_repo, git_base", "'pr', 'o/r', 'main'"); err != nil {
		t.Fatal(err)
	}
	refusedBy("cluster_alerting_pr_place", insert(b, "write_target, git_repo, git_base", "'pr', 'o/r', 'main'"))
}
