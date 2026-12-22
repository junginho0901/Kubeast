package cluster

import (
	"context"
	"testing"
	"time"

	"k8s.io/client-go/kubernetes/fake"
)

// slowDelete runs onDelete before the kubeconfig it deletes.
type slowDelete struct {
	*K8sSecretStore
	onDelete func()
}

func (s slowDelete) DeleteKubeconfig(ctx context.Context, name string) error {
	s.onDelete()
	return s.K8sSecretStore.DeleteKubeconfig(ctx, name)
}

// Runs against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset): the same name registered while
// the deletion is still deleting the Secret keeps its own.
func TestPostgres_RegisteringAsTheClusterIsRemovedKeepsItsSecret(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	store := NewK8sSecretStore(fake.NewSimpleClientset(), "kubeast")
	if _, err := r.AddExternal(ctx, "Prod", "old", "", "", "me", store); err != nil {
		t.Fatalf("AddExternal: %v", err)
	}
	again := make(chan error, 1)
	done := make(chan struct{})
	writer := slowDelete{K8sSecretStore: store, onDelete: func() {
		go func() {
			defer close(done)
			_, err := r.AddExternal(ctx, "Prod", "new", "", "", "them", store)
			again <- err
		}()
		for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); {
			var waiting int
			if err := pool.QueryRow(ctx, `SELECT count(*) FROM pg_stat_activity
				WHERE datname = current_database() AND wait_event_type = 'Lock'`).Scan(&waiting); err == nil && waiting > 0 {
				return
			}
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
	if got, err := store.ReadKubeconfig(ctx, SecretName("prod")); err != nil || got != "new" {
		t.Errorf("the Secret holds %q (%v), want the new registration's", got, err)
	}
}
