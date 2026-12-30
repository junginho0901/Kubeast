package repository

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// The wrong passwords a signed-in person may send when asked to confirm theirs.
const (
	PasswordConfirmSignInMax  = 5
	PasswordConfirmAccountMax = 20
	PasswordConfirmWindow     = 24 * time.Hour
)

// PasswordConfirmCount is what counting one confirmation said. With SignInEnded or Closed nothing was counted and the
// password is not to be compared.
type PasswordConfirmCount struct {
	SignInEnded bool      // the sign-in has no try left
	Closed      bool      // the account has none until RetryAt
	SignIn      int       // tries of this sign-in, this one among them
	Account     int       // tries of the account in its window, this one among them
	RetryAt     time.Time // when the account's window ends
}

// CountPasswordConfirm counts a confirmation as wrong before the password is compared, so requests sent at the same
// moment share the limits: the sign-in's row first, then the account's (auth_time 0), in one transaction. The sign-in's
// goes first so that one session sending many at once adds to the account only what it may compare.
func (r *Repository) CountPasswordConfirm(ctx context.Context, userID string, authTime int64) (PasswordConfirmCount, error) {
	var count PasswordConfirmCount
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return count, err
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()

	err = tx.QueryRow(ctx,
		`INSERT INTO password_confirm_failures AS f (user_id, auth_time, failures, first_at, last_at) VALUES ($1, $2, 1, NOW(), NOW())
		 ON CONFLICT (user_id, auth_time) DO UPDATE SET failures = f.failures + 1, last_at = NOW() WHERE f.failures < $3
		 RETURNING f.failures`,
		userID, authTime, PasswordConfirmSignInMax,
	).Scan(&count.SignIn)
	if errors.Is(err, pgx.ErrNoRows) {
		return PasswordConfirmCount{SignInEnded: true}, nil
	}
	if err != nil {
		return PasswordConfirmCount{}, err
	}

	var firstAt time.Time
	err = tx.QueryRow(ctx,
		`INSERT INTO password_confirm_failures AS f (user_id, auth_time, failures, first_at, last_at) VALUES ($1, 0, 1, NOW(), NOW())
		 ON CONFLICT (user_id, auth_time) DO UPDATE SET
		     failures = CASE WHEN f.first_at <= NOW() - make_interval(secs => $2) THEN 1 ELSE f.failures + 1 END,
		     first_at = CASE WHEN f.first_at <= NOW() - make_interval(secs => $2) THEN NOW() ELSE f.first_at END,
		     last_at = NOW()
		 WHERE f.failures < $3 OR f.first_at <= NOW() - make_interval(secs => $2)
		 RETURNING f.failures, f.first_at`,
		userID, PasswordConfirmWindow.Seconds(), PasswordConfirmAccountMax,
	).Scan(&count.Account, &firstAt)
	if errors.Is(err, pgx.ErrNoRows) {
		if err := tx.QueryRow(ctx, `SELECT first_at FROM password_confirm_failures WHERE user_id = $1 AND auth_time = 0`, userID).Scan(&firstAt); err != nil {
			return PasswordConfirmCount{}, err
		}
		return PasswordConfirmCount{Closed: true, RetryAt: firstAt.Add(PasswordConfirmWindow)}, nil
	}
	if err != nil {
		return PasswordConfirmCount{}, err
	}
	count.RetryAt = firstAt.Add(PasswordConfirmWindow)
	return count, tx.Commit(ctx)
}

// PasswordConfirmClosed says whether the account has no confirmation left in its window, as counting one would.
func (r *Repository) PasswordConfirmClosed(ctx context.Context, userID string) (bool, error) {
	var closed bool
	err := r.pool.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM password_confirm_failures
		  WHERE user_id = $1 AND auth_time = 0 AND failures >= $2 AND first_at > NOW() - make_interval(secs => $3))`,
		userID, PasswordConfirmAccountMax, PasswordConfirmWindow.Seconds(),
	).Scan(&closed)
	return closed, err
}

// ClearPasswordConfirm forgets the wrong passwords of a sign-in and of its account after the right one, in the order
// they are counted.
func (r *Repository) ClearPasswordConfirm(ctx context.Context, userID string, authTime int64) error {
	if _, err := r.pool.Exec(ctx, `DELETE FROM password_confirm_failures WHERE user_id = $1 AND auth_time = $2`, userID, authTime); err != nil {
		return err
	}
	return r.ClearPasswordConfirmAccount(ctx, userID)
}

// ClearPasswordConfirmAccount forgets the account's count, as a password sign-in does.
func (r *Repository) ClearPasswordConfirmAccount(ctx context.Context, userID string) error {
	_, err := r.pool.Exec(ctx, `DELETE FROM password_confirm_failures WHERE user_id = $1 AND auth_time = 0`, userID)
	return err
}

// DeletePasswordConfirmFailures deletes the accounts' counts whose window has ended and the sign-ins' last counted
// more than signInKeep ago. The limits do not wait for it: an ended window starts again when it is next counted.
func (r *Repository) DeletePasswordConfirmFailures(ctx context.Context, signInKeep time.Duration) (int64, error) {
	tag, err := r.pool.Exec(ctx,
		`DELETE FROM password_confirm_failures
		  WHERE (auth_time = 0 AND first_at < NOW() - make_interval(secs => $1))
		     OR (auth_time <> 0 AND last_at < NOW() - make_interval(secs => $2))`,
		PasswordConfirmWindow.Seconds(), signInKeep.Seconds(),
	)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}
