package cluster

import (
	"context"
	"errors"
	"testing"
)

// Runs against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset): a 0.8.4 pod wrote the old
// columns after the migration; a stores-API PATCH that read its store before that, and changes only the tenant, is
// refused (ErrStoreChanged) instead of writing the stale row over what the columns moved on to. Read again, it follows
// the columns.
func TestPostgres_AReplaceOfAStoreReadBeforeTheColumnsMovedIsRefused(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "ja")
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "main", Kind: LogStoreKindLoki, URL: "https://a.example"}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	before, err := r.GetStore(ctx, id, SignalLogs, "main")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE clusters SET log_search_url = 'loki+https://new.example' WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}
	s := *before
	s.Tenant = "t2"
	if _, err := r.ReplaceStore(ctx, s, SecretWrites{}); !errors.Is(err, ErrStoreChanged) {
		t.Fatalf("ReplaceStore of a store read before the columns moved: %v, want ErrStoreChanged", err)
	}
	var col string
	if err := pool.QueryRow(ctx, `SELECT log_search_url FROM clusters WHERE id = $1`, id).Scan(&col); err != nil || col != "loki+https://new.example" {
		t.Errorf("the old column after the refused replace = %q, %v, want the 0.8.4 write kept", col, err)
	}
	again, err := r.GetStore(ctx, id, SignalLogs, "main")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := r.ReplaceStore(ctx, *again, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if d := defaultOf(t, r, id, SignalLogs); d == nil || d.URL != "https://new.example" {
		t.Errorf("the default after the retry = %+v, want the URL the columns moved to", d)
	}
}

// Two PATCHes read their stores before either committed: A makes y the default, B changes x's tenant. B is refused, so
// A's choice stands.
func TestPostgres_TwoReplacesOfStoresReadTogetherKeepTheDefaultChoice(t *testing.T) {
	r, _ := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "jb")
	for _, n := range []string{"x", "y"} {
		if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: n, Kind: LogStoreKindLoki, URL: "https://" + n + ".example"}, SecretWrites{}); err != nil {
			t.Fatal(err)
		}
	}
	bx, _ := r.GetStore(ctx, id, SignalLogs, "x")
	by, _ := r.GetStore(ctx, id, SignalLogs, "y")
	sy := *by
	sy.IsDefault = true
	if _, err := r.ReplaceStore(ctx, sy, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	sx := *bx
	sx.Tenant = "t"
	if _, err := r.ReplaceStore(ctx, sx, SecretWrites{}); !errors.Is(err, ErrStoreChanged) {
		t.Errorf("the second replace: %v, want ErrStoreChanged", err)
	}
	if d := defaultOf(t, r, id, SignalLogs); d == nil || d.Name != "y" {
		t.Errorf("default = %+v, want y (A's choice)", d)
	}
}

// The old PATCH read the columns' Secret name S (x's, x the default) outside its transaction; y became the default
// before that transaction. It is refused (ErrStoreSecretInUse) before the header is written into x's Secret.
func TestPostgres_TheOldPatchIsRefusedForASecretNameAnotherStoreHolds(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "jc")
	sx := LogSearchSecretName(id)
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "x", Kind: LogStoreKindLoki, URL: "https://x.example", AuthSecretName: sx}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	name, _ := r.LogSearchAuthSecretName(ctx, id)
	if name != sx {
		t.Fatalf("columns name %q", name)
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "y", Kind: LogStoreKindLoki, URL: "https://y.example", AuthSecretName: StoreSecretName(SignalLogs, id, "y"), IsDefault: true}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	url := "loki+https://patched.example"
	wrote := false
	_, err := r.UpdateMetaStoring(ctx, id, MetaPatch{LogSearchURL: &url, LogSearchAuthSecretName: &name}, SecretWrites{Store: func(context.Context) error { wrote = true; return nil }})
	if !errors.Is(err, ErrStoreSecretInUse) || wrote {
		t.Errorf("old PATCH with another store's Secret name: err %v, header written %v, want ErrStoreSecretInUse and no write", err, wrote)
	}
	var col string
	_ = pool.QueryRow(ctx, `SELECT COALESCE(log_search_url,'') FROM clusters WHERE id = $1`, id).Scan(&col)
	if col != "loki+https://y.example" {
		t.Errorf("the refused old PATCH left the old column url %q", col)
	}
}

// A 0.8.4 pod wrote the cluster's own Secret name back into the columns after another store had it. The start of the next
// store change does not take the name over (that would be a unique violation and stop every change of the cluster): the
// default keeps its Secret and the old column names it again.
func TestPostgres_AStoreChangeKeepsTheDefaultsSecretWhenTheColumnsNameAnothers(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "k2d")
	sx := LogSearchSecretName(id)
	sy := StoreSecretName(SignalLogs, id, "y")
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "x", Kind: LogStoreKindLoki, URL: "https://x.example", AuthSecretName: sx}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "y", Kind: LogStoreKindLoki, URL: "https://y.example", AuthSecretName: sy, IsDefault: true}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE clusters SET log_search_auth_secret_name = $2, log_search_tenant = 'moved' WHERE id = $1`, id, sx); err != nil {
		t.Fatal(err)
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "z", Kind: LogStoreKindLoki, URL: "https://z.example"}, SecretWrites{}); err != nil {
		t.Fatalf("AddStore with the columns naming another store's Secret: %v", err)
	}
	d := defaultOf(t, r, id, SignalLogs)
	if d == nil || d.Name != "y" || d.AuthSecretName != sy || d.Tenant != "moved" {
		t.Errorf("the default = %+v, want y with its own Secret and the tenant the columns moved to", d)
	}
	var col string
	if err := pool.QueryRow(ctx, `SELECT COALESCE(log_search_auth_secret_name,'') FROM clusters WHERE id = $1`, id).Scan(&col); err != nil || col != sy {
		t.Errorf("the old Secret name column = %q, %v, want the default's %q", col, err, sy)
	}
}

// The Secret name the old PATCH gives a signal's new default is the one the row made for it gets from the stores API:
// with a plain store named "default" holding the cluster's old name, the new default row is "default-2" and its name
// ends "--default-2"; the store "default" can then take "--default" for its own header.
func TestPostgres_TheFreeSecretNameIsTheNewDefaultRowsOwn(t *testing.T) {
	r, _ := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "jd")
	own := LogSearchSecretName(id)
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: DefaultStoreName, Kind: LogStoreKindLoki, URL: "https://a.example", AuthSecretName: own}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "vl", Kind: LogStoreKindLoki, URL: "https://v.example", IsDefault: true}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.DeleteStore(ctx, id, SignalLogs, "vl", SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	free, err := r.FreeLegacySecretName(ctx, SignalLogs, id)
	if err != nil {
		t.Fatal(err)
	}
	if want := StoreSecretName(SignalLogs, id, DefaultStoreName+"-2"); free != want {
		t.Fatalf("the free name = %q, want %q (the row made will be %s-2)", free, want, DefaultStoreName)
	}
	url := "loki+https://c.example"
	if _, err := r.UpdateMetaStoring(ctx, id, MetaPatch{LogSearchURL: &url, LogSearchAuthSecretName: &free}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if d := defaultOf(t, r, id, SignalLogs); d == nil || d.Name != DefaultStoreName+"-2" || d.AuthSecretName != free {
		t.Fatalf("the new default row = %+v", d)
	}
	cur, err := r.GetStore(ctx, id, SignalLogs, DefaultStoreName)
	if err != nil {
		t.Fatal(err)
	}
	s := *cur
	s.AuthSecretName = ""
	updated, err := r.ReplaceStore(ctx, s, SecretWrites{})
	if err != nil {
		t.Fatal(err)
	}
	s = *updated
	s.AuthSecretName = StoreSecretName(SignalLogs, id, DefaultStoreName)
	if _, err := r.ReplaceStore(ctx, s, SecretWrites{}); err != nil {
		t.Errorf("store %q can not get its own Secret name back: %v", DefaultStoreName, err)
	}
}

// SetMaxStoresPerSignal is what the install's maxPerSignal reaches the registry through: with 2, a third store of a
// signal is refused, and the other signal counts apart.
func TestPostgres_TheMaxStoresPerSignalOfTheInstallHoldsTheCount(t *testing.T) {
	r, _ := migratedRegistry(t)
	r.SetMaxStoresPerSignal(2)
	ctx := context.Background()
	id := addTestCluster(t, r, "cap2")
	for _, n := range []string{"a", "b"} {
		if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: n, Kind: LogStoreKindLoki, URL: "https://" + n + ".example"}, SecretWrites{}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "c", Kind: LogStoreKindLoki, URL: "https://c.example"}, SecretWrites{}); !errors.Is(err, ErrTooManyStores) {
		t.Errorf("a third store with a cap of 2: %v, want ErrTooManyStores", err)
	}
	if got := r.MaxStores(); got != 2 {
		t.Errorf("MaxStores = %d, want 2", got)
	}
}

// ReconcileAllStores makes the default row of a cluster whose old columns name a store and that has no row at all (a
// cluster 0.8.4 wrote after the migration ran), and clears nothing of the others.
func TestPostgres_StartupReconcileMakesTheDefaultRowOfAClusterWithNone(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "k2norow")
	if d := defaultOf(t, r, id, SignalLogs); d != nil {
		t.Fatalf("a new cluster has the default %+v", d)
	}
	if _, err := pool.Exec(ctx, `UPDATE clusters SET log_search_url = 'loki+https://late.example', log_search_tenant = 't' WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}
	v0, _ := versionOf(t, r, id)
	n, err := r.ReconcileAllStores(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if n < 1 {
		t.Errorf("ReconcileAllStores changed %d clusters, want at least 1", n)
	}
	d := defaultOf(t, r, id, SignalLogs)
	if d == nil || d.Name != DefaultStoreName || d.Kind != LogStoreKindLoki || d.URL != "https://late.example" || d.Tenant != "t" {
		t.Errorf("the default row made = %+v", d)
	}
	if v, _ := versionOf(t, r, id); v <= v0 {
		t.Errorf("config_version %d -> %d, want a new one", v0, v)
	}
}
