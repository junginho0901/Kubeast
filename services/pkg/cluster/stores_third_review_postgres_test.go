package cluster

import (
	"context"
	"errors"
	"testing"
)

// The old PATCH clears auth: the Secret name the handler read outside the transaction (x's, x the default then) is
// deleted after the commit. When y has become the default in between, x still names it, and the change is refused.
func TestPostgres_TheOldPatchThatClearsAuthIsRefusedForASecretAStoreHolds(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "clear-held")
	sx := LogSearchSecretName(id)
	sy := StoreSecretName(SignalLogs, id, "y")
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "x", Kind: LogStoreKindLoki, URL: "https://x.example", AuthSecretName: sx}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	readByHandler, _ := r.LogSearchAuthSecretName(ctx, id)
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "y", Kind: LogStoreKindLoki, URL: "https://y.example", AuthSecretName: sy, IsDefault: true}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	cleared := ""
	_, err := r.UpdateMetaStoring(ctx, id, MetaPatch{LogSearchAuthSecretName: &cleared, LogSearchAuthUnnamed: &readByHandler}, SecretWrites{})
	if !errors.Is(err, ErrStoreChanged) {
		t.Fatalf("clearing auth with a Secret x holds: %v, want ErrStoreChanged", err)
	}
	x, _ := r.GetStore(ctx, id, SignalLogs, "x")
	y, _ := r.GetStore(ctx, id, SignalLogs, "y")
	var col string
	_ = pool.QueryRow(ctx, `SELECT COALESCE(log_search_auth_secret_name,'') FROM clusters WHERE id = $1`, id).Scan(&col)
	if x.AuthSecretName != sx || y.AuthSecretName != sy || col != sy {
		t.Errorf("x.auth=%q y.auth=%q column=%q, want %q %q %q", x.AuthSecretName, y.AuthSecretName, col, sx, sy, sy)
	}
	// The default's own Secret is the one a clear may name.
	if _, err := r.UpdateMetaStoring(ctx, id, MetaPatch{LogSearchAuthSecretName: &cleared, LogSearchAuthUnnamed: &sy}, SecretWrites{}); err != nil {
		t.Errorf("clearing the default's own Secret: %v", err)
	}
}

// The default moved and its old one was deleted before the clear: nobody holds the name the handler read, and the
// default now is another store, whose auth the clear would take.
func TestPostgres_TheOldPatchThatClearsAuthIsRefusedWhenTheReadStoreIsGone(t *testing.T) {
	r, _ := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "clear-gone")
	sx := LogSearchSecretName(id)
	sy := StoreSecretName(SignalLogs, id, "y")
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "x", Kind: LogStoreKindLoki, URL: "https://x.example", AuthSecretName: sx}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	read, _ := r.LogSearchAuthSecretName(ctx, id)
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "y", Kind: LogStoreKindLoki, URL: "https://y.example", AuthSecretName: sy, IsDefault: true}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.DeleteStore(ctx, id, SignalLogs, "x", SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	cleared := ""
	if _, err := r.UpdateMetaStoring(ctx, id, MetaPatch{LogSearchAuthSecretName: &cleared, LogSearchAuthUnnamed: &read}, SecretWrites{}); !errors.Is(err, ErrStoreChanged) {
		t.Fatalf("clear of a Secret read from a store that is gone: %v, want ErrStoreChanged", err)
	}
	if y, _ := r.GetStore(ctx, id, SignalLogs, "y"); y.AuthSecretName != sy {
		t.Errorf("y.auth = %q, want %q", y.AuthSecretName, sy)
	}
}

// The handler read no Secret (the default had none); a store with one became the default before the clear.
func TestPostgres_TheOldPatchThatClearsAuthIsRefusedWhenNothingWasReadAndTheDefaultNowHasASecret(t *testing.T) {
	r, _ := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "clear-none")
	sy := StoreSecretName(SignalLogs, id, "y")
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "x", Kind: LogStoreKindLoki, URL: "https://x.example"}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	read, _ := r.LogSearchAuthSecretName(ctx, id)
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "y", Kind: LogStoreKindLoki, URL: "https://y.example", AuthSecretName: sy, IsDefault: true}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	cleared := ""
	if _, err := r.UpdateMetaStoring(ctx, id, MetaPatch{LogSearchAuthSecretName: &cleared, LogSearchAuthUnnamed: &read}, SecretWrites{}); !errors.Is(err, ErrStoreChanged) {
		t.Fatalf("clear with nothing read: %v, want ErrStoreChanged", err)
	}
	if y, _ := r.GetStore(ctx, id, SignalLogs, "y"); y.AuthSecretName != sy {
		t.Errorf("y.auth = %q, want %q", y.AuthSecretName, sy)
	}
}

// A store changed once, read, then deleted and added again under its name: the read version is not the new row's.
func TestPostgres_AStaleReplaceAfterAChangeThenDeleteAndAddAgainIsRefused(t *testing.T) {
	r, _ := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "change-readd")
	for _, n := range []string{"a", "b"} {
		if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: n, Kind: LogStoreKindLoki, URL: "https://" + n + ".example"}, SecretWrites{}); err != nil {
			t.Fatal(err)
		}
	}
	b0, _ := r.GetStore(ctx, id, SignalLogs, "b")
	c := *b0
	c.DisplayName = "once"
	if _, err := r.ReplaceStore(ctx, c, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	stale, _ := r.GetStore(ctx, id, SignalLogs, "b")
	if _, err := r.DeleteStore(ctx, id, SignalLogs, "b", SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "b", Kind: LogStoreKindLoki, URL: "https://new-b.example", Tenant: "new"}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	s := *stale
	s.DisplayName = "stale"
	if _, err := r.ReplaceStore(ctx, s, SecretWrites{}); !errors.Is(err, ErrStoreChanged) {
		t.Fatalf("a stale merge after change, delete and add again: %v, want ErrStoreChanged", err)
	}
}

// A store deleted and added again under the same name is not the store a merge read before: the version does not
// start over at 1.
func TestPostgres_AStaleReplaceOfAStoreDeletedAndAddedAgainIsRefused(t *testing.T) {
	r, _ := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "readd")
	for _, n := range []string{"a", "b"} {
		if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: n, Kind: LogStoreKindLoki, URL: "https://" + n + ".example"}, SecretWrites{}); err != nil {
			t.Fatal(err)
		}
	}
	before, _ := r.GetStore(ctx, id, SignalLogs, "b")
	if _, err := r.DeleteStore(ctx, id, SignalLogs, "b", SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "b", Kind: LogStoreKindLoki, URL: "https://new-b.example", Tenant: "new"}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	s := *before
	s.DisplayName = "renamed"
	if _, err := r.ReplaceStore(ctx, s, SecretWrites{}); !errors.Is(err, ErrStoreChanged) {
		t.Fatalf("a merge of the store before it was deleted: %v, want ErrStoreChanged", err)
	}
	after, _ := r.GetStore(ctx, id, SignalLogs, "b")
	if after.URL != "https://new-b.example" || after.Tenant != "new" {
		t.Errorf("the new store was overwritten: %+v", *after)
	}
}

// A 0.8.4 pod writes the cluster's own Secret name into the columns after another store became the default. An old
// PATCH that changes only the tenant is not refused for it: the columns are taken back to the default's Secret first, and
// that is a change (a new config_version).
func TestPostgres_ATenantOnlyOldPatchPassesAfterAnOldPodsWriteOfAHeldSecretName(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "old-pod-name")
	sx := LogSearchSecretName(id)
	sy := StoreSecretName(SignalLogs, id, "y")
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "x", Kind: LogStoreKindLoki, URL: "https://x.example", AuthSecretName: sx}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "y", Kind: LogStoreKindLoki, URL: "https://y.example", AuthSecretName: sy, IsDefault: true}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE clusters SET log_search_auth_secret_name = $2 WHERE id = $1`, id, sx); err != nil {
		t.Fatal(err)
	}
	v0, _ := versionOf(t, r, id)
	tenant := "t1"
	if _, err := r.UpdateMetaStoring(ctx, id, MetaPatch{LogSearchTenant: &tenant}, SecretWrites{}); err != nil {
		t.Fatalf("a tenant-only old PATCH: %v", err)
	}
	y, _ := r.GetStore(ctx, id, SignalLogs, "y")
	if y.Tenant != "t1" || y.AuthSecretName != sy {
		t.Errorf("default store after the patch: tenant %q auth %q", y.Tenant, y.AuthSecretName)
	}
	if v, _ := versionOf(t, r, id); v <= v0 {
		t.Errorf("config_version %d -> %d, want a new one", v0, v)
	}
}

// A reconcile that only writes the old columns back to the default's Secret is a change: it counts and gives the
// cluster a new config_version.
func TestPostgres_AReconcileThatOnlyWritesTheColumnsBackIsCounted(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "columns-back")
	sx := LogSearchSecretName(id)
	sy := StoreSecretName(SignalLogs, id, "y")
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "x", Kind: LogStoreKindLoki, URL: "https://x.example", AuthSecretName: sx}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "y", Kind: LogStoreKindLoki, URL: "https://y.example", AuthSecretName: sy, IsDefault: true}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE clusters SET log_search_auth_secret_name = $2 WHERE id = $1`, id, sx); err != nil {
		t.Fatal(err)
	}
	v0, _ := versionOf(t, r, id)
	n, err := r.ReconcileAllStores(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Errorf("reconcile counted %d clusters, want 1", n)
	}
	if v, _ := versionOf(t, r, id); v <= v0 {
		t.Errorf("config_version %d -> %d, want a new one", v0, v)
	}
}
