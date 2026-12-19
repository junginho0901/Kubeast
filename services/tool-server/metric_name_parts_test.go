package main

import (
	"net/http"
	"strings"
	"testing"
)

// metricStore answers the metric names search as the store does: the names that contain the pattern, in this order.
func metricStore(t *testing.T, names ...string) *[]*http.Request {
	t.Helper()
	return fakeK8sService(t, func(r *http.Request) (int, string) {
		pattern := strings.ToLower(r.URL.Query().Get("pattern"))
		var rows []string
		for _, n := range names {
			if strings.Contains(strings.ToLower(n), pattern) {
				rows = append(rows, `{"name":"`+n+`","type":"histogram","help":"h"}`)
			}
		}
		total := len(rows)
		return 200, `{"available":true,"total":` + string(rune('0'+total)) + `,"metrics":[` + strings.Join(rows, ",") + `]}`
	})
}

func metricNamesOf(t *testing.T, out string) []string {
	t.Helper()
	var names []string
	for _, m := range decode(t, out)["metrics"].([]interface{}) {
		names = append(names, m.(map[string]interface{})["name"].(string))
	}
	return names
}

var partsStore = []string{"x_request_duration_milliseconds_bucket", "x_requests_total", "x_duration_bucket", "y_bucket_duration_total"}

// With AI_METRIC_NAME_PARTS on, a pattern with an underscore also finds the names that hold its parts in order, after the
// names the whole pattern matched; the parts in another order find nothing; off, the answer is the bytes it was.
func TestMetricNameParts_FindsNamesHoldingThePartsInOrder(t *testing.T) {
	t.Setenv("AI_METRIC_NAME_PARTS", "true")
	seen := metricStore(t, partsStore...)
	out, err := handlePrometheusMetrics(ctxFor("c1"), map[string]interface{}{"pattern": "duration_bucket"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	got := metricNamesOf(t, out)
	if strings.Join(got, ",") != "x_duration_bucket,x_request_duration_milliseconds_bucket" {
		t.Fatalf("names %v: the whole-pattern match goes first, then the parts in order", got)
	}
	if len(*seen) != 2 || (*seen)[1].URL.Query().Get("pattern") != "duration" && (*seen)[1].URL.Query().Get("pattern") != "bucket" {
		t.Fatalf("the second read should ask the longest part: %v", *seen)
	}
	if q := (*seen)[1].URL.Query().Get("pattern"); q != "duration" {
		t.Fatalf("longest part: %s", q)
	}

	out, _ = handlePrometheusMetrics(ctxFor("c1"), map[string]interface{}{"pattern": "bucket duration"}, bearer())
	if got := metricNamesOf(t, out); strings.Join(got, ",") != "y_bucket_duration_total" {
		t.Fatalf("a space splits the parts too, and the order is kept: %v", got)
	}
	out, _ = handlePrometheusMetrics(ctxFor("c1"), map[string]interface{}{"pattern": "milliseconds_request"}, bearer())
	if got := metricNamesOf(t, out); len(got) != 0 {
		t.Fatalf("parts in the wrong order matched %v", got)
	}
	hint := decode(t, out)["hint"].(string)
	if hint != metricPartsNoneHint || strings.Contains(hint, "may not run") {
		t.Fatalf("hint %q", hint)
	}

	// limit stays: one name asked, one name listed
	out, _ = handlePrometheusMetrics(ctxFor("c1"), map[string]interface{}{"pattern": "duration_bucket", "limit": 1}, bearer())
	if got := metricNamesOf(t, out); len(got) != 1 || got[0] != "x_duration_bucket" {
		t.Fatalf("limit 1: %v", got)
	}
}

// The store gave only its first names of the longest part: the answer says more may be there.
func TestMetricNameParts_ACutSecondReadIsSaid(t *testing.T) {
	t.Setenv("AI_METRIC_NAME_PARTS", "true")
	fakeK8sService(t, func(r *http.Request) (int, string) {
		if r.URL.Query().Get("pattern") == "duration_bucket" {
			return 200, `{"available":true,"total":0,"metrics":[]}`
		}
		return 200, `{"available":true,"total":300,"truncated":true,"metrics":[{"name":"x_duration_milliseconds_bucket"}]}`
	})
	out, err := handlePrometheusMetrics(ctxFor("c1"), map[string]interface{}{"pattern": "duration_bucket"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if m := decode(t, out); m["truncated"] != true || len(m["metrics"].([]interface{})) != 1 {
		t.Fatalf("answer %s", out)
	}
}

func TestMetricNameParts_OffTheAnswerIsAsBefore(t *testing.T) {
	t.Setenv("AI_METRIC_NAME_PARTS", "")
	seen := metricStore(t, partsStore...)
	out, _ := handlePrometheusMetrics(ctxFor("c1"), map[string]interface{}{"pattern": "duration_bucket"}, bearer())
	if got := metricNamesOf(t, out); strings.Join(got, ",") != "x_duration_bucket" || len(*seen) != 1 {
		t.Fatalf("off: %v after %d reads", got, len(*seen))
	}
	out, _ = handlePrometheusMetrics(ctxFor("c1"), map[string]interface{}{"pattern": "nope_here"}, bearer())
	if h := decode(t, out)["hint"].(string); !strings.Contains(h, "may not run") || h == metricPartsNoneHint {
		t.Fatalf("off hint %q", h)
	}
}
