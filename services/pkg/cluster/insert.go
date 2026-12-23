package cluster

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
)

// ErrOutcomeUnknown: the answer of a registration's INSERT was lost and no row was read back, so it may or may not be
// saved: the database can still be storing it.
var ErrOutcomeUnknown = errors.New("cluster: whether the registration was saved is unknown")

// insertReadBackWait is the time of the read that settles an INSERT whose answer was lost.
const insertReadBackWait = 5 * time.Second

var (
	// registrationWait is the time a registration's statements and its Secret write have together, apart from the
	// request's.
	registrationWait = 10 * time.Second
	// secretWriteWait is the Secret write's share of it, which leaves the commit some.
	secretWriteWait = 8 * time.Second
)

// RegistrationLimit is how long storing a registration may go on after its request is gone: a server told to stop
// waits at least this long and the audit row's time.
func RegistrationLimit() time.Duration { return registrationWait + insertReadBackWait }

// registrationContext is ctx's values for registrationWait: the caller leaving does not end a statement on it.
func registrationContext(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.WithoutCancel(ctx), registrationWait)
}

// settleInsert runs insert on ctx, a registrationContext, and, when its answer is lost rather than a refusal of the
// database, reads the row back: a row that is mine is a registration that is done, another's row is a failed one, and no
// row or a read that fails leaves the outcome unknown.
func settleInsert(ctx context.Context, mine func(*Meta) bool, insert, readBack func(context.Context) (*Meta, error)) (*Meta, error) {
	m, err := insert(ctx)
	if err == nil {
		return m, nil
	}
	// An ERROR ends the statement unsaved; after a FATAL the connection is gone and the row may be stored.
	var refused *pgconn.PgError
	if errors.As(err, &refused) && refused.SeverityUnlocalized == "ERROR" {
		return nil, err
	}
	fresh, cancel := context.WithTimeout(context.WithoutCancel(ctx), insertReadBackWait)
	defer cancel()
	m, readErr := readBack(fresh)
	switch {
	case readErr == nil && mine(m):
		return m, nil
	case readErr == nil:
		return nil, err
	}
	return nil, fmt.Errorf("%w: %w", ErrOutcomeUnknown, err)
}
