package cluster

import (
	"context"
	"errors"
	"testing"
)

// The caller read x's Secret while x was the default; one write then made x a plain store, so the signal has no default
// row. The clear with the stale read is refused (x holds the Secret the caller would delete); after a read again it goes
// through and x keeps its Secret.
func TestPostgres_TheOldPatchThatClearsAuthWithNoDefaultRowIsRefusedForASecretAStoreHolds(t *testing.T) {
	r, _ := migratedRegistry(t)
	ctx := context.Background()
	id := addTestCluster(t, r, "clear-unset-default")
	sx := StoreSecretName(SignalLogs, id, "x")
	if _, err := r.AddStore(ctx, Store{ClusterID: id, Signal: SignalLogs, Name: "x", Kind: LogStoreKindLoki, URL: "https://x.example", AuthSecretName: sx, IsDefault: true}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	read, _ := r.LogSearchAuthSecretName(ctx, id)
	if read != sx {
		t.Fatalf("read %q, want %q", read, sx)
	}
	x, err := r.GetStore(ctx, id, SignalLogs, "x")
	if err != nil {
		t.Fatal(err)
	}
	x.IsDefault = false
	if _, err := r.ReplaceStore(ctx, *x, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	none := ""
	if _, err := r.UpdateMetaStoring(ctx, id, MetaPatch{LogSearchAuthSecretName: &none, LogSearchAuthUnnamed: &read}, SecretWrites{}); !errors.Is(err, ErrStoreChanged) {
		t.Fatalf("the stale clear: %v, want ErrStoreChanged", err)
	}
	reread, _ := r.LogSearchAuthSecretName(ctx, id)
	if _, err := r.UpdateMetaStoring(ctx, id, MetaPatch{LogSearchAuthSecretName: &none, LogSearchAuthUnnamed: &reread}, SecretWrites{}); err != nil {
		t.Fatalf("the clear after a read again: %v", err)
	}
	if got, _ := r.GetStore(ctx, id, SignalLogs, "x"); got.AuthSecretName != sx {
		t.Errorf("x.auth = %q, want %q", got.AuthSecretName, sx)
	}
}
