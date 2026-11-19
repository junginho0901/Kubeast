package ws

import "github.com/prometheus/client_golang/prometheus"

// OpeningCollectors are the gauges of m's opening places (openingQueue), read at each scrape and summed over clusters,
// never by cluster, user or route.
func OpeningCollectors(m *Multiplexer) []prometheus.Collector {
	svc := prometheus.Labels{"service": "k8s"}
	return []prometheus.Collector{
		prometheus.NewGaugeFunc(prometheus.GaugeOpts{
			Name: "kubeast_ws_watch_openings_in_use", Help: "The server's places for the objects a watch from no version opens with (multicluster.wsWatchOpeningConcurrency) taken now, summed over clusters.", ConstLabels: svc,
		}, func() float64 { return float64(m.openingsRead((*openingQueue).InUse)) }),
	}
}

// openingsRead reads the opening places with read: 0 before a watch has asked for one, since a scrape does not make the
// queue, whose size MaxWatchOpenings sets. m.mu is let go before read takes the queue's lock, so the two are never held
// together.
func (m *Multiplexer) openingsRead(read func(*openingQueue) int) int {
	m.mu.Lock()
	q := m.openings
	m.mu.Unlock()
	if q == nil {
		return 0
	}
	return read(q)
}
