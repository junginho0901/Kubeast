package main

import (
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
// session limits and dbsession.ConnectTimeout.
func newPoolConfig(dbURL string, sessionLimits dbsession.Limits) (*pgxpool.Config, error) {
	cfg, err := pgxpool.ParseConfig(dbURL)
	if err != nil {
		return nil, err
	}
	cfg.MaxConns = dbsession.PoolMaxConns(envPoolMaxConns, defaultPoolMaxConns)
	cfg.MinConns = min(1, cfg.MaxConns)
	sessionLimits.Apply(&cfg.ConnConfig.Config)
	dbsession.ApplyConnectTimeout(&cfg.ConnConfig.Config)
	return cfg, nil
}
