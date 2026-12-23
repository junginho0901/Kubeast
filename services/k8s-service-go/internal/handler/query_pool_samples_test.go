package handler

import (
	"encoding/json"
	"net/http"
	"net/url"
	"testing"
)

const poolSamplesRange = "/api/v1/prometheus/query_range?start=1764140000&end=1764140060&step=60&query="

// A range read asks the store for its stats and the answer says how many samples the store read, so the screen can show
// what a heavy panel costs (5-8). The count is the store's own and never a series.
func TestARangeAnswerSaysHowManySamplesTheStoreRead(t *testing.T) {
	h, api := newPoolPromAPI(t)
	api.ranged = `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"pod":"a"},"values":[[1764140000,"1"]]}],` +
		`"stats":{"samples":{"totalQueryableSamples":12345}}}}`
	w := poolGet(h, (*Handler).PoolPrometheusQueryRange, poolSamplesRange+url.QueryEscape(`up`))
	if w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if got := api.last("query_range").Get("stats"); got != "all" {
		t.Fatalf("the store was asked for stats=%q, want all", got)
	}
	var answer struct {
		Results []map[string]interface{} `json:"results"`
		Samples *int64                   `json:"samples"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &answer); err != nil {
		t.Fatal(err)
	}
	if answer.Samples == nil || *answer.Samples != 12345 {
		t.Fatalf("samples = %v, want 12345 (%s)", answer.Samples, w.Body.String())
	}
	if len(answer.Results) != 1 {
		t.Fatalf("%d series, want 1: the count is not one", len(answer.Results))
	}
}

// A store that gives no stats leaves the number out: the screen shows it as unknown, not as 0.
func TestARangeAnswerLeavesSamplesOutWhenTheStoreSaysNone(t *testing.T) {
	h, api := newPoolPromAPI(t)
	api.ranged = `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"pod":"a"},"values":[[1764140000,"1"]]}]}}`
	w := poolGet(h, (*Handler).PoolPrometheusQueryRange, poolSamplesRange+url.QueryEscape(`up`))
	var answer map[string]interface{}
	if err := json.Unmarshal(w.Body.Bytes(), &answer); err != nil {
		t.Fatal(err)
	}
	if _, has := answer["samples"]; has {
		t.Fatalf("samples is in an answer whose store gave none: %s", w.Body.String())
	}
}
