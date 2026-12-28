// Package turnlock gives a periodic job's turn to one replica at a time through a PostgreSQL advisory lock, and holds
// the database's advisory lock keys in one list.
package turnlock

import (
	"context"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// The advisory lock keys of the shared database, one per job that takes turns; a new one is added here, different from
// every other (TestKeysDiffer). ai-service's hourly investigation cap (HOURLY_CAP_LOCK in
// services/ai-service/app/services/investigation/store.py) is held to them by the same test.
const (
	// auth-service's retention purge (internal/retention, "kbretent")
	AuthRetention int64 = 0x6b62726574656e74
	// session-service's chat retention purge (internal/retention, "kbchatrt")
	ChatRetention int64 = 0x6b62636861747274
	// auth-service's audit sink dispatcher (internal/auditsink)
	AuditSinks int64 = 0x6b62617564736e6b
	// auth-service's audit chain sealing and anchor transactions (internal/auditchain)
	AuditChain       int64 = 7_432_119_027
	AuditChainAnchor int64 = 7_432_119_028
	// k8s-service's writer of clusters.health_status ("kubeast-health-status")
	HealthStatus int64 = 0x6b62686c74687374
	// dashboards-service's sweep of temporary dashboards that have ended (internal/temporary, "kbdashex")
	DashboardsExpire int64 = 0x6b62646173686578
	// k8s-service's alert engine, the one replica that evaluates, held with services/pkg/pglock ("kbalrtng")
	AlertEngine int64 = 0x6b62616c72746e67
	// auth-service's changes that could take the last usable admin while the built-in admin is off (internal/repository,
	// "kbadmins"), taken in the change's own transaction
	AuthAdminWays int64 = 0x6b6261646d696e73
)

// releaseWait bounds the unlock and the close of the lock's connection at the end of a turn, which have a context of
// their own: the turn's has ended when SIGTERM stopped it.
const releaseWait = 5 * time.Second

// PG takes Key with pg_try_advisory_lock on a connection of its own, made with the pool's settings (the session limits
// among them) for the turn and closed when it ends, outside the pool. The job's statements go through the pool, so a
// pool of one connection still has it while the lock is held. The lock ends with its connection's session: a replica
// stopped mid-turn (SIGTERM, a crash) gives it back as the turn ends or its connection closes; one whose node is gone
// holds it until PostgreSQL drops that connection. Job names the job in its log line.
type PG struct {
	Pool *pgxpool.Pool
	Key  int64
	Job  string
}

// TryLock takes the lock on a new connection without waiting: ok is false while another session holds it, and that
// connection is closed then; release unlocks and closes it.
func (l PG) TryLock(ctx context.Context) (release func(), ok bool, err error) {
	conn, err := pgx.ConnectConfig(ctx, l.Pool.Config().ConnConfig)
	if err != nil {
		return nil, false, err
	}
	if err := conn.QueryRow(ctx, `SELECT pg_try_advisory_lock($1)`, l.Key).Scan(&ok); err != nil || !ok {
		cctx, cancel := context.WithTimeout(context.Background(), releaseWait)
		defer cancel()
		_ = conn.Close(cctx)
		return nil, false, err
	}
	return func() {
		uctx, cancel := context.WithTimeout(context.Background(), releaseWait)
		defer cancel()
		if _, err := conn.Exec(uctx, `SELECT pg_advisory_unlock($1)`, l.Key); err != nil {
			slog.Warn(l.Job+": unlock failed; the lock goes with its connection's session", "error", err)
		}
		_ = conn.Close(uctx)
	}, true, nil
}
