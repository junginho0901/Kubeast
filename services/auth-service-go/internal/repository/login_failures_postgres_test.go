package repository_test

import (
	"context"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
)

// The sign-in lock count on the real schema, one statement per wrong password: failures inside the window count and the
// one reaching the threshold locks for the window's length, a streak older than the window starts again, threshold 0
// never locks, an account that is gone counts nothing, and wrong passwords sent at the same moment each count — the
// count read before and written after would let them all store the same number.
func TestPostgresLoginFailuresCountInOneStatement(t *testing.T) {
	pool := migratedDatabase(t)
	ctx := context.Background()
	repo := repository.New(pool)
	role := roleID(t, pool, "t-lock")
	exec(t, pool, `INSERT INTO auth_users (id, name, email, role_id, password_hash) VALUES ('lock', 'lock', 'lock@example.com', $1, 'x')`, role)
	t0 := time.Date(2026, 11, 21, 7, 0, 0, 0, time.UTC)
	window := 15 * time.Minute
	count := func(at time.Time, threshold int) (int, *time.Time) {
		t.Helper()
		n, until, err := repo.CountLoginFailure(ctx, "lock", at, at.Add(-window), at.Add(window), threshold)
		if err != nil {
			t.Fatalf("count at %v: %v", at, err)
		}
		return n, until
	}
	setCount := func(failures int, last any) {
		t.Helper()
		exec(t, pool, `UPDATE auth_users SET failed_logins = $1, last_failed_login = $2, locked_until = NULL WHERE id = 'lock'`, failures, last)
	}

	for i := 1; i <= 4; i++ {
		if n, until := count(t0.Add(time.Duration(i)*time.Minute), 5); n != i || until != nil {
			t.Fatalf("failure %d: count %d, locked until %v", i, n, until)
		}
	}
	if n, until := count(t0.Add(5*time.Minute), 5); n != 5 || until == nil || !until.Equal(t0.Add(20*time.Minute)) {
		t.Fatalf("the fifth: count %d, locked until %v, want 5 and %v", n, until, t0.Add(20*time.Minute))
	}

	setCount(4, t0)
	if n, until := count(t0.Add(window+time.Second), 5); n != 1 || until != nil {
		t.Fatalf("a streak older than the window: count %d, locked until %v, want 1 and none", n, until)
	}
	setCount(4, t0)
	if n, until := count(t0.Add(window), 5); n != 5 || until == nil {
		t.Fatalf("a streak inside the window: count %d, locked until %v, want 5 and a lock", n, until)
	}
	setCount(99, t0)
	if n, until := count(t0, 0); n != 100 || until != nil {
		t.Fatalf("threshold 0: count %d, locked until %v, want 100 and no lock", n, until)
	}
	if n, until, err := repo.CountLoginFailure(ctx, "nobody", t0, t0.Add(-window), t0.Add(window), 5); err != nil || n != 0 || until != nil {
		t.Fatalf("an account that is gone: %d, %v, %v", n, until, err)
	}

	setCount(0, nil)
	const together = 20
	at := t0.Add(time.Hour)
	got := make([]int, together)
	var wg sync.WaitGroup
	for i := range together {
		wg.Add(1)
		go func() {
			defer wg.Done()
			n, _, err := repo.CountLoginFailure(ctx, "lock", at, at.Add(-window), at.Add(window), 0)
			if err != nil {
				t.Errorf("count %d: %v", i, err)
			}
			got[i] = n
		}()
	}
	wg.Wait()
	slices.Sort(got)
	want := make([]int, together)
	for i := range want {
		want[i] = i + 1
	}
	if !slices.Equal(got, want) {
		t.Fatalf("%d wrong passwords at once stored %v, want each its own count 1..%d", together, got, together)
	}
}
