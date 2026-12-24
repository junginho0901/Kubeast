package cluster

import (
	"context"
	"os"
	"strings"
	"testing"
)

// Runs against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset): what migration 00049 does with
// the old Prometheus columns. One default row for a cluster that names a URL or a Service (the URL first), the address
// as it was (no prefix), the Secret name, the tenant and the cluster label kept; none for a cluster that names neither.
func TestPostgres_MigrationMovesThePrometheusColumnsIntoDefaultRows(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	raw, err := os.ReadFile("../dbmigrate/migrations/00049_cluster_stores_metrics.sql")
	if err != nil {
		t.Fatal(err)
	}
	up := string(raw)
	up = up[strings.Index(up, "-- +goose Up"):strings.Index(up, "-- +goose Down")]
	if _, err := pool.Exec(ctx, `DELETE FROM cluster_stores WHERE signal = 'metrics'`); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct{ id, set string }{
		{"m-url", `prometheus_url = 'https://prom.example', prometheus_service = 'monitoring/prom:9090', prometheus_auth_secret_name = 'cluster-prometheus-m-url', prometheus_tenant = 't1', prometheus_cluster_label = 'lab'`},
		{"m-svc", `prometheus_service = 'monitoring/prom:9090'`},
		{"m-none", `prometheus_tenant = 'only-a-tenant', prometheus_cluster_label = 'only-a-label'`},
	} {
		if _, err := pool.Exec(ctx, `INSERT INTO clusters (id, display_name, mode) VALUES ($1, $1, 'external')`, c.id); err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, `UPDATE clusters SET `+c.set+` WHERE id = $1`, c.id); err != nil {
			t.Fatal(err)
		}
	}
	// the statements before the INSERT are the constraints, which a database at 00049 already has
	if _, err := pool.Exec(ctx, up[strings.Index(up, "INSERT INTO cluster_stores"):]); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, up[strings.Index(up, "INSERT INTO cluster_stores"):]); err != nil {
		t.Fatalf("a second run: %v", err)
	}
	u := defaultOf(t, r, "m-url", SignalMetrics)
	if u == nil || u.Name != DefaultStoreName || u.Kind != StoreKindPrometheus || u.URL != "https://prom.example" || u.Service != "" ||
		u.AuthSecretName != "cluster-prometheus-m-url" || u.Tenant != "t1" || u.ClusterValue != "lab" {
		t.Errorf("the URL cluster's default store: %+v", u)
	}
	if s := defaultOf(t, r, "m-svc", SignalMetrics); s == nil || s.URL != "" || s.Service != "monitoring/prom:9090" {
		t.Errorf("the Service cluster's default store: %+v", s)
	}
	if n := defaultOf(t, r, "m-none", SignalMetrics); n != nil {
		t.Errorf("a cluster with no address got a store: %+v", n)
	}
}

// A profiles store is a row the table takes now (00049); its kind is pyroscope, and no old column holds it.
func TestPostgres_AProfilesStoreTakesNoOldColumns(t *testing.T) {
	r, _ := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "Profiles")
	s, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalProfiles, Name: "pyro", Kind: StoreKindPyroscope, URL: "https://pyro.example"}, SecretWrites{})
	if err != nil || !s.IsDefault {
		t.Fatalf("AddStore: %+v, %v", s, err)
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalProfiles, Name: "bad", Kind: "tempo", URL: "https://x.example"}, SecretWrites{}); err == nil {
		t.Error("a profiles store of another kind was added")
	}
}

// The old Prometheus columns and the metrics default store are written together: the old PATCH writes the store, a
// store that becomes the default writes the columns, deleting the default clears the address but keeps the label.
func TestPostgres_OldPrometheusColumnsAndMetricsStoresAreWrittenTogether(t *testing.T) {
	r, _ := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "Prom both ways")
	url, tenant, label := "https://prom.example", "team-a", "both"
	if _, err := r.UpdateMeta(ctx, id, MetaPatch{PrometheusURL: &url, PrometheusTenant: &tenant, PrometheusClusterLabel: &label}); err != nil {
		t.Fatalf("old PATCH: %v", err)
	}
	d := defaultOf(t, r, id, SignalMetrics)
	if d == nil || d.Name != DefaultStoreName || d.Kind != StoreKindPrometheus || d.URL != url || d.Tenant != tenant || d.ClusterValue != label {
		t.Fatalf("the old PATCH left the default store %+v", d)
	}
	second, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalMetrics, Name: "mimir", Kind: StoreKindPrometheus, URL: "https://mimir.example"}, SecretWrites{})
	if err != nil || second.IsDefault {
		t.Fatalf("AddStore: %+v, %v", second, err)
	}
	if info, _ := r.Get(ctx, id); info.PrometheusURL != url {
		t.Errorf("a plain store moved the old columns: %q", info.PrometheusURL)
	}
	second.IsDefault = true
	if _, err := r.ReplaceStore(ctx, *second, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if info, _ := r.Get(ctx, id); info.PrometheusURL != "https://mimir.example" || info.PrometheusTenant != "" || info.PrometheusClusterLabel != "" {
		t.Errorf("old columns after the default changed: %+v", info)
	}
	if _, err := r.DeleteStore(ctx, id, SignalMetrics, "mimir", SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if info, _ := r.Get(ctx, id); info.PrometheusURL != "" || info.PrometheusService != "" {
		t.Errorf("old columns after the default was deleted: %+v", info)
	}
	none := ""
	if _, err := r.UpdateMeta(ctx, id, MetaPatch{PrometheusURL: &none}); err != nil {
		t.Fatal(err)
	}
	if d := defaultOf(t, r, id, SignalMetrics); d != nil {
		t.Errorf("a cleared old column left the default %+v", d)
	}
}
