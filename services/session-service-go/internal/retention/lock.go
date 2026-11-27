package retention

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/pkg/turnlock"
)

// LockKey is the PostgreSQL advisory lock a chat purge run holds, so that of several session-service replicas one
// purges at a time; the database's other keys are in the same list (services/pkg/turnlock).
const LockKey = turnlock.ChatRetention

// Locker gives the turn to one replica at a time. TryLock does not wait: ok is false while another replica holds the
// lock, and release gives it back.
type Locker interface {
	TryLock(ctx context.Context) (release func(), ok bool, err error)
}

// turn is one scheduled run, taken through lock. A replica whose turn comes while another replica's run holds the lock
// leaves the turn to that run, which deletes what both would have and writes the one admin.retention.purge row, so a
// run's counts (open_approvals among them) are never split over two rows. The lock is held until that row is written.
// A lock that cannot be asked (the database down) is a failed run, recorded as RunOnce records one; a service that stops
// while it asks has run nothing and records nothing.
func (p Purger) turn(ctx context.Context, lock Locker) {
	release, ok, err := lock.TryLock(ctx)
	if err != nil {
		if ctx.Err() != nil {
			return
		}
		now := time.Now()
		if p.Now != nil {
			now = p.Now()
		}
		err = fmt.Errorf("retention: lock: %w", err)
		slog.Error("retention: chat purge not run", "error", err)
		p.record(ctx, now, Result{}, nil, err)
		return
	}
	if !ok {
		slog.Info("retention: another replica is purging the chats; this turn is left to it")
		return
	}
	defer release()
	p.RunOnce(ctx)
}

// PGLock is the Locker over the shared database: LockKey on a connection of its own for the run, outside the pool
// (services/pkg/turnlock, as auth-service's retention purge). The purge's statements and the run's audit row go
// through the pool, a batch of conversations in one short transaction and every other batch a statement of its own, so
// no transaction stays open for the run, and a pool of one connection (postgresql.pool.sessionService.maxConns: 1)
// still has that connection for them while the lock is held. A replica whose node is gone holds the lock until
// PostgreSQL drops its connection, and the turns that come meanwhile are left to it, the next day's run deleting what
// they would have.
type PGLock struct{ Pool *pgxpool.Pool }

// TryLock takes the lock on a new connection; ok is false while another session holds it.
func (l PGLock) TryLock(ctx context.Context) (func(), bool, error) {
	return turnlock.PG{Pool: l.Pool, Key: LockKey, Job: "retention"}.TryLock(ctx)
}
