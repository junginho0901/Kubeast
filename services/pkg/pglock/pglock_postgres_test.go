package pglock

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Runs against PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL; skipped when unset. Advisory locks
// need no schema, so it uses that database as it is, with a key no other test takes.
func pool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	raw := os.Getenv("DBMIGRATE_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("DBMIGRATE_TEST_DATABASE_URL not set: needs a PostgreSQL server")
	}
	p, err := pgxpool.New(context.Background(), raw)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(p.Close)
	return p
}

// heldWithin asks l for the lock until it holds it or d passes: the server frees a session lock when the backend of
// the connection that held it ends, a moment after the client closed the connection.
func heldWithin(ctx context.Context, l *Lock, d time.Duration) bool {
	for deadline := time.Now().Add(d); ; time.Sleep(20 * time.Millisecond) {
		if l.Held(ctx) {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
	}
}

// Of two processes one holds the lock and keeps it; when it gives the lock up (it stops, or its
// connection closes) the other takes it at its next try; one process alone holds it at once.
func TestPostgresOneProcessHoldsTheLock(t *testing.T) {
	p := pool(t)
	ctx := context.Background()
	const key int64 = 0x6b62746573746c6b
	a, b := New(p, key), New(p, key)
	t.Cleanup(a.Close)
	t.Cleanup(b.Close)
	if !a.Held(ctx) {
		t.Fatal("a process alone did not take the lock")
	}
	if b.Held(ctx) {
		t.Fatal("a second process took a held lock")
	}
	if !a.Held(ctx) || b.Held(ctx) {
		t.Fatal("the holder lost the lock, or the other took it, with nothing changed")
	}
	// the holder's connection goes (a process killed): the server releases the lock
	if err := a.conn.Close(ctx); err != nil {
		t.Fatal(err)
	}
	if !heldWithin(ctx, b, 5*time.Second) {
		t.Fatal("the other process did not take the lock its holder gave up")
	}
	if a.Held(ctx) {
		t.Fatal("the old holder took the lock back while the other holds it")
	}
	b.Close()
	if !heldWithin(ctx, a, 5*time.Second) {
		t.Fatal("the lock was not free after its holder closed it")
	}
}

// The lock's connection asks the server for keepalives (10 s quiet, every 5 s, 3 probes), so a holder whose
// node is gone loses the lock within about 25 s.
func TestPostgresTheLockConnectionHasKeepalives(t *testing.T) {
	p := pool(t)
	ctx := context.Background()
	l := New(p, 0x6b62746573746b61)
	t.Cleanup(l.Close)
	if !l.Held(ctx) {
		t.Fatal("a process alone did not take the lock")
	}
	var idle, interval, count string
	if err := l.conn.QueryRow(ctx, `SELECT current_setting('tcp_keepalives_idle'), current_setting('tcp_keepalives_interval'),
		current_setting('tcp_keepalives_count')`).Scan(&idle, &interval, &count); err != nil {
		t.Fatal(err)
	}
	if idle != "10" || interval != "5" || count != "3" {
		t.Fatalf("keepalives idle %s, interval %s, count %s; want 10, 5, 3", idle, interval, count)
	}
}

// end ends the server's session of l's connection, as a database restart does, and waits until it is gone.
func end(t *testing.T, p *pgxpool.Pool, l *Lock) {
	t.Helper()
	var ended bool
	if err := p.QueryRow(context.Background(), `SELECT pg_terminate_backend($1, 5000)`, int32(l.conn.PgConn().PID())).
		Scan(&ended); err != nil || !ended {
		t.Fatalf("the lock's session was not ended: %v %v", ended, err)
	}
}

// A holder whose connection died takes the lock again in the same call.
func TestPostgresAHolderThatLostItsConnectionTakesTheLockAtOnce(t *testing.T) {
	p := pool(t)
	ctx := context.Background()
	const key int64 = 0x6b62746573747261
	a, b := New(p, key), New(p, key)
	t.Cleanup(a.Close)
	t.Cleanup(b.Close)
	if !a.HeldRejoining(ctx) || b.HeldRejoining(ctx) {
		t.Fatal("of two processes the first did not hold the lock alone")
	}
	end(t, p, a)
	if !a.HeldRejoining(ctx) {
		t.Fatal("the call that found the connection dead did not take the lock again")
	}
	if b.HeldRejoining(ctx) {
		t.Fatal("two processes hold the lock")
	}
	// the other's own connection dies: it connects again and is still refused
	end(t, p, b)
	if b.HeldRejoining(ctx) || !a.HeldRejoining(ctx) {
		t.Fatal("the lock moved to a process whose connection died while it was held")
	}
}

// A holder that lost the lock to another process is told it does not hold it.
func TestPostgresAHolderWhoseLockWasTakenDoesNotHoldIt(t *testing.T) {
	p := pool(t)
	ctx := context.Background()
	const key int64 = 0x6b62746573747262
	a, b := New(p, key), New(p, key)
	t.Cleanup(a.Close)
	t.Cleanup(b.Close)
	if !a.HeldRejoining(ctx) {
		t.Fatal("a process alone did not take the lock")
	}
	end(t, p, a)
	if !b.HeldRejoining(ctx) {
		t.Fatal("the other did not take the lock its holder lost")
	}
	if a.HeldRejoining(ctx) {
		t.Fatal("the old holder says it holds a lock the other has")
	}
}

// After a database restart every session is gone: the process that did not hold the lock, asking first, takes it in
// that call.
func TestPostgresAWaiterThatLostItsConnectionTakesAFreeLockAtOnce(t *testing.T) {
	p := pool(t)
	ctx := context.Background()
	const key int64 = 0x6b62746573747263
	a, b := New(p, key), New(p, key)
	t.Cleanup(a.Close)
	t.Cleanup(b.Close)
	if !a.HeldRejoining(ctx) || b.HeldRejoining(ctx) {
		t.Fatal("of two processes the first did not hold the lock alone")
	}
	end(t, p, a)
	end(t, p, b)
	if !b.HeldRejoining(ctx) {
		t.Fatal("the call that found the connection dead did not take the free lock")
	}
	if a.HeldRejoining(ctx) {
		t.Fatal("two processes hold the lock")
	}
}
