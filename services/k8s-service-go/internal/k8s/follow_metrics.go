package k8s

import "github.com/prometheus/client_golang/prometheus"

// followEnds counts the followed reads that ended, by why: idle, small, too_large, expired, refused, failed, closed.
var followEnds = prometheus.NewCounterVec(prometheus.CounterOpts{
	Name:        "kubeast_k8s_timeline_follow_ends_total",
	Help:        "Followed Timeline reads that ended, by why.",
	ConstLabels: prometheus.Labels{"service": "k8s"},
}, []string{"cluster", "kind", "why"})

// What is followed now, by cluster and kind; summed where a cluster has two bundles for a moment.
var (
	followStateDesc = prometheus.NewDesc("kubeast_k8s_timeline_follow_state",
		"A followed Timeline read: 1 while first read, 2 while followed, 3 while its watch is off.", []string{"cluster", "kind"}, prometheus.Labels{"service": "k8s"})
	followRowsDesc = prometheus.NewDesc("kubeast_k8s_timeline_follow_rows",
		"Rows a followed Timeline read holds.", []string{"cluster", "kind"}, prometheus.Labels{"service": "k8s"})
	followBytesDesc = prometheus.NewDesc("kubeast_k8s_timeline_follow_bytes",
		"About the bytes a followed Timeline read holds.", []string{"cluster", "kind"}, prometheus.Labels{"service": "k8s"})
)

type followGauges struct{}

func (followGauges) Describe(ch chan<- *prometheus.Desc) {
	ch <- followStateDesc
	ch <- followRowsDesc
	ch <- followBytesDesc
}

func (followGauges) Collect(ch chan<- prometheus.Metric) {
	type key struct{ cluster, kind string }
	type value struct {
		state, rows int
		bytes       int64
	}
	all := map[key]value{}
	seen := map[*followers]bool{}
	followLive.Range(func(_, v any) bool {
		f := v.(*followers)
		if seen[f] {
			return true
		}
		seen[f] = true
		f.mu.Lock()
		defer f.mu.Unlock()
		for kind, w := range f.kinds {
			k := key{string(f.cluster), kind}
			sum := all[k]
			state := 1
			if w.table != nil {
				state = 2
				if !w.broken.IsZero() && (w.healed.IsZero() || keptNow().Sub(w.healed) < followSettle) {
					state = 3
				}
				rows, _ := w.table.size()
				sum.rows += rows
			}
			sum.state = max(sum.state, state)
			sum.bytes += w.held
			all[k] = sum
		}
		return true
	})
	for k, v := range all {
		ch <- prometheus.MustNewConstMetric(followStateDesc, prometheus.GaugeValue, float64(v.state), k.cluster, k.kind)
		ch <- prometheus.MustNewConstMetric(followRowsDesc, prometheus.GaugeValue, float64(v.rows), k.cluster, k.kind)
		ch <- prometheus.MustNewConstMetric(followBytesDesc, prometheus.GaugeValue, float64(v.bytes), k.cluster, k.kind)
	}
}
