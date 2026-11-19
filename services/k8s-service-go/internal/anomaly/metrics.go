package anomaly

import "github.com/prometheus/client_golang/prometheus"

// checkMetrics count the checks the rankings ran, by check and outcome (anomalous, normal, not_run); summed over
// clusters, never by cluster, namespace, user or route. A ranking answered from the cache ran nothing and counts nothing.
type checkMetrics struct {
	runs *prometheus.CounterVec
}

func newCheckMetrics() *checkMetrics {
	return &checkMetrics{runs: prometheus.NewCounterVec(prometheus.CounterOpts{
		Name:        "kubeast_anomaly_checks_total",
		Help:        "Checks the namespace rankings (features.anomalyRank) ran, by check and outcome: anomalous (a finding), normal, or not_run.",
		ConstLabels: prometheus.Labels{"service": "k8s"},
	}, []string{"check", "outcome"})}
}

var checkRuns = newCheckMetrics()

// CheckCollectors are the check counts, for the service's registry.
func CheckCollectors() []prometheus.Collector { return []prometheus.Collector{checkRuns.runs} }

// CountChecks counts one ranking's checks: each check of Checks once, by the place Assemble gives it.
func CountChecks(results []CheckResult) { checkRuns.count(results) }

func (m *checkMetrics) count(results []CheckResult) {
	byCheck := map[string]CheckResult{}
	for _, r := range results {
		byCheck[r.Check] = r
	}
	for _, check := range Checks {
		if r, ok := byCheck[check]; ok {
			m.runs.WithLabelValues(check, Outcome(r)).Inc()
		}
	}
}

// Outcome is where Assemble puts a check: not_run with a reason, anomalous with a finding, normal otherwise.
func Outcome(r CheckResult) string {
	if r.NotRun != "" {
		return VerdictNotRun
	}
	for _, f := range r.Findings {
		if f.Verdict == VerdictAnomalous {
			return VerdictAnomalous
		}
	}
	return VerdictNormal
}
