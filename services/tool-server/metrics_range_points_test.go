package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"testing"
)

// a store that answers a range read with every point of the window it was asked for, both ends included
func rangeStore(t *testing.T, series int) {
	fakeK8sService(t, func(r *http.Request) (int, string) {
		q := r.URL.Query()
		from, _ := strconv.ParseInt(q.Get("start"), 10, 64)
		to, _ := strconv.ParseInt(q.Get("end"), 10, 64)
		step, _ := strconv.ParseInt(q.Get("step"), 10, 64)
		var results []string
		for i := range series {
			var points []string
			if step == 0 {
				points = []string{`{"t":1700000000,"v":"12345.678"}`}
			} else {
				for at := from; at <= to; at += step {
					points = append(points, fmt.Sprintf(`{"t":%d,"v":"12345.678"}`, at))
				}
			}
			results = append(results, fmt.Sprintf(`{"metric":{"pod":"web-%d"},"points":[%s]}`, i, strings.Join(points, ",")))
		}
		return 200, `{"available":true,"results":[` + strings.Join(results, ",") + `]}`
	})
}

func ranPromQL(t *testing.T, args map[string]interface{}) (string, map[string]interface{}) {
	t.Helper()
	out, err := handlePrometheusQuery(ctxFor("c1"), args, bearer())
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]interface{}
	if err := json.Unmarshal([]byte(out), &m); err != nil {
		t.Fatal(err)
	}
	return out, m
}

// A range read with no step is not cut by the server's own choice of step, whatever the window.
func TestARangeReadWithNoStepIsWhole(t *testing.T) {
	for _, since := range []string{"31m", "90m", "24h", "168h", "2h1s"} {
		rangeStore(t, 3)
		_, m := ranPromQL(t, map[string]interface{}{"promql": "rate(x[5m])", "since": since})
		points := m["results"].([]interface{})[0].(map[string]interface{})["points"].([]interface{})
		if m["truncated"] != nil || len(points) > promPointsCap {
			t.Errorf("%s: %d points, truncated %v", since, len(points), m["truncated"])
		}
	}
}

// since alone is one value now where the expression already looks back as far, and the answer says so; where it looks back
// less, a trend over the window is read.
func TestSinceAloneWithAPeriodInTheExpression(t *testing.T) {
	for _, c := range []struct {
		promql, since string
		more          map[string]interface{}
		ranged        bool
	}{
		{`topk(5, sum by (pod) (increase(x[24h])))`, "24h", nil, false},
		{`sum(increase(orders{a="[1h]"}[2d]))`, "24h", nil, false},
		{`max_over_time(rate(x[5m])[1d:5m])`, "24h", nil, false},
		{`sum(rate(x[5m]))`, "24h", nil, true},
		{`sum(increase(x[1h]))`, "24h", nil, true},
		{`sum(rate(x{a="[24h]"}[5m]))`, "24h", nil, true},
		{`sum(increase(x[24h]))`, "24h", map[string]interface{}{"range": true}, true},
		{`sum(increase(x[24h]))`, "", map[string]interface{}{"since_time": "24h"}, true},
	} {
		rangeStore(t, 1)
		args := map[string]interface{}{"promql": c.promql}
		if c.since != "" {
			args["since"] = c.since
		}
		for k, v := range c.more {
			args[k] = v
		}
		out, m := ranPromQL(t, args)
		if m["range"] != c.ranged || (m["read_as"] != nil) != !c.ranged {
			t.Errorf("%s %v: %.200s", c.promql, args, out)
		}
	}
}
