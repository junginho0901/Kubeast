package ws

import (
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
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
	upstream    *prometheus.CounterVec
	misrouted   *prometheus.CounterVec
	rowsDropped prometheus.Counter
	switchReads *prometheus.CounterVec
	moves       *prometheus.CounterVec
	// firstRows and firstRowsCheck count the live lists' first rows (shared_first_rows.go).
	firstRows      *prometheus.CounterVec
	firstRowsCheck *prometheus.CounterVec
}

// sharedResources are the resources a hub may follow, the label values of the metrics by resource: the nodes and the
// kinds of groups 2 and 3 (watchKindGroups), each once.
func sharedResources() []string {
	seen := map[string]bool{"nodes": true}
	out := []string{"nodes"}
	for _, group := range []watchKindGroup{watchGroupClusterScoped, watchGroupNamespaced} {
		for _, name := range watchKindGroups[group] {
			if r := watchKinds[name].Resource; !seen[r] {
				seen[r] = true
				out = append(out, r)
			}
		}
	}
	return out
}

// countMisplaced counts an object a hub of a namespaced kind dropped as outside its namespace (misplaced).
func (m *Multiplexer) countMisplaced(resource string) {
	m.sharedMetrics().misrouted.WithLabelValues(resource).Inc()
}

// Labels of the shared lists' metrics.
const (
	checkAllowed = "allowed"
	checkRefused = "refused"
	checkFailed  = "failed"

	resyncJoin      = "join"
	resyncBehind    = "behind"
	resyncAnswerGap = "answer_gap"
	resyncExpired   = "expired"

	withheldNoAnswer  = "no_answer"
	withheldBehind    = "behind"
	withheldProtected = "protected"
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
			Name: "kubeast_ws_shared_resyncs_total", Help: "RESYNC frames a shared live list was sent, which read the list again, by reason (join, behind, answer_gap, expired: the shared watch had to open again from the cluster's version).", ConstLabels: svc,
		}, []string{"reason"}),
		withheld: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "kubeast_ws_shared_withheld_total", Help: "Shared events a live list was not sent, by reason: no_answer while its person's answer had ended, behind while its socket had no room, protected when the guarded namespaces' rule refuses its person the event's namespace.", ConstLabels: svc,
		}, []string{"reason"}),
		misrouted: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "kubeast_ws_shared_misrouted_total", Help: "Objects a shared watch of a namespaced kind dropped as of another namespace than the one it follows, or of none, by resource; the API server sends none, so any is worth a look.", ConstLabels: svc,
		}, []string{"resource"}),
		sent: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "kubeast_ws_shared_sent_total", Help: "Shared events put into a live list's socket queue, by resource.", ConstLabels: svc,
		}, []string{"resource"}),
		upstream: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "kubeast_ws_shared_upstream_events_total", Help: "Events the shared watches received from the cluster or the overview informers, once each however many lists read them, by resource.", ConstLabels: svc,
		}, []string{"resource"}),
		rowsDropped: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "kubeast_ws_shared_rows_dropped_total", Help: "Audit rows of shared live lists leaving their hub that the replica's queue had no room for (logged).", ConstLabels: svc,
		}),
		switchReads: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "kubeast_ws_shared_switch_reads_total", Help: "Readings of the shared live lists' off list, by result: ok, failed (the last reading stands), bad_doc (an off list naming what no shared list has; the last reading stands).", ConstLabels: svc,
		}, []string{"result"}),
		moves: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "kubeast_ws_shared_moves_total", Help: "Live lists that opened while their shared watch had nothing to follow yet and later moved onto it, by result: joined, or kept when the hub did not take them and their own watch went on.", ConstLabels: svc,
		}, []string{"result"}),
	}
	for _, r := range []string{checkAllowed, checkRefused, checkFailed} {
		m.checks.WithLabelValues(r)
	}
	for _, r := range []string{handoverRefused, handoverCheckFailed, handoverBehind, handoverSwitchOff, handoverUpstream, handoverPanic} {
		m.handovers.WithLabelValues(r, "version")
		m.handovers.WithLabelValues(r, "no_version")
	}
	for _, r := range []string{resyncJoin, resyncBehind, resyncAnswerGap, resyncExpired} {
		m.resyncs.WithLabelValues(r)
	}
	for _, r := range []string{withheldNoAnswer, withheldBehind, withheldProtected} {
		m.withheld.WithLabelValues(r)
	}
	for _, r := range sharedResources() {
		m.sent.WithLabelValues(r)
		m.upstream.WithLabelValues(r)
		if sharedwatch.Kinds[r] == sharedwatch.GroupNamespaced {
			m.misrouted.WithLabelValues(r)
		}
	}
	for _, r := range []string{moveJoined, moveKept} {
		m.moves.WithLabelValues(r)
	}
	for _, r := range []string{"ok", "failed", "bad_doc"} {
		m.switchReads.WithLabelValues(r)
	}
	m.firstRows = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "kubeast_shared_first_rows_total", Help: "First rows of live lists that asked for them (features.sharedWatch.firstRows), by result: sent (ROWS and ROWS_END), none (ROWS_NONE, by its reason; the screen reads the list itself) or dropped (nothing went: gone, stale, held, until, behind).", ConstLabels: svc,
	}, []string{"result", "reason"})
	m.firstRowsCheck = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "kubeast_shared_first_rows_check_total", Help: "First rows compared with the person's own read before they went (compare mode), by result: same (sent), differ (not sent, one log line) or skipped (the list changed between the reads; not sent).", ConstLabels: svc,
	}, []string{"result"})
	m.firstRows.WithLabelValues(rowsSent, "")
	for _, r := range FirstRowsNoneReasons {
		m.firstRows.WithLabelValues(rowsNone, r)
	}
	for _, r := range []string{droppedGone, droppedStale, droppedHeld, droppedUntil, droppedBehind} {
		m.firstRows.WithLabelValues(rowsDropped, r)
	}
	for _, r := range []string{checkSame, checkDiffer, checkSkipped} {
		m.firstRowsCheck.WithLabelValues(r)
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

// sharedHubCounts reads, at each scrape, the hubs and the lists on them by resource and scope, every resource a hub may
// follow in every scope it may have (0 for one with none): cluster for each, namespace for the namespaced kinds too.
type sharedHubCounts struct {
	m          *Multiplexer
	hubs, subs *prometheus.Desc
}

// The scopes of a hub's watch: across the cluster, or in one namespace.
const (
	scopeCluster   = "cluster"
	scopeNamespace = "namespace"
)

func (k hubKey) scope() string {
	if k.namespace != "" {
		return scopeNamespace
	}
	return scopeCluster
}

func (c sharedHubCounts) Describe(ch chan<- *prometheus.Desc) {
	ch <- c.hubs
	ch <- c.subs
}

func (c sharedHubCounts) Collect(ch chan<- prometheus.Metric) {
	counts := c.m.sharedCountsByScope()
	for _, r := range sharedResources() {
		scopes := []string{scopeCluster}
		if sharedwatch.Kinds[r] == sharedwatch.GroupNamespaced {
			scopes = append(scopes, scopeNamespace)
		}
		for _, scope := range scopes {
			n := counts[[2]string{r, scope}]
			ch <- prometheus.MustNewConstMetric(c.hubs, prometheus.GaugeValue, float64(n[0]), r, scope)
			ch <- prometheus.MustNewConstMetric(c.subs, prometheus.GaugeValue, float64(n[1]), r, scope)
		}
	}
}

// SharedCollectors are the shared live lists' metrics, for the service's registry: the counters above and gauges read
// at each scrape — the hubs and the lists on them by resource, and the version of the off list this replica uses (-1
// before its first reading or with the sharing off).
func SharedCollectors(m *Multiplexer) []prometheus.Collector {
	svc := prometheus.Labels{"service": "k8s"}
	c := sharedCounted
	return []prometheus.Collector{
		c.checks, c.handovers, c.resyncs, c.withheld, c.sent, c.upstream, c.misrouted, c.rowsDropped, c.switchReads, c.moves,
		c.firstRows, c.firstRowsCheck,
		sharedHubCounts{
			m: m,
			hubs: prometheus.NewDesc("kubeast_ws_shared_hubs",
				"Shared watches (hubs) this replica keeps, one per cluster (and namespace) whose live lists of the resource share one, by resource and scope: cluster for a watch across the cluster, namespace for a watch in one namespace (no namespace is named).", []string{"resource", "scope"}, svc),
			subs: prometheus.NewDesc("kubeast_ws_shared_subscribers",
				"Live lists reading a shared watch now, by resource and the scope of that watch, part of kubeast_ws_subscriptions.", []string{"resource", "scope"}, svc),
		},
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
