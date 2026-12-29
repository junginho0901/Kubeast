package main

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"
)

// The log and trace metric reads choose a step that leaves every point, both ends of the window included.
func TestLogAndTraceMetricReadsWithNoStepAreWhole(t *testing.T) {
	for _, since := range []string{"31m", "1h", "24h", "168h"} {
		seen := fakeK8sService(t, func(r *http.Request) (int, string) {
			q := r.URL.Query()
			from, _ := time.Parse(time.RFC3339, q.Get("start"))
			to, _ := time.Parse(time.RFC3339, q.Get("end"))
			start, end := from.Unix(), to.Unix()
			if from.IsZero() {
				start, _ = strconv.ParseInt(q.Get("start"), 10, 64)
				end, _ = strconv.ParseInt(q.Get("end"), 10, 64)
			}
			step, _ := strconv.ParseInt(q.Get("step"), 10, 64)
			var points []string
			for at := start; at <= end && step > 0; at += step {
				points = append(points, fmt.Sprintf(`{"t":%d,"v":"1"}`, at))
			}
			return 200, `{"resultType":"matrix","series":[{"metric":{"a":"b"},"points":[` + strings.Join(points, ",") + `]}]}`
		})
		for name, run := range map[string]func() (string, error){
			"logs": func() (string, error) {
				return handleLokiQuery(ctxFor("c1"), map[string]interface{}{"logql": `sum(count_over_time({a="b"}[5m]))`, "since": since}, bearer())
			},
			"traces": func() (string, error) {
				return handleTracesMetrics(ctxFor("c1"), map[string]interface{}{"traceql": `{} | rate()`, "since": since}, bearer())
			},
		} {
			*seen = nil
			out, err := run()
			if err != nil {
				t.Fatal(err)
			}
			m := decode(t, out)
			points := m["results"].([]interface{})[0].(map[string]interface{})["points"].([]interface{})
			if m["truncated"] != nil || len(points) < 100 || len(points) > promPointsCap {
				t.Errorf("%s %s: %d points, truncated %v", name, since, len(points), m["truncated"])
			}
		}
	}
}
