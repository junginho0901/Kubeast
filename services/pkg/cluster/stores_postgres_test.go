package cluster

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"
)

func addTestCluster(t *testing.T, r *PostgresRegistry, name string) ID {
	t.Helper()
	meta, err := r.AddExternal(context.Background(), name, "apiVersion: v1\nkind: Config\n", "", "", "tester", NewFilesystemSecretStore(t.TempDir()))
	if err != nil {
		t.Fatalf("AddExternal %s: %v", name, err)
	}
	return meta.ID
}

func defaultOf(t *testing.T, r *PostgresRegistry, id ID, signal Signal) *Store {
	t.Helper()
	stores, err := r.ListStores(context.Background(), id)
	if err != nil {
		t.Fatalf("ListStores: %v", err)
	}
	for i := range stores {
		if stores[i].Signal == signal && stores[i].IsDefault {
			return &stores[i]
		}
	}
	return nil
}

// Runs against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset): what migration 00041 does with
// the old store columns of clusters that already name a store: one default row each, the kind read off the prefix, the
// address without it, the Secret name kept; a trace value with no usable prefix is not moved.
func TestPostgres_MigrationMovesTheOldStoreColumnsIntoDefaultRows(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	raw, err := os.ReadFile("../dbmigrate/migrations/00046_cluster_stores.sql")
	if err != nil {
		t.Fatal(err)
	}
	up := string(raw)
	up = up[strings.Index(up, "-- +goose Up"):strings.Index(up, "-- +goose Down")]
	if _, err := pool.Exec(ctx, `DROP TABLE cluster_stores`); err != nil {
		t.Fatal(err)
	}
	insert := func(id string, set string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, `INSERT INTO clusters (id, display_name, mode) VALUES ($1, $1, 'external')`, id); err != nil {
			t.Fatal(err)
		}
		if set == "" {
			return
		}
		if _, err := pool.Exec(ctx, `UPDATE clusters SET `+set+` WHERE id = $1`, append([]any{id}, args...)...); err != nil {
			t.Fatal(err)
		}
	}
	insert("plain", "")
	insert("vl", `log_search_url = 'victorialogs+https://vl.example', log_search_tenant = '1:2', log_search_cluster_label = 'vl', log_search_auth_secret_name = 'cluster-logsearch-vl'`)
	insert("svc", `log_search_service = 'mon/loki:3100'`)
	insert("both", `log_search_url = 'https://loki.example', log_search_service = 'loki+mon/loki:3100'`)
	insert("badlog", `log_search_url = 'loki+'`)
	insert("tempo", `trace_store_url = 'tempo+https://t.example', trace_store_cluster_value = 'c', trace_store_tenant = 'team'`)
	insert("jaeger", `trace_store_service = 'jaeger+mon/jaeger:16686', trace_store_cluster_value = 'c', trace_store_auth_secret_name = 'cluster-tracestore-jaeger'`)
	insert("nokind", `trace_store_url = 'https://t.example', trace_store_cluster_value = 'c'`)
	insert("twice", `trace_store_url = 'tempo+jaeger+x', trace_store_cluster_value = 'c'`)
	insert("empty", `trace_store_url = 'jaeger+', trace_store_cluster_value = 'c'`)
	if _, err := pool.Exec(ctx, up); err != nil {
		t.Fatalf("migration 00041: %v", err)
	}
	// the column the store rows gained later, which the registry reads
	if _, err := pool.Exec(ctx, `ALTER TABLE cluster_stores ADD COLUMN scrape_interval TEXT`); err != nil {
		t.Fatal(err)
	}

	want := map[string]Store{
		"vl/logs":       {Kind: "victorialogs", URL: "https://vl.example", Tenant: "1:2", ClusterValue: "vl", AuthSecretName: "cluster-logsearch-vl"},
		"svc/logs":      {Service: "mon/loki:3100"},
		"both/logs":     {URL: "https://loki.example"},
		"tempo/traces":  {Kind: "tempo", URL: "https://t.example", ClusterValue: "c", Tenant: "team"},
		"jaeger/traces": {Kind: "jaeger", Service: "mon/jaeger:16686", ClusterValue: "c", AuthSecretName: "cluster-tracestore-jaeger"},
	}
	got := map[string]Store{}
	for _, id := range []ID{"plain", "vl", "svc", "both", "badlog", "tempo", "jaeger", "nokind", "twice", "empty"} {
		stores, err := r.ListStores(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		for _, s := range stores {
			got[string(id)+"/"+string(s.Signal)] = s
			if s.Name != DefaultStoreName || !s.IsDefault {
				t.Errorf("%s/%s is %q (default %v), want the default row named default", id, s.Signal, s.Name, s.IsDefault)
			}
		}
	}
	for key, w := range want {
		g, ok := got[key]
		if !ok {
			t.Errorf("%s: no row", key)
			continue
		}
		if g.Kind != w.Kind || g.URL != w.URL || g.Service != w.Service || g.Tenant != w.Tenant || g.ClusterValue != w.ClusterValue || g.AuthSecretName != w.AuthSecretName {
			t.Errorf("%s: got %+v, want %+v", key, g, w)
		}
	}
	if len(got) != len(want) {
		t.Errorf("rows %v, want only %d of them", got, len(want))
	}
	// the old columns stay as they were
	if info, err := r.Get(ctx, "vl"); err != nil || info.LogSearchURL != "victorialogs+https://vl.example" {
		t.Errorf("old columns after the migration: %+v, %v", info, err)
	}
}

// The old PATCH and the new calls write the same default store: whichever one writes, the other reads it, so a rollback
// to the release that knows only the old columns finds the default store in them.
func TestPostgres_OldColumnsAndStoresAreWrittenTogether(t *testing.T) {
	r, _ := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "Both ways")
	loki := "loki+https://loki.example"
	tenant, label := "team-a", "both"
	if _, err := r.UpdateMeta(ctx, id, MetaPatch{LogSearchURL: &loki, LogSearchTenant: &tenant, LogSearchClusterLabel: &label}); err != nil {
		t.Fatalf("old PATCH: %v", err)
	}
	d := defaultOf(t, r, id, SignalLogs)
	if d == nil || d.Name != DefaultStoreName || d.Kind != "loki" || d.URL != "https://loki.example" || d.Tenant != tenant || d.ClusterValue != label {
		t.Fatalf("the old PATCH left the default store %+v", d)
	}
	v1, _ := versionOf(t, r, id)

	// a second store of the signal, not the default: the old columns do not move
	app, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "vl-main", Kind: LogStoreKindVictoriaLogs, URL: "https://vl.example"}, SecretWrites{})
	if err != nil {
		t.Fatalf("AddStore: %v", err)
	}
	if app.IsDefault {
		t.Error("a second store became the default")
	}
	if info, _ := r.Get(ctx, id); info.LogSearchURL != loki {
		t.Errorf("a plain store moved the old columns: %q", info.LogSearchURL)
	}
	if v2, _ := versionOf(t, r, id); v2 == v1 {
		t.Error("a new store left config_version as it was")
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "vl-main", Kind: LogStoreKindLoki, URL: "https://x.example"}, SecretWrites{}); !errors.Is(err, ErrStoreExists) {
		t.Errorf("a name taken: %v", err)
	}

	// making it the default moves the old columns to it, and the one before is a plain store
	app.IsDefault = true
	if _, err := r.ReplaceStore(ctx, *app, SecretWrites{}); err != nil {
		t.Fatalf("ReplaceStore: %v", err)
	}
	info, _ := r.Get(ctx, id)
	if info.LogSearchURL != "victorialogs+https://vl.example" || info.LogSearchTenant != "" || info.LogSearchClusterLabel != "" {
		t.Errorf("old columns after the default changed: %+v", info)
	}
	if d := defaultOf(t, r, id, SignalLogs); d == nil || d.Name != "vl-main" {
		t.Errorf("default after the change: %+v", d)
	}

	// the old PATCH now writes the new default
	tenant2 := "7"
	if _, err := r.UpdateMeta(ctx, id, MetaPatch{LogSearchTenant: &tenant2}); err != nil {
		t.Fatal(err)
	}
	if d := defaultOf(t, r, id, SignalLogs); d == nil || d.Name != "vl-main" || d.Tenant != "7" {
		t.Errorf("the old PATCH after the change wrote %+v", d)
	}

	// a trace store of the same cluster is a different signal
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalTraces, Name: "tempo", Kind: TraceStoreKindTempo, URL: "https://t.example", ClusterValue: "both"}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if info, _ := r.Get(ctx, id); info.TraceStoreURL != "tempo+https://t.example" || info.TraceStoreClusterValue != "both" {
		t.Errorf("the first trace store, the default of its signal, left the old columns %+v", info)
	}

	// deleting the default clears the old columns and no other store takes its place
	if _, err := r.DeleteStore(ctx, id, SignalLogs, "vl-main", SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if info, _ := r.Get(ctx, id); info.LogSearchURL != "" || info.LogSearchTenant != "" {
		t.Errorf("old columns after the default was deleted: %+v", info)
	}
	if d := defaultOf(t, r, id, SignalLogs); d != nil {
		t.Errorf("a default is left: %+v", d)
	}
	if _, err := r.DeleteStore(ctx, id, SignalLogs, "vl-main", SecretWrites{}); !errors.Is(err, ErrStoreNotFound) {
		t.Errorf("a second delete: %v", err)
	}

	// the old PATCH makes a default again, then clears it with the columns
	again := "https://loki2.example"
	if _, err := r.UpdateMeta(ctx, id, MetaPatch{LogSearchURL: &again}); err != nil {
		t.Fatal(err)
	}
	// "default" is the plain store the first PATCH made, so the new one is the next free name
	if d := defaultOf(t, r, id, SignalLogs); d == nil || d.Name != DefaultStoreName+"-2" || d.URL != again || d.Kind != "" {
		t.Errorf("the old PATCH made %+v", d)
	}
	none := ""
	if _, err := r.UpdateMeta(ctx, id, MetaPatch{LogSearchURL: &none}); err != nil {
		t.Fatal(err)
	}
	if d := defaultOf(t, r, id, SignalLogs); d != nil {
		t.Errorf("a cleared old column left the default %+v", d)
	}
}

func TestPostgres_AClusterHasAtMostMaxStoresPerSignal(t *testing.T) {
	r, _ := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "Many")
	for i := 0; i < MaxStoresPerSignal; i++ {
		name := "s" + string(rune('a'+i))
		if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: name, Kind: LogStoreKindLoki, URL: "https://" + name + ".example"}, SecretWrites{}); err != nil {
			t.Fatalf("AddStore %s: %v", name, err)
		}
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "more", Kind: LogStoreKindLoki, URL: "https://more.example"}, SecretWrites{}); !errors.Is(err, ErrTooManyStores) {
		t.Errorf("one more than %d: %v", MaxStoresPerSignal, err)
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalTraces, Name: "more", Kind: TraceStoreKindTempo, URL: "https://t.example", ClusterValue: "many"}, SecretWrites{}); err != nil {
		t.Errorf("another signal has its own count: %v", err)
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: "gone", Signal: SignalLogs, Name: "x", Kind: LogStoreKindLoki, URL: "https://x.example"}, SecretWrites{}); !errors.Is(err, ErrNotFound) {
		t.Errorf("a cluster that is not there: %v", err)
	}
}

// A store's Secret is read through its cluster and its name together: a name another cluster has, or a Secret's name,
// reads nothing. Removing the cluster removes the Secrets of all its stores.
func TestPostgres_AStoresSecretIsReadOnlyThroughItsClusterAndName(t *testing.T) {
	_, pool := migratedRegistry(t)
	ctx := context.Background()
	secrets := NewFilesystemSecretStore(t.TempDir())
	r := NewPostgresRegistry(pool, secrets)
	a, b := addTestCluster(t, r, "Alpha"), addTestCluster(t, r, "Bravo")
	for _, c := range []struct {
		id     ID
		header string
	}{{a, "Bearer for-alpha"}, {b, "Bearer for-bravo"}} {
		secret := StoreSecretName(SignalLogs, c.id, "audit")
		if err := secrets.WriteValue(ctx, secret, StoreAuthKey, c.header); err != nil {
			t.Fatal(err)
		}
		if _, err := r.AddStore(ctx, Store{ClusterID: c.id, Signal: SignalLogs, Name: "audit", Kind: LogStoreKindLoki, URL: "https://audit.example", AuthSecretName: secret}, SecretWrites{}); err != nil {
			t.Fatal(err)
		}
	}
	// only alpha has a store named "private"
	if _, err := r.AddStore(ctx, Store{ClusterID: a, Signal: SignalLogs, Name: "private", Kind: LogStoreKindLoki, URL: "https://p.example"}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if h, err := r.StoreAuthHeader(ctx, a, SignalLogs, "audit"); err != nil || h != "Bearer for-alpha" {
		t.Errorf("alpha's audit = %q, %v", h, err)
	}
	if h, err := r.StoreAuthHeader(ctx, b, SignalLogs, "audit"); err != nil || h != "Bearer for-bravo" {
		t.Errorf("bravo's audit = %q, %v", h, err)
	}
	if h, err := r.StoreAuthHeader(ctx, b, SignalLogs, "private"); !errors.Is(err, ErrStoreNotFound) || h != "" {
		t.Errorf("bravo reading alpha's store name: %q, %v", h, err)
	}
	if _, err := r.StoreAuthHeader(ctx, b, SignalTraces, "audit"); !errors.Is(err, ErrStoreNotFound) {
		t.Errorf("the other signal's audit: %v", err)
	}
	if _, err := r.GetStore(ctx, b, SignalLogs, "private"); !errors.Is(err, ErrStoreNotFound) {
		t.Errorf("GetStore of another cluster's name: %v", err)
	}
	if h, err := r.StoreAuthHeader(ctx, a, SignalLogs, StoreSecretName(SignalLogs, b, "audit")); !errors.Is(err, ErrStoreNotFound) || h != "" {
		t.Errorf("alpha reading by bravo's Secret name: %q, %v", h, err)
	}
	stores, err := r.GetStores(ctx, a)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range stores {
		if s.Name == "audit" && s.AuthHeader != "Bearer for-alpha" {
			t.Errorf("GetStores read %q for alpha's audit", s.AuthHeader)
		}
	}

	if err := r.Remove(ctx, a, secrets); err != nil {
		t.Fatal(err)
	}
	if _, err := secrets.ReadValue(ctx, StoreSecretName(SignalLogs, a, "audit"), StoreAuthKey); err == nil {
		t.Error("the Secret of a removed cluster's store is still there")
	}
	if _, err := secrets.ReadValue(ctx, StoreSecretName(SignalLogs, b, "audit"), StoreAuthKey); err != nil {
		t.Errorf("removing alpha took bravo's Secret: %v", err)
	}
	if left, _ := r.ListStores(ctx, a); len(left) != 0 {
		t.Errorf("a removed cluster still has stores %+v", left)
	}
}

// Runs against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset): a Secret name belongs to one
// store. A second store naming it is refused with ErrStoreSecretInUse (not ErrStoreExists), and the Secret name the old
// PATCH picks for a signal without a default is one no store holds, even when a demoted store still has the cluster's
// own old name.
func TestPostgres_ASecretNameBelongsToOneStore(t *testing.T) {
	r, _ := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "k1")
	own := LogSearchSecretName(id)
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "first", Kind: LogStoreKindLoki, URL: "https://a.example", AuthSecretName: own, IsDefault: true}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "second", Kind: LogStoreKindLoki, URL: "https://b.example", AuthSecretName: StoreSecretName(SignalLogs, id, "second"), IsDefault: true}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "third", Kind: LogStoreKindLoki, URL: "https://c.example", AuthSecretName: own}, SecretWrites{}); !errors.Is(err, ErrStoreSecretInUse) {
		t.Errorf("AddStore with a Secret name another store holds: %v, want ErrStoreSecretInUse", err)
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "first", Kind: LogStoreKindLoki, URL: "https://c.example"}, SecretWrites{}); !errors.Is(err, ErrStoreExists) {
		t.Errorf("AddStore with a name taken: %v, want ErrStoreExists", err)
	}
	cur, err := r.GetStore(ctx, id, SignalLogs, "second")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := r.ReplaceStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "second", Kind: LogStoreKindLoki, URL: "https://b.example", AuthSecretName: own, IsDefault: true, Version: cur.Version}, SecretWrites{}); !errors.Is(err, ErrStoreSecretInUse) {
		t.Errorf("ReplaceStore onto a Secret name another store holds: %v, want ErrStoreSecretInUse", err)
	}
	if _, err := r.DeleteStore(ctx, id, SignalLogs, "second", SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	// "first" is a plain store now and holds the cluster's own old name; the default is gone.
	free, err := r.FreeLegacySecretName(ctx, SignalLogs, id)
	if err != nil {
		t.Fatal(err)
	}
	if free == own || free != StoreSecretName(SignalLogs, id, DefaultStoreName) {
		t.Errorf("the free Secret name = %q, want %q (the cluster's own %q is first's)", free, StoreSecretName(SignalLogs, id, DefaultStoreName), own)
	}
	// Traces have no store: the cluster's own old name is free.
	if free, err := r.FreeLegacySecretName(ctx, SignalTraces, id); err != nil || free != TraceStoreSecretName(id) {
		t.Errorf("the free trace Secret name = %q, %v, want %q", free, err, TraceStoreSecretName(id))
	}
}

// A 0.8.4 pod that was still running after the migration wrote the old columns only. The default store follows them at
// the start of the next change of the cluster's stores, whatever that change is, and a change of the old columns the
// stores already read as is no change (no new config_version, no updated_at).
func TestPostgres_AStoreChangeFirstTakesTheOldColumnsThatMovedOn(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "k2a")
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "main", Kind: LogStoreKindLoki, URL: "https://a.example", Tenant: "t1"}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE clusters SET log_search_url = 'victorialogs+https://moved.example', log_search_tenant = 't2' WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "extra", Kind: LogStoreKindLoki, URL: "https://x.example"}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	d := defaultOf(t, r, id, SignalLogs)
	if d == nil || d.Name != "main" || d.Kind != LogStoreKindVictoriaLogs || d.URL != "https://moved.example" || d.Tenant != "t2" {
		t.Fatalf("the default after the change = %+v, want main as the columns moved it", d)
	}
	var col string
	if err := pool.QueryRow(ctx, `SELECT log_search_url FROM clusters WHERE id = $1`, id).Scan(&col); err != nil || col != "victorialogs+https://moved.example" {
		t.Errorf("the old column = %q, %v", col, err)
	}
	// Equal already: a change of another store does not touch the default row.
	var before time.Time
	if err := pool.QueryRow(ctx, `SELECT updated_at FROM cluster_stores WHERE cluster_id = $1 AND name = 'main'`, id).Scan(&before); err != nil {
		t.Fatal(err)
	}
	extra, err := r.GetStore(ctx, id, SignalLogs, "extra")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := r.ReplaceStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "extra", Kind: LogStoreKindLoki, URL: "https://y.example", Version: extra.Version}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	var after time.Time
	if err := pool.QueryRow(ctx, `SELECT updated_at FROM cluster_stores WHERE cluster_id = $1 AND name = 'main'`, id).Scan(&after); err != nil || !after.Equal(before) {
		t.Errorf("the default row was written though the columns read the same: %v -> %v, %v", before, after, err)
	}
}

// ReconcileAllStores, which auth-service runs at start, does the same for every cluster at once: the clusters whose old
// columns moved on get a new config_version and the default store of the columns, the others are not touched.
func TestPostgres_StartupReconcileFollowsTheOldColumnsOfEachCluster(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	moved := addTestCluster(t, r, "k2moved")
	same := addTestCluster(t, r, "k2same")
	for _, id := range []ID{moved, same} {
		if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalTraces, Name: "main", Kind: "tempo", URL: "https://t.example", ClusterValue: "c"}, SecretWrites{}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := pool.Exec(ctx, `UPDATE clusters SET trace_store_service = 'jaeger+mon/jaeger:16686', trace_store_url = NULL WHERE id = $1`, moved); err != nil {
		t.Fatal(err)
	}
	vMoved, _ := versionOf(t, r, moved)
	vSame, _ := versionOf(t, r, same)
	n, err := r.ReconcileAllStores(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Errorf("ReconcileAllStores changed %d clusters, want 1", n)
	}
	d := defaultOf(t, r, moved, SignalTraces)
	if d == nil || d.Kind != "jaeger" || d.Service != "mon/jaeger:16686" || d.URL != "" {
		t.Errorf("the moved cluster's default trace store = %+v", d)
	}
	if v, _ := versionOf(t, r, moved); v <= vMoved {
		t.Errorf("config_version of the moved cluster %d -> %d, want a new one", vMoved, v)
	}
	if v, _ := versionOf(t, r, same); v != vSame {
		t.Errorf("config_version of the cluster that did not move %d -> %d, want the same", vSame, v)
	}
	if n, err := r.ReconcileAllStores(ctx); err != nil || n != 0 {
		t.Errorf("a second ReconcileAllStores = %d, %v, want 0", n, err)
	}
}
