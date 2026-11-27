package ws

import (
	"github.com/prometheus/client_golang/prometheus"
)

// sharedMetrics count the shared live lists (shared_nodes.go), summed over clusters and sockets, never by cluster, user,
// namespace or route. They read 0 while the sharing is off.
type sharedMetrics struct {
	checks      *prometheus.CounterVec
	handovers   *prometheus.CounterVec
	resyncs     *prometheus.CounterVec
	withheld    *prometheus.CounterVec
	sent        *prometheus.CounterVec
	rowsDropped prometheus.Counter
	switchReads *prometheus.CounterVec
}

// Labels of the shared lists' metrics.
const (
	checkAllowed = "allowed"
	checkRefused = "refused"
	checkFailed  = "failed"

	resyncJoin      = "join"
	resyncBehind    = "behind"
	resyncAnswerGap = "answer_gap"

	withheldNoAnswer = "no_answer"
	withheldBehind   = "behind"
)

func newSharedMetrics() *sharedMetrics {
	svc := prometheus.Labels{"service": "k8s"}
	m := &sharedMetrics{
		checks: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "kubeast_ws_shared_checks_total", Help: "Answers to whether a person may list and watch what a shared live list shows, asked as that person when the list joins and again before the answer ends, by result (allowed, refused, failed).", ConstLabels: svc,
		}, []string{"result"}),
		handovers: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "kubeast_ws_shared_handovers_total", Help: "Shared live lists sent back to a watch as their person, by reason and by from: version when that watch went on from the last event the list had, no_version when it opened from no version.", ConstLabels: svc,
		}, []string{"reason", "from"}),
		resyncs: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "kubeast_ws_shared_resyncs_total", Help: "RESYNC frames a shared live list was sent, which read the list again, by reason (join, behind, answer_gap).", ConstLabels: svc,
		}, []string{"reason"}),
		withheld: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "kubeast_ws_shared_withheld_total", Help: "Shared events a live list was not sent, by reason: no_answer while its person's answer had ended, behind while its socket had no room.", ConstLabels: svc,
		}, []string{"reason"}),
		sent: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "kubeast_ws_shared_sent_total", Help: "Shared events put into a live list's socket queue, by resource.", ConstLabels: svc,
		}, []string{"resource"}),
		rowsDropped: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "kubeast_ws_shared_rows_dropped_total", Help: "Audit rows of shared live lists leaving their hub that the replica's queue had no room for (logged).", ConstLabels: svc,
		}),
		switchReads: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "kubeast_ws_shared_switch_reads_total", Help: "Readings of the shared live lists' off list, by result: ok, failed (the last reading stands), bad_doc (an off list naming what no shared list has; the last reading stands).", ConstLabels: svc,
		}, []string{"result"}),
	}
	for _, r := range []string{checkAllowed, checkRefused, checkFailed} {
		m.checks.WithLabelValues(r)
	}
	for _, r := range []string{handoverRefused, handoverCheckFailed, handoverBehind, handoverSwitchOff, handoverUpstream, handoverPanic} {
		m.handovers.WithLabelValues(r, "version")
		m.handovers.WithLabelValues(r, "no_version")
	}
	for _, r := range []string{resyncJoin, resyncBehind, resyncAnswerGap} {
		m.resyncs.WithLabelValues(r)
	}
	for _, r := range []string{withheldNoAnswer, withheldBehind} {
		m.withheld.WithLabelValues(r)
	}
	m.sent.WithLabelValues("nodes")
	for _, r := range []string{"ok", "failed", "bad_doc"} {
		m.switchReads.WithLabelValues(r)
	}
	return m
}

// sharedCounted is what the multiplexers count the shared lists into.
var sharedCounted = newSharedMetrics()

func (m *Multiplexer) sharedMetrics() *sharedMetrics {
	if m.sharedCount != nil {
		return m.sharedCount
	}
	return sharedCounted
}

// CountSwitchRead counts one reading of the off list by its result (sharedwatch.Sync.CountReads).
func CountSwitchRead(result string) { sharedCounted.switchReads.WithLabelValues(result).Inc() }

// SharedCollectors are the shared live lists' metrics, for the service's registry: the counters above and three gauges
// read at each scrape — the hubs and the lists on them, and the version of the off list this replica uses (-1 before
// its first reading or with the sharing off).
func SharedCollectors(m *Multiplexer) []prometheus.Collector {
	nodes := prometheus.Labels{"service": "k8s", "resource": "nodes"}
	c := sharedCounted
	return []prometheus.Collector{
		c.checks, c.handovers, c.resyncs, c.withheld, c.sent, c.rowsDropped, c.switchReads,
		prometheus.NewGaugeFunc(prometheus.GaugeOpts{
			Name: "kubeast_ws_shared_hubs", Help: "Shared watches (hubs) this replica keeps, one per cluster whose live lists of the resource share one.", ConstLabels: nodes,
		}, func() float64 { hubs, _ := m.sharedCounts(); return float64(hubs) }),
		prometheus.NewGaugeFunc(prometheus.GaugeOpts{
			Name: "kubeast_ws_shared_subscribers", Help: "Live lists reading a shared watch now, part of kubeast_ws_subscriptions.", ConstLabels: nodes,
		}, func() float64 { _, lists := m.sharedCounts(); return float64(lists) }),
		prometheus.NewGaugeFunc(prometheus.GaugeOpts{
			Name: "kubeast_ws_shared_switch_version", Help: "Version of the shared live lists' off list this replica uses: -1 before its first reading or with the sharing off, 0 when none was written.", ConstLabels: prometheus.Labels{"service": "k8s"},
		}, func() float64 {
			if m.Shared == nil || m.Shared.Switch == nil {
				return -1
			}
			return float64(m.Shared.Switch.Now().Version)
		}),
	}
}
