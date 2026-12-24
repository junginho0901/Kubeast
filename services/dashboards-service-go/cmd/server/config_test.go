package main

import (
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/dbsession"
)

func TestTheChartsDatabaseURLIsReadInPgxsForm(t *testing.T) {
	for in, want := range map[string]string{
		"postgresql+asyncpg://kubeast:pw@postgres:5432/kubeast":               "postgres://kubeast:pw@postgres:5432/kubeast",
		"postgresql+asyncpg://kubeast:pw@db:5432/kubeast?sslmode=verify-full": "postgres://kubeast:pw@db:5432/kubeast?sslmode=verify-full",
		"postgresql://kubeast:pw@postgres:5432/kubeast":                       "postgres://kubeast:pw@postgres:5432/kubeast",
		"postgres://kubeast:pw@postgres:5432/kubeast":                         "postgres://kubeast:pw@postgres:5432/kubeast",
	} {
		if got := (config{DatabaseURL: in}).databaseURLForPgx(); got != want {
			t.Fatalf("databaseURLForPgx(%q) = %q, want %q", in, got, want)
		}
	}
}

// The chart counts postgresql.pool.dashboardsService.maxConns (5) for each pod in kubeast.dbConnections and passes it
// as DB_POOL_MAX_DASHBOARDS: the pool opens no more than that.
func TestThePoolIsTheChartsValue(t *testing.T) {
	const url = "postgres://kubeast:pw@postgres:5432/kubeast"
	t.Setenv(envPoolMaxConns, "")
	cfg, err := newPoolConfig(url, dbsession.Limits{})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.MaxConns != 5 || cfg.MinConns != 1 {
		t.Fatalf("default pool = %d max %d min, want 5 and 1", cfg.MaxConns, cfg.MinConns)
	}
	t.Setenv(envPoolMaxConns, "3")
	if cfg, err = newPoolConfig(url, dbsession.Limits{}); err != nil || cfg.MaxConns != 3 {
		t.Fatalf("DB_POOL_MAX_DASHBOARDS=3 gives %d (%v), want 3", cfg.MaxConns, err)
	}
}

// The temporary dashboards are off unless the chart turns them on: no limits for the API, and main starts no sweep.
func TestTemporaryDashboardsAreOffByDefaultAndTheirLimitsAreTheCharts(t *testing.T) {
	t.Setenv("DASHBOARD_TEMPORARY_ENABLED", "")
	if got := loadConfig(); got.TemporaryEnabled || got.temporary() != nil {
		t.Fatalf("by default: enabled %v, limits %v", got.TemporaryEnabled, got.temporary())
	}
	t.Setenv("DASHBOARD_TEMPORARY_ENABLED", "true")
	t.Setenv("DASHBOARD_TEMPORARY_MAX_HOURS", "")
	if got := loadConfig().temporary(); got == nil || got.MaxHours != 168 {
		t.Fatalf("on, with the chart's default: %v", got)
	}
	t.Setenv("DASHBOARD_TEMPORARY_MAX_HOURS", "48")
	if got := loadConfig().temporary(); got == nil || got.MaxHours != 48 {
		t.Fatalf("on, 48 hours: %v", got)
	}
	if got := (config{TemporaryEnabled: true, TemporaryMaxHours: 0}).temporary(); got.MaxHours != 168 {
		t.Fatalf("a maximum below 1 is the default: %d", got.MaxHours)
	}
}

func TestTheSweepTakesATurnEveryFiveMinutesUnlessTold(t *testing.T) {
	for in, want := range map[int]time.Duration{0: 5 * time.Minute, 9: 5 * time.Minute, 10: 10 * time.Second, 60: time.Minute} {
		if got := (config{TemporarySweepSeconds: in}).sweepEvery(); got != want {
			t.Errorf("sweepEvery(%d) = %v, want %v", in, got, want)
		}
	}
}
