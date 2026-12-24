package temporary

import (
	"context"
	"os"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/pkg/turnlock"
)

// Against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset): the lock the sweep takes is the
// database's, so a second pod's sweep, on another connection, has no turn while the first holds it.
func TestOnlyOnePodHasTheTurn(t *testing.T) {
	raw := os.Getenv("DBMIGRATE_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("DBMIGRATE_TEST_DATABASE_URL not set: needs a PostgreSQL server")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, raw)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	lock := turnlock.PG{Pool: pool, Key: LockKey, Job: "test"}
	release, ok, err := lock.TryLock(ctx)
	if err != nil || !ok {
		t.Fatalf("the first pod's turn: %v %v", ok, err)
	}
	st, au := &fakeStore{ended: ended()}, &fakeAudit{}
	if n := (Sweeper{Store: st, Lock: lock, Audit: au}).Once(ctx); n != 0 || len(st.calls) != 0 || len(au.got) != 0 {
		t.Fatalf("a second pod ended %d (store calls %v, rows %d) while the first held the turn", n, st.calls, len(au.got))
	}
	release()
	if n := (Sweeper{Store: st, Lock: lock, Audit: au}).Once(ctx); n != 2 {
		t.Fatalf("after the first gave the turn back, a pod ended %d, want 2", n)
	}
}
