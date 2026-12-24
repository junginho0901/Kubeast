package cluster

import (
	"context"
	"errors"
	"testing"
	"time"
)

// slowWrite takes delay to store a kubeconfig and keeps the time the write was given.
type slowWrite struct {
	*secretMap
	delay time.Duration
	given time.Duration
}

func (s *slowWrite) WriteKubeconfig(ctx context.Context, id ID, content string) (string, error) {
	deadline, _ := ctx.Deadline()
	s.given = time.Until(deadline)
	time.Sleep(s.delay)
	return s.secretMap.WriteKubeconfig(ctx, id, content)
}

func setRegistrationWaits(t *testing.T, all, write time.Duration) {
	t.Helper()
	oldAll, oldWrite := registrationWait, secretWriteWait
	registrationWait, secretWriteWait = all, write
	t.Cleanup(func() { registrationWait, secretWriteWait = oldAll, oldWrite })
}

// Runs against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset): the Secret write has a limit of
// its own, and the commit has what the write left of the registration's time, not that time again.
func TestPostgres_RegistrationKeepsToOneLimit(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `
		CREATE FUNCTION slow_cluster() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(1.2); RETURN NULL; END $$;
		CREATE CONSTRAINT TRIGGER slow_cluster AFTER INSERT ON clusters DEFERRABLE INITIALLY DEFERRED
			FOR EACH ROW EXECUTE FUNCTION slow_cluster()`); err != nil {
		t.Fatalf("trigger: %v", err)
	}
	setRegistrationWaits(t, 2*time.Second, time.Second+500*time.Millisecond)
	secrets := &slowWrite{secretMap: &secretMap{}, delay: 1200 * time.Millisecond}
	_, err := r.AddExternal(ctx, "Prod", "first", "", "", "me", secrets)
	if secrets.given <= 0 || secrets.given > secretWriteWait {
		t.Errorf("the Secret write was given %v, want at most %v", secrets.given, secretWriteWait)
	}
	if !errors.Is(err, ErrOutcomeUnknown) {
		t.Errorf("err = %v, want the commit cut at the registration's limit (ErrOutcomeUnknown)", err)
	}
}

// limitedDelete keeps the time the kubeconfig delete was given.
type limitedDelete struct {
	*secretMap
	given time.Duration
}

func (s *limitedDelete) DeleteKubeconfig(ctx context.Context, name string) error {
	deadline, _ := ctx.Deadline()
	s.given = time.Until(deadline)
	return s.secretMap.DeleteKubeconfig(ctx, name)
}

// Removing the Secret of a refused registration keeps to the read back's time, which RegistrationLimit counts.
func TestPostgres_DiscardingARefusedSecretKeepsToTheRegistrationLimit(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `
		CREATE FUNCTION refuse_cluster() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
		CREATE CONSTRAINT TRIGGER refuse_cluster AFTER INSERT ON clusters DEFERRABLE INITIALLY DEFERRED
			FOR EACH ROW EXECUTE FUNCTION refuse_cluster()`); err != nil {
		t.Fatalf("trigger: %v", err)
	}
	secrets := &limitedDelete{secretMap: &secretMap{}}
	if _, err := r.AddExternal(ctx, "Prod", "first", "", "", "me", secrets); err == nil {
		t.Fatal("the refused registration succeeded")
	}
	if secrets.given <= 0 || secrets.given > insertReadBackWait {
		t.Errorf("the delete was given %v, want at most %v", secrets.given, insertReadBackWait)
	}
}

// A registration that lost its connection while writing does not take the row the same person registered meanwhile for
// its own.
func TestPostgres_ARowRegisteredMeanwhileIsNotThisRegistrations(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	secrets := &secretMap{}
	secrets.onWrite = func() {
		if _, err := pool.Exec(ctx, `SELECT pg_terminate_backend(pid, 5000) FROM pg_stat_activity
			WHERE datname = current_database() AND state = 'idle in transaction'`); err != nil {
			t.Errorf("terminate: %v", err)
		}
		if _, err := r.AddExternal(ctx, "Prod", "second", "", "", "me", secrets); err != nil {
			t.Errorf("the second registration: %v", err)
		}
	}
	if m, err := r.AddExternal(ctx, "Prod", "first", "", "", "me", secrets); err == nil {
		t.Errorf("the first registration answered %+v, want a failure: the row is the second's", m)
	}
}

// The reconcile of all clusters has one limit, however long each one would wait for its row.
func TestPostgres_ReconcileAllStoresHasOneLimit(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	for _, name := range []string{"One", "Two"} {
		if _, err := r.AddExternal(ctx, name, "kubeconfig", "", "", "me", &secretMap{}); err != nil {
			t.Fatalf("AddExternal: %v", err)
		}
	}
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SELECT id FROM clusters FOR UPDATE`); err != nil {
		t.Fatalf("lock: %v", err)
	}
	old := reconcileAllWait
	reconcileAllWait = 500 * time.Millisecond
	t.Cleanup(func() { reconcileAllWait = old })
	caller, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	start := time.Now()
	if _, err := r.ReconcileAllStores(caller); err == nil || time.Since(start) > 3*time.Second {
		t.Errorf("ReconcileAllStores took %v, err %v, want its own limit to end it", time.Since(start), err)
	}
}
