package k8s

import (
	"encoding/json"
	"strings"
	"testing"
)

// VictoriaMetrics names the totals totalSeries and totalLabelValuePairs, Prometheus headStats; with neither they are
// left out, not said to be zero.
func TestTSDBStatusTotalsOfEitherStore(t *testing.T) {
	for name, c := range map[string]struct {
		data string
		want []string
		not  []string
	}{
		"prometheus":       {`{"headStats":{"numSeries":5,"numLabelPairs":7}}`, []string{`"series":5`, `"label_pairs":7`}, nil},
		"victoria metrics": {`{"totalSeries":11,"totalLabelValuePairs":13}`, []string{`"series":11`, `"label_pairs":13`}, nil},
		"an empty store":   {`{"headStats":{"numSeries":0,"numLabelPairs":0}}`, []string{`"series":0`, `"label_pairs":0`}, nil},
		"neither":          {`{}`, nil, []string{`"series":`, `"label_pairs":`}},
	} {
		s := proxyAnswering(t, func() (int, string) { return 200, `{"status":"success","data":` + c.data + `}` })
		forgetTSDB()
		status, _, err := s.PrometheusTSDBStatus(metricsReader("a"))
		if err != nil || status == nil {
			t.Fatal(name, status, err)
		}
		out, _ := json.Marshal(status)
		for _, w := range c.want {
			if !strings.Contains(string(out), w) {
				t.Errorf("%s: no %s in %s", name, w, out)
			}
		}
		for _, w := range c.not {
			if strings.Contains(string(out), w) {
				t.Errorf("%s: %s in %s", name, w, out)
			}
		}
	}
}
