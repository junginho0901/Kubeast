package cluster

import (
	"context"
	"errors"
	"testing"
)

// The old PATCH gives the metrics default store a Secret name as it gives the log store's: the one the columns name,
// else a name no store holds (a plain store may hold the cluster's own old one), and a clear of the header that read
// another name than the default store holds now is refused.
func TestPostgres_TheMetricsFreeSecretNameAndAStaleClear(t *testing.T) {
	r, _ := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "prom-secret")
	own := PrometheusSecretName(id)
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalMetrics, Name: DefaultStoreName, Kind: StoreKindPrometheus, URL: "https://a.example", AuthSecretName: own}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalMetrics, Name: "mimir", Kind: StoreKindPrometheus, URL: "https://m.example", IsDefault: true}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.DeleteStore(ctx, id, SignalMetrics, "mimir", SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	free, err := r.FreeLegacySecretName(ctx, SignalMetrics, id)
	if err != nil {
		t.Fatal(err)
	}
	if want := StoreSecretName(SignalMetrics, id, DefaultStoreName+"-2"); free == own || free != want {
		t.Fatalf("the free name = %q, want %q (the cluster's own %q is a plain store's)", free, want, own)
	}
	url := "https://c.example"
	if _, err := r.UpdateMetaStoring(ctx, id, MetaPatch{PrometheusURL: &url, PrometheusAuthSecretName: &free}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if d := defaultOf(t, r, id, SignalMetrics); d == nil || d.AuthSecretName != free {
		t.Fatalf("the new default row = %+v", d)
	}
	none, stale := "", own
	if _, err := r.UpdateMetaStoring(ctx, id, MetaPatch{PrometheusAuthSecretName: &none, PrometheusAuthUnnamed: &stale}, SecretWrites{}); !errors.Is(err, ErrStoreChanged) {
		t.Fatalf("a clear that read another Secret: %v, want ErrStoreChanged", err)
	}
	read, _ := r.PrometheusAuthSecretName(ctx, id)
	if _, err := r.UpdateMetaStoring(ctx, id, MetaPatch{PrometheusAuthSecretName: &none, PrometheusAuthUnnamed: &read}, SecretWrites{}); err != nil {
		t.Fatalf("the clear after a read again: %v", err)
	}
}
