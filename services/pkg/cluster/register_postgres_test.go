package cluster

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// secretMap is a SecretWriter that keeps kubeconfigs in memory; onWrite runs after the first one is stored.
type secretMap struct {
	SecretWriter
	mu      sync.Mutex
	held    map[string]string
	ran     atomic.Bool
	onWrite func()
}

func (s *secretMap) WriteKubeconfig(_ context.Context, id ID, content string) (string, error) {
	name := SecretName(id)
	s.mu.Lock()
	if s.held == nil {
		s.held = map[string]string{}
	}
	s.held[name] = content
	s.mu.Unlock()
	if s.onWrite != nil && !s.ran.Swap(true) {
		s.onWrite()
	}
	return name, nil
}

func (s *secretMap) DeleteKubeconfig(_ context.Context, name string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.held, name)
	return nil
}

func (s *secretMap) get(name string) (string, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v, ok := s.held[name]
	return v, ok
}

func someoneWaitsOnALock(pool *pgxpool.Pool) bool {
	var n int
	err := pool.QueryRow(context.Background(),
		`SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`).Scan(&n)
	return err == nil && n > 0
}

// Runs against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset): of two registrations of one
// name at once, the second is refused and the first one's Secret stays, with its own kubeconfig.
func TestPostgres_SameNameAtOnceKeepsTheWinnersSecret(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	secrets := &secretMap{}
	second := make(chan error, 1)
	done := make(chan struct{})
	secrets.onWrite = func() {
		go func() {
			defer close(done)
			_, err := r.AddExternal(ctx, "Prod", "second", "", "", "them", secrets)
			second <- err
		}()
		for deadline := time.Now().Add(5 * time.Second); !someoneWaitsOnALock(pool) && time.Now().Before(deadline); {
			select {
			case <-done:
				return
			case <-time.After(10 * time.Millisecond):
			}
		}
	}
	if _, err := r.AddExternal(ctx, "Prod", "first", "", "", "me", secrets); err != nil {
		t.Fatalf("first: %v", err)
	}
	if err := <-second; !errors.Is(err, ErrAlreadyExists) {
		t.Errorf("second: %v, want ErrAlreadyExists", err)
	}
	if v, ok := secrets.get(SecretName("prod")); !ok || v != "first" {
		t.Errorf("secret %q (held %t), want the first one's", v, ok)
	}
}

// A commit the database refuses saves no row and leaves no Secret.
func TestPostgres_RefusedCommitLeavesNoSecret(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `
		CREATE FUNCTION refuse_cluster() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
		CREATE CONSTRAINT TRIGGER refuse_cluster AFTER INSERT ON clusters DEFERRABLE INITIALLY DEFERRED
			FOR EACH ROW WHEN (NEW.created_by = 'me') EXECUTE FUNCTION refuse_cluster()`); err != nil {
		t.Fatalf("trigger: %v", err)
	}
	secrets := &secretMap{}
	_, err := r.AddExternal(ctx, "Prod", "first", "", "", "me", secrets)
	if err == nil || errors.Is(err, ErrOutcomeUnknown) {
		t.Fatalf("err = %v, want a failed registration", err)
	}
	if _, ok := secrets.get(SecretName("prod")); ok {
		t.Error("the refused registration left its Secret")
	}
	if ok, err := r.exists(ctx, "prod"); ok || err != nil {
		t.Errorf("row exists %t (%v), want none", ok, err)
	}
}
