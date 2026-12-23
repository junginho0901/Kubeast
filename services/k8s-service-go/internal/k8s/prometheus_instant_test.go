package k8s

import "testing"

// An instant query's time goes to Prometheus as Unix seconds, the milliseconds after the point only when there are
// any: a whole second is the text PrometheusQueryAt writes.
func TestMilliSecondsText(t *testing.T) {
	for ms, want := range map[int64]string{
		1796256000000:  "1796256000",
		1796256000500:  "1796256000.5",
		1796256000120:  "1796256000.12",
		1796256000007:  "1796256000.007",
		0:              "0",
		-1500:          "-1.5",
		-60000:         "-60",
		-1:             "-0.001",
		90071992547409: "90071992547.409",
	} {
		if got := milliSecondsText(ms); got != want {
			t.Errorf("%d ms: %q, want %q", ms, got, want)
		}
	}
}
