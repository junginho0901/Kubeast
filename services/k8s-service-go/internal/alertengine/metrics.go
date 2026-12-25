package alertengine

import "github.com/prometheus/client_golang/prometheus"

const metricPrefix = "kubeast_alert_engine_"

type engineMetrics struct {
	leader      prometheus.Gauge
	lastEval    prometheus.Gauge
	rules       prometheus.Gauge
	instances   *prometheus.GaugeVec
	evaluations *prometheus.CounterVec
	missed      *prometheus.CounterVec
	query       prometheus.Histogram
	breakerOpen *prometheus.GaugeVec

	notifications       *prometheus.CounterVec
	notificationsFailed *prometheus.CounterVec

	condition    *prometheus.GaugeVec
	watchdogSent prometheus.Gauge
}

func newEngineMetrics() *engineMetrics {
	gauge := func(name, help string) prometheus.Gauge {
		return prometheus.NewGauge(prometheus.GaugeOpts{Name: metricPrefix + name, Help: help})
	}
	return &engineMetrics{
		leader:   gauge("leader", "1 on the replica that evaluates the alert rules."),
		lastEval: gauge("last_eval_timestamp_seconds", "When the evaluating replica last saw all four conditions of the Watchdog hold; 0 elsewhere."),
		rules:    gauge("rules", "Metric alert rules the evaluating replica schedules."),
		instances: prometheus.NewGaugeVec(prometheus.GaugeOpts{Name: metricPrefix + "instances",
			Help: "Alert instances by state."}, []string{"state"}),
		evaluations: prometheus.NewCounterVec(prometheus.CounterOpts{Name: metricPrefix + "evaluations_total",
			Help: "Rule evaluations by what they gave: ok, nodata, error."}, []string{"result"}),
		missed: prometheus.NewCounterVec(prometheus.CounterOpts{Name: metricPrefix + "evaluations_missed_total",
			Help: "Turns of a rule that passed while its evaluation before had not ended, or whose result could not be written."}, []string{"store"}),
		query: prometheus.NewHistogram(prometheus.HistogramOpts{Name: metricPrefix + "query_duration_seconds",
			Help: "Time of one rule's query of its metrics store.", Buckets: []float64{0.05, 0.25, 1, 2.5, 5, 10, 15}}),
		breakerOpen: prometheus.NewGaugeVec(prometheus.GaugeOpts{Name: metricPrefix + "store_breaker_open",
			Help: "1 while the rules' queries of a metrics store are held back."}, []string{"store"}),
		notifications: prometheus.NewCounterVec(prometheus.CounterOpts{Name: metricPrefix + "notifications_total",
			Help: "Notifications sent, by the contact point's kind; inbox is the alert inbox."}, []string{"kind"}),
		notificationsFailed: prometheus.NewCounterVec(prometheus.CounterOpts{Name: metricPrefix + "notifications_failed_total",
			Help: "Sends that failed, by the contact point's kind; each is tried again."}, []string{"kind"}),
		condition: prometheus.NewGaugeVec(prometheus.GaugeOpts{Name: metricPrefix + "condition",
			Help: "1 while a condition of the Watchdog holds on the evaluating replica."}, []string{"name"}),
		watchdogSent: gauge("watchdog_last_sent_timestamp_seconds", "When the Watchdog was last sent; 0 before."),
	}
}

func (m *engineMetrics) collectors() []prometheus.Collector {
	return []prometheus.Collector{m.leader, m.lastEval, m.rules, m.instances, m.evaluations, m.missed, m.query, m.breakerOpen, m.notifications, m.notificationsFailed, m.condition, m.watchdogSent}
}
