package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	chimiddleware "github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertengine"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	pkgconfig "github.com/junginho0901/kubeast/services/pkg/config"
	"github.com/junginho0901/kubeast/services/pkg/metrics"
	"github.com/junginho0901/kubeast/services/pkg/pglock"
	"github.com/junginho0901/kubeast/services/pkg/probe"
	"github.com/junginho0901/kubeast/services/pkg/response"
	"github.com/junginho0901/kubeast/services/pkg/turnlock"
)

// engineStartRefusal is why SERVER_ROLE=alert-engine may not start, "" when it may.
func engineStartRefusal(cfg config.Config) string {
	switch {
	case cfg.AlertingMode != "c":
		return "SERVER_ROLE alert-engine needs ALERTING_MODE c"
	case !cfg.ImpersonationEnabled:
		return "SERVER_ROLE alert-engine needs auth.impersonation.enabled: without it a read would go out as the service account"
	}
	return ""
}

// alertContactSecrets is the names of the Secrets the chart mounts for contact points; the API checks a name against it.
func alertContactSecrets() []string { return commaList(os.Getenv("ALERT_ENGINE_CONTACT_SECRETS")) }

func commaList(v string) []string {
	var out []string
	for _, s := range strings.Split(v, ",") {
		if s = strings.TrimSpace(s); s != "" {
			out = append(out, s)
		}
	}
	return out
}

// engineConfig is the engine's settings from the environment; 0 or nothing takes the engine's default.
func engineConfig(token string) (alertengine.Config, error) {
	number := func(name string) (int, error) {
		v := strings.TrimSpace(os.Getenv(name))
		if v == "" {
			return 0, nil
		}
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			return 0, fmt.Errorf("%s must be a whole number of 0 or more", name)
		}
		return n, nil
	}
	host, _ := os.Hostname()
	c := alertengine.Config{Holder: host, InternalToken: token,
		AuthURL: alertAuthURL()}
	var err error
	var qps int
	if qps, err = number("ALERT_ENGINE_MAX_QUERIES_PER_SECOND"); err != nil {
		return c, err
	}
	c.QueriesPerSecond = float64(qps)
	if c.MaxPerStore, err = number("ALERT_ENGINE_MAX_QUERIES_PER_STORE"); err != nil {
		return c, err
	}
	if c.MaxInstances, err = number("ALERT_ENGINE_MAX_ACTIVE_INSTANCES"); err != nil {
		return c, err
	}
	days, err := number("RETENTION_ALERT_HISTORY_DAYS")
	if err != nil {
		return c, err
	}
	c.HistoryKeep = time.Duration(days) * 24 * time.Hour
	if os.Getenv("ALERT_ENGINE_EVAL_DELAY_SEC") != "" {
		sec, err := number("ALERT_ENGINE_EVAL_DELAY_SEC")
		if err != nil {
			return c, err
		}
		delay := time.Duration(sec) * time.Second
		c.EvalDelay = &delay
	}
	c.ContactDir = pkgconfig.GetEnv("ALERT_ENGINE_CONTACT_DIR", "/etc/kubeast/alert-contacts")
	// set by the chart while alerts are investigated (features.alertInvestigation)
	c.InboxURL = strings.TrimSpace(os.Getenv("ALERT_ENGINE_INBOX_URL"))
	c.ContactSecrets = alertContactSecrets()
	c.ContactAllowedHosts = commaList(strings.ToLower(os.Getenv("ALERT_ENGINE_CONTACT_ALLOWED_HOSTS")))
	if raw := strings.TrimSpace(os.Getenv("ALERT_ENGINE_CONTACT_BASE_URLS")); raw != "" {
		if err := json.Unmarshal([]byte(raw), &c.ContactBaseURLs); err != nil {
			return c, fmt.Errorf("ALERT_ENGINE_CONTACT_BASE_URLS must be a JSON object of Secret names to URLs")
		}
	}
	return c, nil
}

func alertAuthURL() string {
	return strings.TrimRight(pkgconfig.GetEnv("AUTH_SERVICE_URL", "http://auth-service:8004"), "/")
}

// alertOwnerLocks is how the rule list learns which owners are locked out.
func alertOwnerLocks(token string) *alertengine.OwnerLocks {
	return alertengine.NewOwnerLocks(alertAuthURL(), token)
}

// engineRouter is all the engine's process serves: its probes and its metrics.
func engineRouter(ready *probe.Probe, m *metrics.Metrics) http.Handler {
	r := chi.NewRouter()
	r.Use(chimiddleware.Recoverer)
	ok := func(w http.ResponseWriter, _ *http.Request) {
		response.JSON(w, http.StatusOK, map[string]string{"status": "ok"})
	}
	r.Get("/health", ok)
	r.Get("/livez", ready.Live)
	r.Get("/readyz", ready.Ready)
	r.Get("/metrics", m.Handler().ServeHTTP)
	return r
}

// runAlertEngine is main for SERVER_ROLE=alert-engine: no API, no streams, no informers, the evaluation alone.
func runAlertEngine(cfg config.Config, svc *k8s.Service, registry alertengine.Clusters, pool *pgxpool.Pool, store audit.Writer) {
	ec, err := engineConfig(cfg.InternalAPIToken)
	if err != nil {
		slog.Error("invalid alert engine configuration", "error", err)
		os.Exit(1)
	}
	engine := alertengine.New(ec, pool, svc, registry, store, pglock.New(pool, turnlock.AlertEngine))

	ready := probe.New()
	m := metrics.New("k8s")
	if s, ok := any(store).(audit.Statuser); ok {
		m.AuditStore(s)
	}
	m.DBPool(func() metrics.PoolStat { return pool.Stat() })
	m.Registry.MustRegister(engine.Collectors()...)
	m.Registry.MustRegister(k8s.ClientWaitCollectors()...)

	srv := newHTTPServer(fmt.Sprintf(":%d", cfg.Port), engineRouter(ready, m))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			slog.Error("server error", "err", err)
			os.Exit(1)
		}
	}()
	slog.Info("alert engine started", "addr", srv.Addr)

	engine.Run(ctx)

	ready.Leave()
	shut, cancel := context.WithTimeout(context.Background(), serverShutdownWait)
	defer cancel()
	_ = srv.Shutdown(shut)
	slog.Info("alert engine stopped")
}
