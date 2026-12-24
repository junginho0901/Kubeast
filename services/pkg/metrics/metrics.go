// Package metrics gives each service a Prometheus registry served at /metrics:
// the Go runtime and process collectors, HTTP request count / duration /
// in-flight by route pattern, and hooks for the audit store and other gauges.
//
// The route label is the router's pattern (chi: "/api/v1/pods/{name}"), read
// after the handler ran, never the raw path — so cardinality stays bounded
// (Prometheus instrumentation guidance: keep label sets small, no ids in
// labels). /metrics and the probe paths (/health, /, /livez, /readyz) are not
// counted.
//
// The endpoint is meant for an in-cluster scraper on the service port; the
// gateway does not proxy it. METRICS_ENABLED=false turns it into a 404.
package metrics

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"

	"github.com/junginho0901/kubeast/services/pkg/audit"
)

// Enabled reads METRICS_ENABLED (default true).
func Enabled() bool {
	v := strings.ToLower(strings.TrimSpace(os.Getenv("METRICS_ENABLED")))
	return v != "false" && v != "0" && v != "off"
}

// Metrics is one service's registry and HTTP instruments.
type Metrics struct {
	Service  string
	Registry *prometheus.Registry
	// Route names the handled route for the HTTP metrics. It runs after the
	// handler so routers that resolve patterns while routing (chi) report the
	// pattern. nil = the request path, for servers with a few fixed paths.
	Route func(ctx context.Context) string

	requests   *prometheus.CounterVec
	duration   *prometheus.HistogramVec
	inFlight   prometheus.Gauge
	leftWithin time.Duration
}

type pathKey struct{}

// New builds a registry with the Go/process collectors and the HTTP instruments.
func New(service string) *Metrics {
	reg := prometheus.NewRegistry()
	reg.MustRegister(collectors.NewGoCollector(), collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}))
	svc := prometheus.Labels{"service": service}
	m := &Metrics{
		Service:    service,
		Registry:   reg,
		leftWithin: leftWithin,
		requests: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "kubeast_http_requests_total", Help: "HTTP requests handled, by route pattern and status code.", ConstLabels: svc,
		}, []string{"code", "method", "route"}),
		duration: prometheus.NewHistogramVec(prometheus.HistogramOpts{
			Name: "kubeast_http_request_duration_seconds", Help: "HTTP request duration in seconds, by route pattern and status code.",
			ConstLabels: svc, Buckets: prometheus.DefBuckets,
		}, []string{"code", "method", "route"}),
		inFlight: prometheus.NewGauge(prometheus.GaugeOpts{
			Name: "kubeast_http_requests_in_flight", Help: "HTTP requests currently being handled.", ConstLabels: svc,
		}),
	}
	reg.MustRegister(m.requests, m.duration, m.inFlight)
	return m
}

// ChiRoute is the Route function for chi routers: the matched pattern, or
// "unmatched" for a 404.
func ChiRoute(ctx context.Context) string {
	if rc := chi.RouteContext(ctx); rc != nil {
		if p := rc.RoutePattern(); p != "" {
			return p
		}
	}
	return "unmatched"
}

func (m *Metrics) route(ctx context.Context) string {
	if m.Route != nil {
		return m.Route(ctx)
	}
	if p, ok := ctx.Value(pathKey{}).(string); ok && p != "" {
		return p
	}
	return "unmatched"
}

func skip(path string) bool {
	return path == "/metrics" || path == "/health" || path == "/" || path == "/livez" || path == "/readyz"
}

// Middleware counts and times every request except the probes. The handler
// writes to an answer (answer.go), which names the code label and keeps
// streaming (Flusher) and WebSocket upgrades (Hijacker) working.
func (m *Metrics) Middleware(next http.Handler) http.Handler {
	route, code := promhttp.WithLabelFromCtx("route", m.route), promhttp.WithLabelFromCtx("code", countedCode)
	instrumented := promhttp.InstrumentHandlerInFlight(m.inFlight,
		promhttp.InstrumentHandlerDuration(m.duration,
			promhttp.InstrumentHandlerCounter(m.requests, next, route, code), route, code))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if skip(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}
		a := &answer{ResponseWriter: w, request: r.Context(), start: time.Now(), leftWithin: m.leftWithin}
		ctx := context.WithValue(r.Context(), answerKey{}, a)
		if m.Route == nil {
			ctx = context.WithValue(ctx, pathKey{}, r.URL.Path)
		}
		instrumented.ServeHTTP(a, r.WithContext(ctx))
	})
}

// Handler serves the registry in the Prometheus text format, or 404 when
// metrics are disabled.
func (m *Metrics) Handler() http.Handler {
	if !Enabled() {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.NotFound(w, r) })
	}
	// One failing collector must not turn the whole scrape into a 500: serve
	// what was gathered and count each error in promhttp_metric_handler_errors_total
	// (cause gathering: a collector failed; cause encoding: the answer could
	// not be written, once for each metric family left, client_golang
	// ContinueOnError). The log has one line for the scrape: how many errors and the first.
	// Each scrape collects its own errors: scrapes run at once, and a collector shared by them would count one scrape's
	// errors into another's line and let the first to end log and clear the others'.
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		errs := &scrapeErrors{}
		promhttp.HandlerFor(m.Registry, promhttp.HandlerOpts{
			ErrorHandling: promhttp.ContinueOnError,
			ErrorLog:      errs,
			Registry:      m.Registry,
		}).ServeHTTP(w, r)
		errs.flush()
	})
}

// scrapeErrors collects what the handler reports while it serves, for one log line after it.
type scrapeErrors struct {
	mu    sync.Mutex
	count int
	first string
}

func (e *scrapeErrors) Println(v ...interface{}) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.count == 0 {
		e.first = strings.TrimSpace(fmt.Sprintln(v...))
	}
	e.count++
}

func (e *scrapeErrors) flush() {
	e.mu.Lock()
	count, first := e.count, e.first
	e.count, e.first = 0, ""
	e.mu.Unlock()
	if count > 0 {
		slog.Warn("metrics: scrape error", "errors", count, "first", first)
	}
}

// Gauge registers a gauge whose value is read at scrape time.
func (m *Metrics) Gauge(name, help string, fn func() float64) {
	m.Registry.MustRegister(prometheus.NewGaugeFunc(prometheus.GaugeOpts{
		Name: name, Help: help, ConstLabels: prometheus.Labels{"service": m.Service},
	}, fn))
}

// AuditStore exposes the audit store: kubeast_audit_store_up (Status's own
// ping at each scrape, 500 ms at most with Guarded, not Ready's answer) and
// kubeast_audit_write_failures_total.
func (m *Metrics) AuditStore(s audit.Statuser) {
	svc := prometheus.Labels{"service": m.Service}
	m.Registry.MustRegister(
		prometheus.NewGaugeFunc(prometheus.GaugeOpts{
			Name: "kubeast_audit_store_up", Help: "1 when the audit store answers the ping Status makes at each scrape (not the readiness answer that refuses audited actions).", ConstLabels: svc,
		}, func() float64 {
			if s.Status(context.Background()).Ready {
				return 1
			}
			return 0
		}),
		prometheus.NewCounterFunc(prometheus.CounterOpts{
			Name: "kubeast_audit_write_failures_total", Help: "Audit rows that could not be stored since start-up.", ConstLabels: svc,
		}, func() float64 { return float64(s.Status(context.Background()).WriteFailures) }),
	)
}
