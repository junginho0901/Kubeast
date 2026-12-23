package cluster

import (
	"context"
	"testing"
	"time"
)

// slowDelete runs onDelete before the first kubeconfig it deletes.
type slowDelete struct {
	*secretMap
	onDelete func()
}

func (s slowDelete) DeleteKubeconfig(ctx context.Context, name string) error {
	s.onDelete()
	return s.secretMap.DeleteKubeconfig(ctx, name)
}

// Runs against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset): the same name registered while
// the deletion is still deleting the Secret keeps its own.
func TestPostgres_RegisteringAsTheClusterIsRemovedKeepsItsSecret(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	secrets := &secretMap{}
	if _, err := r.AddExternal(ctx, "Prod", "old", "", "", "me", secrets); err != nil {
		t.Fatalf("AddExternal: %v", err)
	}
	again := make(chan error, 1)
	done := make(chan struct{})
	writer := slowDelete{secretMap: secrets, onDelete: func() {
		go func() {
			defer close(done)
			_, err := r.AddExternal(ctx, "Prod", "new", "", "", "them", secrets)
			again <- err
		}()
		for deadline := time.Now().Add(5 * time.Second); !someoneWaitsOnALock(pool) && time.Now().Before(deadline); {
			select {
			case <-done:
				return
			case <-time.After(10 * time.Millisecond):
			}
		}
	}}
	if err := r.Remove(ctx, "prod", writer); err != nil {
		t.Fatalf("Remove: %v", err)
	}
	if err := <-again; err != nil {
		t.Fatalf("register again: %v", err)
	}
	if v, ok := secrets.get(SecretName("prod")); !ok || v != "new" {
		t.Errorf("secret %q (held %t), want the new registration's", v, ok)
	}
}
