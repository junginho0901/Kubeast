package templates

import (
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/interval"
)

// A rate over a window shorter than two scrapes holds one sample and gives no value. The screens read the scrape
// interval as 15s, and prometheus-community/prometheus scrapes every minute by default, so a template names the minute
// as its smallest step: $__rate_interval is then four minutes, two samples and more at 15, 30 and 60 seconds.
func TestEveryTemplateRateWindowHoldsAMinuteScrape(t *testing.T) {
	end := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	rates := 0
	for _, tpl := range All() {
		for id, p := range tpl.Dashboard.Spec.Panels {
			for _, query := range p.Queries {
				if !strings.Contains(query.Expr, "$__rate_interval") {
					continue
				}
				rates++
				for _, span := range []time.Duration{time.Hour, 3 * time.Hour, 24 * time.Hour} {
					screen, _, err := interval.Screen(span.Milliseconds(), 900, "15s")
					if err != nil {
						t.Fatal(err)
					}
					q := interval.Query{From: end.Add(-span), To: end, MaxDataPoints: 900, IntervalMs: screen, MinStep: query.MinStep}
					step, err := q.Step()
					if err != nil {
						t.Fatalf("%s: %s: %v", tpl.ID, id, err)
					}
					_, rest, _ := strings.Cut(q.Interpolate(query.Expr, step), "[")
					text, _, _ := strings.Cut(rest, "]")
					window, err := time.ParseDuration(text)
					if err != nil || window < 4*time.Minute {
						t.Errorf("%s: %s over %s: the rate window is %q, under four scrapes a minute apart", tpl.ID, id, span, text)
					}
				}
			}
		}
	}
	if rates != 18 {
		t.Errorf("%d template queries read $__rate_interval, the test was written for 18", rates)
	}
}
