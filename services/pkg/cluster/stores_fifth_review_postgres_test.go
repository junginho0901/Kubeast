package cluster

import (
	"context"
	"errors"
	"testing"
)

// An old PATCH cleared the address and kept the auth, so the signal has no default row while the column still names the
// Secret. A clear of that auth is not refused: no store holds the name, and the caller deletes it.
func TestPostgres_TheOldPatchThatClearsAuthPassesWhenTheSignalHasNoDefaultRow(t *testing.T) {
	r, _ := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "clear-no-default")
	s := LogSearchSecretName(id)
	u := "https://loki.example"
	if _, err := r.UpdateMetaStoring(ctx, id, MetaPatch{LogSearchURL: &u, LogSearchAuthSecretName: &s}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	none := ""
	if _, err := r.UpdateMeta(ctx, id, MetaPatch{LogSearchURL: &none}); err != nil {
		t.Fatal(err)
	}
	read, _ := r.LogSearchAuthSecretName(ctx, id)
	if read != s {
		t.Fatalf("the column names %q, want %q", read, s)
	}
	if _, err := r.UpdateMetaStoring(ctx, id, MetaPatch{LogSearchAuthSecretName: &none, LogSearchAuthUnnamed: &read}, SecretWrites{}); err != nil {
		t.Fatalf("clear of an auth with no default row: %v", err)
	}
	if got, _ := r.LogSearchAuthSecretName(ctx, id); got != "" {
		t.Errorf("the column still names %q", got)
	}
}

// The column names x's Secret after an old pod's write, y is the default: the clear is refused once, then clears the
// default's auth only.
func TestPostgres_TheOldPatchThatClearsAuthInTheOldPodsWriteStateIsRefusedOnceThenClearsTheDefault(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "clear-old-pod")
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
	none := ""
	read, _ := r.LogSearchAuthSecretName(ctx, id)
	if _, err := r.UpdateMetaStoring(ctx, id, MetaPatch{LogSearchAuthSecretName: &none, LogSearchAuthUnnamed: &read}, SecretWrites{}); !errors.Is(err, ErrStoreChanged) {
		t.Fatalf("first clear: %v, want ErrStoreChanged", err)
	}
	read, _ = r.LogSearchAuthSecretName(ctx, id)
	if _, err := r.UpdateMetaStoring(ctx, id, MetaPatch{LogSearchAuthSecretName: &none, LogSearchAuthUnnamed: &read}, SecretWrites{}); err != nil || read != sy {
		t.Fatalf("second clear: read %q err %v, want %q and nil", read, err, sy)
	}
	x, _ := r.GetStore(ctx, id, SignalLogs, "x")
	y, _ := r.GetStore(ctx, id, SignalLogs, "y")
	if x.AuthSecretName != sx || y.AuthSecretName != "" {
		t.Errorf("x.auth=%q y.auth=%q, want %q and empty", x.AuthSecretName, y.AuthSecretName, sx)
	}
}
