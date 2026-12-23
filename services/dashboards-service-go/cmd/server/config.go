package main

import (
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/api"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	pkgconfig "github.com/junginho0901/kubeast/services/pkg/config"
)

// config is what dashboards-service reads from its environment: the chart's kubeast-config ConfigMap and Secret, as
// session-service reads them, and DB_POOL_MAX_DASHBOARDS from its Deployment (db_pool.go).
type config struct {
	Port  int
	Debug bool

	DatabaseURL string

	AuthJWKSURL         string
	AuthTokenVersionURL string
	JWTIssuer           string
	JWTAudience         string

	// The versions a dashboard keeps (chart modules.dashboards.versions): the newest VersionsKeep, and the others
	// younger than VersionsMaxAgeDays.
	VersionsKeep       int
	VersionsMaxAgeDays int
	// TrashKeepDays is how many days a deleted dashboard stays in the trash (below 1 is the default).
	TrashKeepDays int

	// TeamSync (TEAM_SYNC_ENABLED: the chart's auth.oidc.enabled with auth.oidc.teamSync.enabled) counts the Teams made
	// from login groups in team sharing. Off reads only the Teams made by hand.
	TeamSync bool

	// GrafanaComImport is the import by a dashboard's number of grafana.com (chart modules.dashboards.grafanaCom.enabled),
	// off unless set: the service then reads nothing outside the cluster.
	GrafanaComImport bool
	// AIFeedbackKeepDays is how long a mark on a screen AI answer is kept (the chart's modules.dashboards.aiFeedback.keepDays).
	AIFeedbackKeepDays int

	// Temporary dashboards (chart modules.dashboards.temporary): off unless TemporaryEnabled; a dashboard lasts at most
	// TemporaryMaxHours, and the sweep that ends them takes a turn every TemporarySweepSeconds.
	TemporaryEnabled      bool
	TemporaryMaxHours     int
	TemporarySweepSeconds int
}

// The defaults of the versions a dashboard keeps, the chart's too.
const (
	defaultVersionsKeep       = 50
	defaultVersionsMaxAgeDays = 30
	// defaultAIFeedbackKeepDays is api.DefaultAIFeedbackKeepDays, the chart's modules.dashboards.aiFeedback.keepDays.
	defaultAIFeedbackKeepDays = 90
)

// The defaults of the temporary dashboards, the chart's too (the sweep's turn is the service's own).
const (
	defaultTemporaryMaxHours     = 168
	defaultTemporarySweepSeconds = 300
)

// temporary is the temporary dashboards' limits for the API, nil while they are off; a maximum below 1 is the default.
func (c config) temporary() *api.Temporary {
	if !c.TemporaryEnabled {
		return nil
	}
	hours := c.TemporaryMaxHours
	if hours < 1 {
		hours = defaultTemporaryMaxHours
	}
	return &api.Temporary{MaxHours: hours}
}

// sweepEvery is the time between the sweep's turns: below 10 seconds is the default.
func (c config) sweepEvery() time.Duration {
	if c.TemporarySweepSeconds < 10 {
		return defaultTemporarySweepSeconds * time.Second
	}
	return time.Duration(c.TemporarySweepSeconds) * time.Second
}

// retention is the versions a dashboard keeps: a keep below 1 or an age below 0 is the default.
func (c config) retention() store.Retention {
	keep, days := c.VersionsKeep, c.VersionsMaxAgeDays
	if keep < 1 {
		keep = defaultVersionsKeep
	}
	if days < 0 {
		days = defaultVersionsMaxAgeDays
	}
	return store.Retention{Keep: keep, MaxAge: time.Duration(days) * 24 * time.Hour}
}

func loadConfig() config {
	return config{
		Port:  pkgconfig.GetEnvInt("PORT", 8010),
		Debug: pkgconfig.GetEnvBool("DEBUG", false),

		DatabaseURL: pkgconfig.GetEnv("DATABASE_URL", "postgres://kubeast:password@localhost:5432/kubeast?sslmode=disable"),

		AuthJWKSURL:         pkgconfig.GetEnv("AUTH_JWKS_URL", "http://auth-service:8004/api/v1/auth/jwks.json"),
		AuthTokenVersionURL: pkgconfig.GetEnv("AUTH_TOKEN_VERSION_URL", "http://auth-service:8004/api/v1/auth/internal/token-version"),
		JWTIssuer:           pkgconfig.GetEnv("JWT_ISSUER", "kubeast-auth"),
		JWTAudience:         pkgconfig.GetEnv("JWT_AUDIENCE", "kubeast"),

		VersionsKeep:       pkgconfig.GetEnvInt("DASHBOARD_VERSIONS_KEEP", defaultVersionsKeep),
		VersionsMaxAgeDays: pkgconfig.GetEnvInt("DASHBOARD_VERSIONS_MAX_AGE_DAYS", defaultVersionsMaxAgeDays),
		TrashKeepDays:      pkgconfig.GetEnvInt("DASHBOARD_TRASH_KEEP_DAYS", store.DefaultTrashKeepDays),

		TeamSync: pkgconfig.GetEnvBool("TEAM_SYNC_ENABLED", false),

		GrafanaComImport: pkgconfig.GetEnvBool("DASHBOARD_GRAFANA_COM_IMPORT", false),

		AIFeedbackKeepDays: pkgconfig.GetEnvInt("DASHBOARD_AI_FEEDBACK_KEEP_DAYS", defaultAIFeedbackKeepDays),

		TemporaryEnabled:      pkgconfig.GetEnvBool("DASHBOARD_TEMPORARY_ENABLED", false),
		TemporaryMaxHours:     pkgconfig.GetEnvInt("DASHBOARD_TEMPORARY_MAX_HOURS", defaultTemporaryMaxHours),
		TemporarySweepSeconds: pkgconfig.GetEnvInt("DASHBOARD_TEMPORARY_SWEEP_SECONDS", defaultTemporarySweepSeconds),
	}
}

// databaseURLForPgx turns the chart's DATABASE_URL (written for ai-service's SQLAlchemy, postgresql+asyncpg://) into
// the form pgx reads, as the other Go services do.
func (c config) databaseURLForPgx() string {
	for _, prefix := range []string{"postgresql+asyncpg://", "postgresql+psycopg2://", "postgresql://"} {
		if rest, ok := strings.CutPrefix(c.DatabaseURL, prefix); ok && rest != "" {
			return "postgres://" + rest
		}
	}
	return c.DatabaseURL
}
