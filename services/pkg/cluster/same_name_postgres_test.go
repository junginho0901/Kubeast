package cluster

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"k8s.io/client-go/kubernetes/fake"
)

// heldStore stores the kubeconfig "first" only once release is closed or a second has passed, and says when it began.
type heldStore struct {
	*K8sSecretStore
	began, release chan struct{}
	fail           error
}

func (s *heldStore) WriteKubeconfig(ctx context.Context, id ID, content string) (string, error) {
	if s.fail != nil {
		return "", s.fail
	}
	if content == "first" {
		close(s.began)
		select {
		case <-s.release:
		case <-time.After(time.Second):
		}
	}
	return s.K8sSecretStore.WriteKubeconfig(ctx, id, content)
}

// Runs against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset): of two registrations of one
// name at once, one is refused as already registered, and the cluster of the other keeps the kubeconfig it was given.
func TestPostgres_TwoRegistrationsOfOneNameKeepTheWinnersKubeconfig(t *testing.T) {
	r, _ := migratedRegistry(t)
	ctx := context.Background()
	store := &heldStore{K8sSecretStore: NewK8sSecretStore(fake.NewSimpleClientset(), "kubeast"),
		began: make(chan struct{}), release: make(chan struct{})}

	type result struct {
		content string
		err     error
	}
	results := make(chan result, 2)
	register := func(content string) {
		_, err := r.AddExternal(ctx, "Prod", content, "", "", content, store)
		results <- result{content, err}
	}
	go register("first")
	<-store.began
	go func() {
		register("second")
		close(store.release)
	}()

	winner := ""
	for range 2 {
		got := <-results
		switch {
		case got.err == nil && winner == "":
			winner = got.content
		case got.err == nil:
			t.Fatal("both registrations of one name succeeded")
		case !errors.Is(got.err, ErrAlreadyExists):
			t.Errorf("the registration of %q failed with %v, want ErrAlreadyExists", got.content, got.err)
		}
	}
	meta, err := r.GetMeta(ctx, "prod")
	if err != nil {
		t.Fatalf("GetMeta: %v", err)
	}
	if meta.CreatedBy != winner {
		t.Errorf("the row was made by %q, want %q", meta.CreatedBy, winner)
	}
	kept, err := store.ReadKubeconfig(ctx, SecretName("prod"))
	if err != nil || kept != winner {
		t.Errorf("the registered cluster's kubeconfig is %q (%v), want %q", kept, err, winner)
	}
}

// A registration whose kubeconfig could not be stored leaves no row, and the name can be registered again.
func TestPostgres_ARegistrationWhoseKubeconfigWasNotStoredLeavesNoRow(t *testing.T) {
	r, _ := migratedRegistry(t)
	ctx := context.Background()
	store := &heldStore{K8sSecretStore: NewK8sSecretStore(fake.NewSimpleClientset(), "kubeast"), fail: errors.New("refused")}
	if _, err := r.AddExternal(ctx, "Prod", "kubeconfig", "", "", "tester", store); !errors.Is(err, store.fail) {
		t.Fatalf("AddExternal = %v, want the store's error", err)
	}
	if _, err := r.GetMeta(ctx, "prod"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("GetMeta after the failure = %v, want ErrNotFound", err)
	}
	store.fail = nil
	if _, err := r.AddExternal(ctx, "Prod", "kubeconfig", "", "", "tester", store); err != nil {
		t.Fatalf("AddExternal again: %v", err)
	}
}

// Kubeast's own cluster registered under a name whose registration is under way is refused as already registered too.
func TestPostgres_SelfUnderANameBeingRegisteredIsRefused(t *testing.T) {
	r, _ := migratedRegistry(t)
	ctx := context.Background()
	standIn(t, "uid-self", nil)
	store := &heldStore{K8sSecretStore: NewK8sSecretStore(fake.NewSimpleClientset(), "kubeast"),
		began: make(chan struct{}), release: make(chan struct{})}
	first := make(chan error, 1)
	go func() {
		_, err := r.AddExternal(ctx, "Prod", "first", "", "", "tester", store)
		first <- err
	}()
	<-store.began
	if _, err := r.AddSelf(ctx, "Prod", "tester"); !errors.Is(err, ErrAlreadyExists) {
		t.Errorf("AddSelf = %v, want ErrAlreadyExists", err)
	}
	if err := <-first; err != nil {
		t.Errorf("the registration under way failed: %v", err)
	}
}

// A commit that fails after the kubeconfig was stored (here a deferred trigger refuses it) leaves no row and the
// Secret as written, and the name registered again writes over it.
func TestPostgres_ARegistrationWhoseCommitFailedCanBeMadeAgain(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	for _, sql := range []string{
		`CREATE FUNCTION refuse_commit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'commit refused by the test'; END $$`,
		`CREATE CONSTRAINT TRIGGER refuse_commit AFTER INSERT ON clusters DEFERRABLE INITIALLY DEFERRED
			FOR EACH ROW WHEN (NEW.cluster_uid = 'uid-commit-refused') EXECUTE FUNCTION refuse_commit()`,
	} {
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	store := NewK8sSecretStore(fake.NewSimpleClientset(), "kubeast")
	_, err := r.AddExternal(ctx, "Prod", "not committed", "", "uid-commit-refused", "tester", store)
	if err == nil || !strings.Contains(err.Error(), "commit refused by the test") {
		t.Fatalf("AddExternal = %v, want the refused commit", err)
	}
	if _, err := r.GetMeta(ctx, "prod"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("GetMeta after the failure = %v, want ErrNotFound", err)
	}
	if got, err := store.ReadKubeconfig(ctx, SecretName("prod")); err != nil || got != "not committed" {
		t.Errorf("the Secret holds %q (%v) after the commit failed, want what was stored", got, err)
	}
	if _, err := r.AddExternal(ctx, "Prod", "again", "", "", "tester", store); err != nil {
		t.Fatalf("AddExternal again: %v", err)
	}
	if got, err := store.ReadKubeconfig(ctx, SecretName("prod")); err != nil || got != "again" {
		t.Errorf("the Secret holds %q (%v), want the second registration's", got, err)
	}
}
