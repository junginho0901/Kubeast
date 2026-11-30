package ws

import (
	"slices"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
)

// gatherOpenings reads m's opening gauges as a scrape would, by name, failing on any label but service="k8s".
func gatherOpenings(t *testing.T, m *Multiplexer) map[string]float64 {
	t.Helper()
	reg := prometheus.NewPedanticRegistry()
	reg.MustRegister(OpeningCollectors(m)...)
	families, err := reg.Gather()
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]float64{}
	for _, f := range families {
		for _, s := range f.GetMetric() {
			var names []string
			for _, l := range s.GetLabel() {
				names = append(names, l.GetName())
				if l.GetName() == "service" && l.GetValue() != "k8s" {
					t.Errorf("%s service=%q, want k8s", f.GetName(), l.GetValue())
				}
			}
			if !slices.Equal(names, []string{"service"}) {
				t.Errorf("%s labelled %v, want service only", f.GetName(), names)
			}
			got[f.GetName()] = s.GetGauge().GetValue()
		}
	}
	return got
}

// wantGauge fails unless a scrape of m reads want in the gauge name.
func wantGauge(t *testing.T, m *Multiplexer, name string, want float64, when string) {
	t.Helper()
	if got, ok := gatherOpenings(t, m)[name]; !ok || got != want {
		t.Errorf("%s: %s scraped %v (there: %t), want %v", when, name, got, ok, want)
	}
}

// grantedGive is the give of a wait waitFor started, once it has its place, or fails the test after two seconds.
func grantedGive(t *testing.T, got <-chan func(), what string) func() {
	t.Helper()
	select {
	case give := <-got:
		return give
	case <-time.After(2 * time.Second):
		t.Fatalf("%s got no place", what)
		return nil
	}
}

// The gauge reads the places of the queue the watches take (openingPlaces) at each scrape: none before a watch asked,
// which the scrape does not make, one for each place taken, the same while another cluster waits and when a place
// goes from one cluster to the other, and none once every place is back.
func TestTheOpeningsInUseGaugeReadsThePlacesTakenNow(t *testing.T) {
	const inUse = "kubeast_ws_watch_openings_in_use"
	m := NewMultiplexer(fakeClients{})
	m.MaxWatchOpenings = 2
	wantGauge(t, m, inUse, 0, "before a watch asked")
	m.mu.Lock()
	made := m.openings != nil
	m.mu.Unlock()
	if made {
		t.Fatal("a scrape made the opening queue")
	}
	q := m.openingPlaces()
	answerAll(q, "a")
	first := takeNow(t, q, "a")
	wantGauge(t, m, inUse, 1, "one place taken")
	second := takeNow(t, q, "a")
	wantGauge(t, m, inUse, 2, "every place taken")
	bWaits := waitFor(testCtx(t), q, "b")
	wantGauge(t, m, inUse, 2, "every place taken, b waiting")
	first()
	bGive := grantedGive(t, bWaits, "b once a gave a place back")
	wantGauge(t, m, inUse, 2, "a's place gone to b")
	second()
	wantGauge(t, m, inUse, 1, "a's second place back")
	bGive()
	wantGauge(t, m, inUse, 0, "every place back")
}
