package repository_test

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
)

// The wrong confirmations on the real schema: a sign-in has five tries and an account twenty in 24 hours, also when
// they are sent at the same moment; a refused one counts nothing; a new password, the right one and the cleanup forget
// them; a deleted user takes its rows along.
func TestPostgresPasswordConfirmCounts(t *testing.T) {
	pool := migratedDatabase(t)
	ctx := context.Background()
	repo := repository.New(pool)
	role := roleID(t, pool, "t-confirm")
	exec(t, pool, `INSERT INTO auth_users (id, name, email, role_id, password_hash) VALUES ('c', 'c', 'c@example.com', $1, 'x')`, role)
	failures := func(authTime int64) (n int) {
		t.Helper()
		if err := pool.QueryRow(ctx, `SELECT COALESCE(SUM(failures), 0) FROM password_confirm_failures WHERE user_id = 'c' AND auth_time = $1`, authTime).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	together := func(n int, authTime int64) (counted, ended, closed int) {
		t.Helper()
		var wg sync.WaitGroup
		var mu sync.Mutex
		for range n {
			wg.Add(1)
			go func() {
				defer wg.Done()
				got, err := repo.CountPasswordConfirm(ctx, "c", authTime)
				mu.Lock()
				defer mu.Unlock()
				switch {
				case err != nil:
					t.Errorf("count: %v", err)
				case got.SignInEnded:
					ended++
				case got.Closed:
					closed++
				default:
					counted++
				}
			}()
		}
		wg.Wait()
		return counted, ended, closed
	}

	if counted, ended, closed := together(100, 1); counted != 5 || ended != 95 || closed != 0 || failures(0) != 5 {
		t.Fatalf("one sign-in: counted %d, ended %d, closed %d, account %d", counted, ended, closed, failures(0))
	}
	exec(t, pool, `UPDATE password_confirm_failures SET failures = 19 WHERE auth_time = 0`)
	if counted, _, closed := together(50, 2); counted != 1 || failures(0) != 20 || failures(2) != 1 || closed != 49 {
		t.Fatalf("the account's last try: counted %d, account %d, sign-in %d", counted, failures(0), failures(2))
	}
	got, err := repo.CountPasswordConfirm(ctx, "c", 3)
	if err != nil || !got.Closed || failures(3) != 0 || got.RetryAt.Before(time.Now().Add(23*time.Hour)) {
		t.Fatalf("closed: %+v, %v, sign-in %d", got, err, failures(3))
	}

	// The window ends without the cleanup.
	exec(t, pool, `UPDATE password_confirm_failures SET first_at = NOW() - INTERVAL '25 hours' WHERE auth_time = 0`)
	if got, err := repo.CountPasswordConfirm(ctx, "c", 3); err != nil || got.Closed || got.Account != 1 || got.SignIn != 1 {
		t.Fatalf("a new window: %+v, %v", got, err)
	}

	if err := repo.ClearPasswordConfirm(ctx, "c", 3); err != nil || failures(3) != 0 || failures(0) != 0 || failures(1) != 5 {
		t.Fatalf("clear: %v", err)
	}
	for name, change := range map[string]func() error{
		"a password":           func() error { return repo.UpdateUserPassword(ctx, "c", "y", false) },
		"a temporary password": func() error { return repo.UpdateUserPassword(ctx, "c", "t", true) },
		"a reset":              func() error { return repo.SetTemporaryPassword(ctx, nil, "c", "u") },
		"the person's own password": func() error {
			if err := repo.SetTemporaryPassword(ctx, nil, "c", "v"); err != nil {
				return err
			}
			if _, err := repo.CountPasswordConfirm(ctx, "c", 4); err != nil {
				return err
			}
			version, err := repo.GetTokenVersion(ctx, "c")
			if err != nil {
				return err
			}
			_, stored, err := repo.ReplaceTemporaryPassword(ctx, "c", "v", "w", version)
			if err == nil && !stored {
				err = errors.New("not stored")
			}
			return err
		},
		"a password ending the tokens": func() error {
			u, err := repo.GetUserByID(ctx, "c")
			if err != nil {
				return err
			}
			_, stored, err := repo.UpdateUserPasswordEndingTokens(ctx, "c", u.PasswordHash, "z", u.TokenVersion)
			if err == nil && !stored {
				err = errors.New("not stored")
			}
			return err
		},
	} {
		if _, err := repo.CountPasswordConfirm(ctx, "c", 4); err != nil {
			t.Fatal(err)
		}
		if err := change(); err != nil || failures(0) != 0 {
			t.Fatalf("%s: %v, account %d", name, err, failures(0))
		}
	}

	if _, err := repo.CountPasswordConfirm(ctx, "c", 5); err != nil {
		t.Fatal(err)
	}
	exec(t, pool, `UPDATE password_confirm_failures SET last_at = NOW() - INTERVAL '10 hours' WHERE auth_time = 1`)
	exec(t, pool, `UPDATE password_confirm_failures SET first_at = NOW() - INTERVAL '25 hours' WHERE auth_time = 0`)
	if n, err := repo.DeletePasswordConfirmFailures(ctx, 9*time.Hour); err != nil || n != 2 || failures(5) != 1 {
		t.Fatalf("cleanup: %d, %v", n, err)
	}
	exec(t, pool, `DELETE FROM auth_users WHERE id = 'c'`)
	var left int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM password_confirm_failures`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("rows of a deleted user: %d, %v", left, err)
	}
}
