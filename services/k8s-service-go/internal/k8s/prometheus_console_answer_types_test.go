package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// answerStore answers every query API call with body.
func answerStore(t *testing.T, body string) *Service {
	t.Helper()
	t.Setenv("PROMETHEUS_ENABLED", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	s := &Service{promQ: newPromQueryCache(0)}
	s.defaultBundle.Store(&clientBundle{prom: &promCache{}, promExt: &promExternal{baseURL: srv.URL}})
	return s
}

// A top-level scalar expression (scalar(sum(up)), time()) is one series without labels holding its value.
func TestPrometheusQueryReadsATopLevelScalar(t *testing.T) {
	for _, query := range []string{"scalar(sum(up))", "time()"} {
		got, err := answerStore(t, `{"status":"success","data":{"resultType":"scalar","result":[1796256000.5,"42"]}}`).PrometheusQuery(context.Background(), query)
		if err != nil || len(got) != 1 || got[0].Value != 42 || len(got[0].Metric) != 0 {
			t.Errorf("%s: %+v %v, want one series without labels holding 42", query, got, err)
		}
	}
}

// A range-vector expression (up[5m]) answers its samples, not the 0 the instant read took from the missing "value".
func TestPrometheusQueryReadsARangeVectorsSamples(t *testing.T) {
	got, err := answerStore(t, `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"pod":"a"},"values":[[1796255940,"1"],[1796256000,"2"]]}]}}`).PrometheusQuery(context.Background(), "up[5m]")
	if err != nil || len(got) != 1 {
		t.Fatalf("%+v %v", got, err)
	}
	if len(got[0].Points) != 2 || got[0].Points[0].V != 1 || got[0].Points[1].V != 2 || got[0].Points[1].T != 1796256000 {
		t.Fatalf("points = %+v, want the two samples", got[0].Points)
	}
}

// A string expression is one series without labels holding the text.
func TestPrometheusQueryReadsAString(t *testing.T) {
	got, err := answerStore(t, `{"status":"success","data":{"resultType":"string","result":[1796256000,"hello"]}}`).PrometheusQuery(context.Background(), `"hello"`)
	if err != nil || len(got) != 1 || got[0].Text == nil || *got[0].Text != "hello" {
		t.Fatalf("%+v %v, want the text hello", got, err)
	}
}

// An empty matrix is no series, two series keep their own points, and an empty string is an empty text.
func TestPrometheusQueryRangeVectorAndStringEdges(t *testing.T) {
	got, err := answerStore(t, `{"status":"success","data":{"resultType":"matrix","result":[]}}`).PrometheusQuery(context.Background(), "up[5m]")
	if err != nil || len(got) != 0 {
		t.Fatalf("empty matrix: %+v %v", got, err)
	}
	got, err = answerStore(t, `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"pod":"a"},"values":[[1,"1"]]},{"metric":{"pod":"b"},"values":[[1,"2"],[2,"3"]]}]}}`).PrometheusQuery(context.Background(), "up[5m]")
	if err != nil || len(got) != 2 || len(got[0].Points) != 1 || len(got[1].Points) != 2 || got[1].Points[1].V != 3 {
		t.Fatalf("two series: %+v %v", got, err)
	}
	got, err = answerStore(t, `{"status":"success","data":{"resultType":"string","result":[1,""]}}`).PrometheusQuery(context.Background(), `""`)
	if err != nil || len(got) != 1 || got[0].Text == nil || *got[0].Text != "" {
		t.Fatalf("empty string: %+v %v", got, err)
	}
}

// A vector answer and the errors stay what they were.
func TestPrometheusQueryVectorAndErrorsAreAsBefore(t *testing.T) {
	got, err := answerStore(t, `{"status":"success","data":{"resultType":"vector","result":[{"metric":{"pod":"a"},"value":[1,"0.5"]}]}}`).PrometheusQuery(context.Background(), "up")
	if err != nil || len(got) != 1 || got[0].Value != 0.5 || got[0].Points != nil || got[0].Text != nil {
		t.Fatalf("vector: %+v %v", got, err)
	}
	if _, err := answerStore(t, `{"status":"error","errorType":"bad_data","error":"parse error"}`).PrometheusQuery(context.Background(), "up"); err == nil || !strings.Contains(err.Error(), "status: error") {
		t.Fatalf("status error: %v", err)
	}
	if _, err := answerStore(t, `<html>proxy</html>`).PrometheusQuery(context.Background(), "up"); err == nil || !strings.HasPrefix(err.Error(), "parse prometheus response: ") {
		t.Fatalf("not JSON: %v", err)
	}
	if _, err := answerStore(t, `{"status":"success","data":{"resultType":"scalar","result":[1]}}`).PrometheusQuery(context.Background(), "time()"); err == nil || !strings.HasPrefix(err.Error(), "parse prometheus response: ") {
		t.Fatalf("scalar of one element: %v", err)
	}
}
