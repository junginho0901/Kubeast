package k8s

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// answerBodies are query API answers of each result type, and answers that are not one.
var answerBodies = map[string]string{
	"vector":       `{"status":"success","data":{"resultType":"vector","result":[{"metric":{"pod":"a"},"value":[1796256000,"0.5"]}]}}`,
	"empty vector": `{"status":"success","data":{"resultType":"vector","result":[]}}`,
	"matrix":       `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"pod":"a"},"values":[[1796255940,"1"],[1796256000,"2"]]}]}}`,
	"scalar":       `{"status":"success","data":{"resultType":"scalar","result":[1796256000.5,"42"]}}`,
	"scalar NaN":   `{"status":"success","data":{"resultType":"scalar","result":[1796256000,"NaN"]}}`,
	"string":       `{"status":"success","data":{"resultType":"string","result":[1796256000,"hello"]}}`,
	"no result":    `{"status":"success","data":{"resultType":"vector"}}`,
	"warnings":     `{"status":"success","data":{"resultType":"vector","result":[]},"warnings":["store b did not answer"]}`,
	"status error": `{"status":"error","errorType":"bad_data","error":"parse error"}`,
	"not JSON":     `<html>proxy</html>`,
}

// readBefore is how the proxy path and the external store read an answer before readPromAnswer, copied here.
func readBefore(body []byte) ([]map[string]interface{}, []string, error) {
	var resp prometheusResponse
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, nil, fmt.Errorf("parse prometheus response: %w (body: %s)", err, string(body[:min(len(body), 200)]))
	}
	if resp.Status != "success" {
		return nil, nil, fmt.Errorf("prometheus query returned status: %s", resp.Status)
	}
	return resp.Data.Result, resp.Warnings, nil
}

// A read that takes no scalar reads an answer as it did: the same series, warnings and error text, a scalar or a
// string answer still the parse error it was.
func TestAReadThatTakesNoScalarReadsEachAnswerAsBefore(t *testing.T) {
	for name, body := range answerBodies {
		rows, warnings, err := readPromAnswer([]byte(body), false)
		wantRows, wantWarnings, wantErr := readBefore([]byte(body))
		if !reflect.DeepEqual(rows, wantRows) || !reflect.DeepEqual(warnings, wantWarnings) || fmt.Sprint(err) != fmt.Sprint(wantErr) {
			t.Errorf("%s: read %v %v %v, before %v %v %v", name, rows, warnings, err, wantRows, wantWarnings, wantErr)
		}
	}
	for _, name := range []string{"scalar", "string"} {
		if _, _, err := readPromAnswer([]byte(answerBodies[name]), false); err == nil || !strings.HasPrefix(err.Error(), "parse prometheus response: ") {
			t.Errorf("%s without anyType: %v, want the parse error", name, err)
		}
	}
}

// An any-type read takes a scalar as one series of no labels holding its sample, the shape of an instant vector of
// one, and a string as one series of no labels holding its sample under "string"; a vector, a matrix and what is no
// answer read as every other read reads them.
func TestAnAnyTypeReadTakesAScalarAndAString(t *testing.T) {
	noLabels := map[string]interface{}{}
	for name, want := range map[string][]map[string]interface{}{
		"scalar":     {{"metric": noLabels, "value": []interface{}{1796256000.5, "42"}}},
		"scalar NaN": {{"metric": noLabels, "value": []interface{}{1796256000.0, "NaN"}}},
		"string":     {{"metric": noLabels, "string": []interface{}{1796256000.0, "hello"}}},
	} {
		rows, _, err := readPromAnswer([]byte(answerBodies[name]), true)
		if err != nil || !reflect.DeepEqual(rows, want) {
			t.Errorf("%s: %v %v, want %v", name, rows, err, want)
		}
	}
	for name, body := range answerBodies {
		if strings.HasPrefix(name, "scalar") || name == "string" {
			continue
		}
		rows, warnings, err := readPromAnswer([]byte(body), true)
		wantRows, wantWarnings, wantErr := readBefore([]byte(body))
		if !reflect.DeepEqual(rows, wantRows) || !reflect.DeepEqual(warnings, wantWarnings) || fmt.Sprint(err) != fmt.Sprint(wantErr) {
			t.Errorf("%s: read %v %v %v, the other reads %v %v %v", name, rows, warnings, err, wantRows, wantWarnings, wantErr)
		}
	}
	for _, bad := range []string{
		`{"status":"success","data":{"resultType":"scalar","result":[1796256000]}}`,
		`{"status":"success","data":{"resultType":"scalar","result":{"value":1}}}`,
		`{"status":"success","data":{"resultType":"string","result":[1796256000,"a","b"]}}`,
	} {
		if rows, _, err := readPromAnswer([]byte(bad), true); err == nil || rows != nil || !strings.HasPrefix(err.Error(), "parse prometheus response: ") {
			t.Errorf("%s: %v %v, want the parse error", bad, rows, err)
		}
	}
}

// The cache keeps an any-type read apart from the other reads of the same path: PrometheusQueryRaw asks the same path
// and still refuses a scalar answer, whichever read came first.
func TestAnAnyTypeReadKeepsItsAnswerApartInTheCache(t *testing.T) {
	var asked atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(answerBodies["scalar"]))
	}))
	t.Cleanup(srv.Close)
	src := &promSource{ext: &promExternal{baseURL: srv.URL}}
	s := &Service{promQ: newPromQueryCache(time.Minute)}
	ctx := cluster.WithID(context.Background(), "c1")
	const path = "/api/v1/query?query=scalar%28sum%28up%29%29"

	if rows, err := s.promFetch(ctx, src, path); err == nil || rows != nil {
		t.Fatalf("a read that takes no scalar: %v %v, want the parse error", rows, err)
	}
	rows, err := s.promFetchAnyType(ctx, src, path)
	if err != nil || len(rows) != 1 || rows[0]["value"] == nil {
		t.Fatalf("an any-type read: %v %v", rows, err)
	}
	if rows, err := s.promFetch(ctx, src, path); err == nil || rows != nil {
		t.Fatalf("after the any-type read the other read got %v %v, want the parse error", rows, err)
	}
	if again, err := s.promFetchAnyType(ctx, src, path); err != nil || !reflect.DeepEqual(again, rows) {
		t.Fatalf("the any-type read again: %v %v", again, err)
	}
	// the refused reads asked the store each time, the any-type read once and then from the cache
	if n := asked.Load(); n != 3 {
		t.Fatalf("the store was asked %d times, want 3", n)
	}
}
