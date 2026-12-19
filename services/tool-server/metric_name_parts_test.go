package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// metricStore answers the metric names search as k8s-service does: the names that contain the pattern, then (with parts) the
// names that hold every part in order, up to limit, with the total, and the names left out by their first word on ask.
func metricStore(t *testing.T, names ...string) *[]*http.Request {
	t.Helper()
	return fakeK8sService(t, func(r *http.Request) (int, string) {
		q := r.URL.Query()
		pattern := strings.ToLower(q.Get("pattern"))
		var picked []string
		for _, n := range names {
			if strings.Contains(strings.ToLower(n), pattern) {
				picked = append(picked, n)
			}
		}
		if q.Get("parts") != "" {
			for _, n := range names {
				if !slices.Contains(picked, n) && storeHoldsParts(n, strings.Split(q.Get("parts"), ",")) {
					picked = append(picked, n)
				}
			}
		}
		limit, _ := strconv.Atoi(q.Get("limit"))
		total := len(picked)
		answer := map[string]interface{}{"available": true, "total": total, "truncated": total > limit}
		if total > limit {
			if q.Get("unlisted") == "1" {
				count := map[string]int{}
				for _, n := range picked[limit:] {
					count[strings.SplitN(n, "_", 2)[0]]++
				}
				var by []map[string]interface{}
				for w, c := range count {
					by = append(by, map[string]interface{}{"prefix": w, "count": c})
				}
				sort.Slice(by, func(i, j int) bool {
					if by[i]["count"].(int) != by[j]["count"].(int) {
						return by[i]["count"].(int) > by[j]["count"].(int)
					}
					return by[i]["prefix"].(string) < by[j]["prefix"].(string)
				})
				answer["unlisted"] = map[string]interface{}{"count": total - limit, "by_prefix": by}
			}
			picked = picked[:limit]
		}
		rows := []map[string]interface{}{}
		for _, n := range picked {
			rows = append(rows, map[string]interface{}{"name": n, "type": "histogram", "help": "h"})
		}
		answer["metrics"] = rows
		raw, _ := json.Marshal(answer)
		return 200, string(raw)
	})
}

// storeHoldsParts is the store's rule: every part in the name, each after the one before.
func storeHoldsParts(name string, parts []string) bool {
	rest := strings.ToLower(name)
	for _, part := range parts {
		i := strings.Index(rest, strings.ToLower(part))
		if i < 0 {
			return false
		}
		rest = rest[i+len(part):]
	}
	return true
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
// names the whole pattern matched, in the one read (the store keeps the names, over all it has); the parts in another
// order find nothing; off, the answer is the bytes it was.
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
	if len(*seen) != 1 || (*seen)[0].URL.Query().Get("parts") != "duration,bucket" || (*seen)[0].URL.Query().Get("pattern") != "duration_bucket" {
		t.Fatalf("one read with the parts: %v", *seen)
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

// A list cut at its limit says how many names are not shown and by which first word, in an order that follows the
// counts; the hint no longer tells to narrow when every name found is listed; a list that is not cut is as it was.
func TestMetricNameParts_ACutListSaysWhatItLeavesOut(t *testing.T) {
	t.Setenv("AI_METRIC_NAME_PARTS", "true")
	var names []string
	for i := 0; i < 50; i++ {
		names = append(names, fmt.Sprintf("a_%02d", i))
	}
	for i := 0; i < 7; i++ {
		names = append(names, fmt.Sprintf("m_%02d", i))
	}
	for i := 0; i < 3; i++ {
		names = append(names, fmt.Sprintf("z_%02d", i))
	}
	names = append(names, "solo")
	sort.Strings(names)
	seen := metricStore(t, names...)
	out, err := handlePrometheusMetrics(ctxFor("c1"), map[string]interface{}{}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	hint, _ := m["hint"].(string)
	if (*seen)[0].URL.Query().Get("unlisted") != "1" || m["truncated"] != true || m["total"].(float64) != 61 ||
		!strings.Contains(hint, "50 of 61 names are listed") || !strings.Contains(hint, "not a name missing from the store") || strings.Contains(hint, "Only") || strings.Contains(hint, "Narrow") {
		t.Fatalf("cut answer: %s", out)
	}
	if iu, im := strings.Index(out, `"unlisted"`), strings.Index(out, `"metrics"`); iu < 0 || im < 0 || iu > im {
		t.Fatalf("unlisted must come before metrics in a cut answer: %d %d", iu, im)
	}
	u := m["unlisted"].(map[string]interface{})
	if u["names"].(float64) != 11 {
		t.Fatalf("unlisted %v", u)
	}
	var got []string
	for _, g := range u["by_first_word"].([]interface{}) {
		g := g.(map[string]interface{})
		got = append(got, fmt.Sprintf("%s %v", g["starts_with"], g["names"]))
	}
	if strings.Join(got, ",") != "m 7,z 3,solo 1" {
		t.Fatalf("by first word %v", got)
	}

	// not cut: no unlisted, no truncated, no hint
	out, _ = handlePrometheusMetrics(ctxFor("c1"), map[string]interface{}{"pattern": "solo"}, bearer())
	if m := decode(t, out); m["unlisted"] != nil || m["truncated"] != nil || m["hint"] != nil {
		t.Fatalf("a list that is not cut: %s", out)
	}
	// a pattern with parts is looked for in every name, not in the first ones
	out, _ = handlePrometheusMetrics(ctxFor("c1"), map[string]interface{}{"pattern": "z_02"}, bearer())
	if got := metricNamesOf(t, out); strings.Join(got, ",") != "z_02" {
		t.Fatalf("z_02: %v", got)
	}
}

func TestMetricNameParts_OffTheAnswerIsAsBefore(t *testing.T) {
	t.Setenv("AI_METRIC_NAME_PARTS", "")
	seen := metricStore(t, partsStore...)
	out, _ := handlePrometheusMetrics(ctxFor("c1"), map[string]interface{}{"pattern": "duration_bucket"}, bearer())
	if got := metricNamesOf(t, out); strings.Join(got, ",") != "x_duration_bucket" || len(*seen) != 1 {
		t.Fatalf("off: %v after %d reads", got, len(*seen))
	}
	if q := (*seen)[0].URL.Query(); q.Get("parts") != "" || q.Get("unlisted") != "" {
		t.Fatalf("off: the request carries %s", (*seen)[0].URL.RawQuery)
	}
	out, _ = handlePrometheusMetrics(ctxFor("c1"), map[string]interface{}{"pattern": "nope_here"}, bearer())
	if h := decode(t, out)["hint"].(string); !strings.Contains(h, "may not run") || h == metricPartsNoneHint {
		t.Fatalf("off hint %q", h)
	}
}
