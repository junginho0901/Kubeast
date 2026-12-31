package main

import (
	"context"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/pkg/dbsession"
)

// envPoolMaxConns is dashboards-service's pool size, the chart's postgresql.pool.dashboardsService.maxConns, which
// kubeast.dbConnections counts while modules.dashboards.enabled is on.
const (
	envPoolMaxConns     = "DB_POOL_MAX_DASHBOARDS"
	defaultPoolMaxConns = 5
)

// newPoolConfig is dashboards-service's pool: DB_POOL_MAX_DASHBOARDS connections (5), 1 kept open, each with the
// session limits, JIT off (jitOff) and dbsession.ConnectTimeout.
func newPoolConfig(dbURL string, sessionLimits dbsession.Limits) (*pgxpool.Config, error) {
	cfg, err := pgxpool.ParseConfig(dbURL)
	if err != nil {
		return nil, err
	}
	cfg.MaxConns = dbsession.PoolMaxConns(envPoolMaxConns, defaultPoolMaxConns)
	cfg.MinConns = min(1, cfg.MaxConns)
	sessionLimits.Apply(&cfg.ConnConfig.Config)
	jitOff(&cfg.ConnConfig.Config, sessionLimits)
	dbsession.ApplyConnectTimeout(&cfg.ConnConfig.Config)
	return cfg, nil
}

// jitOffStatement turns JIT off where the server has the setting, and does nothing on one that has none.
const jitOffStatement = "SELECT set_config('jit', 'off', false) FROM pg_settings WHERE name = 'jit'"

// jitOff makes each new connection turn JIT off: the dashboard list takes milliseconds to read, and on a large install
// PostgreSQL compiles the query (JIT) for far longer than that. It is a statement after connecting, as the session
// limits are, not a startup parameter, which PgBouncer refuses by default. Nothing is sent when the database URL sets
// jit itself (jit=... or -c jit=... in options), or when the session limits are all 0: that is the advice behind RDS
// Proxy, where setting a parameter pins the client connection. A server that refuses the statement still gives the
// connection.
func jitOff(cfg *pgconn.Config, sessionLimits dbsession.Limits) {
	if sessionLimits.Statements() == "" || setsJIT(cfg.RuntimeParams) {
		return
	}
	prev := cfg.AfterConnect
	cfg.AfterConnect = func(ctx context.Context, conn *pgconn.PgConn) error {
		if prev != nil {
			if err := prev(ctx, conn); err != nil {
				return err
			}
		}
		_, err := conn.Exec(ctx, jitOffStatement).ReadAll()
		var refused *pgconn.PgError
		if errors.As(err, &refused) {
			return nil
		}
		return err
	}
}

// setsJIT says whether the connection's own startup parameters name jit: as a parameter, or in options (which holds
// PGOPTIONS too). PostgreSQL's parameter names do not mind case.
func setsJIT(params map[string]string) bool {
	for name, value := range params {
		if strings.EqualFold(name, "jit") {
			return true
		}
		if name == "options" {
			for _, f := range strings.Fields(strings.ToLower(value)) {
				if strings.HasPrefix(strings.TrimPrefix(strings.TrimPrefix(f, "--"), "-c"), "jit=") {
					return true
				}
			}
		}
	}
	return false
}
