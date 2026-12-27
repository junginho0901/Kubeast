package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
)

// What a store says of a read under "infos" reaches the screen beside, never among, its warnings; without any, the
// answer is the same bytes as before (an older Prometheus, VictoriaMetrics).
func TestThePoolPassesTheStoresInfos(t *testing.T) {
	long := strings.Repeat("x", 400)
	said, _ := json.Marshal([]string{long, "b", "c", "d", "e", "f"})
	for name, c := range map[string]struct {
		path   string
		serve  func(*Handler, http.ResponseWriter, *http.Request)
		data   string
		target string
	}{
		"instant": {"query", (*Handler).PoolPrometheusQuery, `{"resultType":"vector","result":[{"metric":{"a":"b"},"value":[1764140000,"1"]}]}`, "/api/v1/prometheus/query?query=up"},
		"range":   {"query_range", (*Handler).PoolPrometheusQueryRange, `{"resultType":"matrix","result":[{"metric":{"a":"b"},"values":[[1764140000,"1"]]}]}`, "/api/v1/prometheus/query_range?query=up&start=1764140000&end=1764140060&step=60"},
		// with the query pool off the gateway sends the dashboards' reads to k8s-service's own routes
		"instant, no pool": {"query", (*Handler).PrometheusQuery, `{"resultType":"vector","result":[{"metric":{"a":"b"},"value":[1764140000,"1"]}]}`, "/api/v1/prometheus/query?query=up"},
		"range, no pool":   {"query_range", (*Handler).PrometheusQueryRange, `{"resultType":"matrix","result":[{"metric":{"a":"b"},"values":[[1764140000,"1"]]}]}`, "/api/v1/prometheus/query_range?query=up&start=1764140000&end=1764140060&step=60"},
	} {
		read := func(tail string) string {
			h, api := newPoolPromAPI(t)
			body := fmt.Sprintf(`{"status":"success","data":%s%s}`, c.data, tail)
			api.instant, api.ranged = body, body
			w := poolGet(h, c.serve, c.target)
			if w.Code != http.StatusOK {
				t.Fatalf("%s %s: %d %s", name, tail, w.Code, w.Body.String())
			}
			return w.Body.String()
		}
		plain := read("")
		for _, tail := range []string{`,"infos":[]`, `,"infos":null`, `,"infos":{"not":"a list"}`} {
			if got := read(tail); got != plain {
				t.Errorf("%s %s: %s, want %s", name, tail, got, plain)
			}
		}
		var mixed struct{ Infos, Warnings []string }
		if err := json.Unmarshal([]byte(read(`,"warnings":["PromQL info: a","PromQL warning: b","PromQL information","part"]`)), &mixed); err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(mixed.Infos, []string{"PromQL info: a"}) || !slices.Equal(mixed.Warnings, []string{"PromQL warning: b", "PromQL information", "part"}) {
			t.Errorf("%s: infos %q, warnings %q", name, mixed.Infos, mixed.Warnings)
		}
		var answer struct{ Infos, Warnings []string }
		if err := json.Unmarshal([]byte(read(`,"infos":`+string(said))), &answer); err != nil {
			t.Fatal(err)
		}
		if len(answer.Infos) != 5 || answer.Infos[0] != long[:300]+"…" || answer.Infos[1] != "b" || len(answer.Warnings) != 0 {
			t.Errorf("%s: infos %q, warnings %q", name, answer.Infos, answer.Warnings)
		}
	}
}
