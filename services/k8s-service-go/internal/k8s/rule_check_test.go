package k8s

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

const noSeriesAnswer = `{"status":"success","data":{"resultType":"vector","result":[]}}`

// An expression that gives nothing is asked once more, for the selectors that match nothing: a condition that is not met
// is no warning, a metric that is not there is.
func TestCheckRuleTellsAnUnmetConditionFromAMetricThatIsNotThere(t *testing.T) {
	for name, c := range map[string]struct {
		expr          string
		first, second string
		status        int // of the second answer
		asked         string
		series        int
		want          []string
	}{
		"it gives series": {expr: `up == 0`, first: engineVector, series: 1},
		"the condition is not met": {expr: `up == 0`, first: noSeriesAnswer, second: noSeriesAnswer,
			asked: `label_replace(absent(up{cluster="prod-eu"}), "kubeast_selector", "0", "", "")`},
		"one metric is not there": {expr: `up == 0 or rate(http_errrors_total{code="500"}[5m]) > 1 or up == 2`, first: noSeriesAnswer,
			second: `{"status":"success","data":{"resultType":"vector","result":[{"metric":{"code":"500","kubeast_selector":"1"},"value":[1,"1"]}]}}`,
			asked: `label_replace(absent(up{cluster="prod-eu"}), "kubeast_selector", "0", "", "") or label_replace(absent_over_time(` +
				`http_errrors_total{cluster="prod-eu",code="500"}[5m]), "kubeast_selector", "1", "", "")`,
			want: []string{`no_match:http_errrors_total{code="500"}[5m]`}},
		"the store did not say": {expr: `up == 0`, first: noSeriesAnswer, second: "down", status: http.StatusBadGateway,
			asked: `label_replace(absent(up{cluster="prod-eu"}), "kubeast_selector", "0", "", "")`, want: []string{"no_series"}},
	} {
		t.Run(name, func(t *testing.T) {
			var asked []string
			store := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				asked = append(asked, r.URL.Query().Get("query"))
				if len(asked) == 1 {
					fmt.Fprint(w, c.first)
					return
				}
				if c.status != 0 {
					w.WriteHeader(c.status)
				}
				fmt.Fprint(w, c.second)
			}))
			defer store.Close()
			s, _, ctx := engineService(t, true, func(i *cluster.Info) { i.PrometheusURL = store.URL })
			got, err := s.CheckRule(ctx, "", c.expr)
			if err != nil || got.Series != c.series || !slices.Equal(got.Warnings, c.want) {
				t.Fatalf("%+v, %v", got, err)
			}
			if second := slices.Concat(asked[1:], []string{""})[0]; second != c.asked || len(asked) > 2 {
				t.Fatalf("asked %q", asked)
			}
		})
	}
}
