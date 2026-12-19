package handler

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The instant read answers a scalar expression as a series with its value, a range-vector expression as its points and
// a string expression as its text, where each was an error or a value of 0.
func TestPrometheusQueryAnswersScalarRangeVectorAndStringExpressions(t *testing.T) {
	var instant, ranged string
	h := promValuesAPI(t, &instant, &ranged)
	everything := auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"*": {"*"}}}
	for name, c := range map[string]struct{ answer, query, want string }{
		"scalar":       {`{"status":"success","data":{"resultType":"scalar","result":[1764140000,"42"]}}`, "scalar(sum(up))", `{"available":true,"results":[{"metric":{},"value":42}]}`},
		"vector count": {`{"status":"success","data":{"resultType":"vector","result":[{"metric":{},"value":[1764140000,"12"]}]}}`, `count({__name__="kube_x"})`, `{"available":true,"results":[{"metric":{},"value":12}]}`},
		"range vector": {`{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"pod":"a"},"values":[[1764139940,"1"],[1764140000,"2"]]}]}}`, "up[5m]", `{"available":true,"results":[{"metric":{"pod":"a"},"points":[{"t":1764139940,"v":1},{"t":1764140000,"v":2}],"value":null}]}`},
		"scalar NaN":   {`{"status":"success","data":{"resultType":"scalar","result":[1764140000,"NaN"]}}`, "scalar(sum(up) / 0)", `{"available":true,"results":[{"metric":{},"value":null}]}`},
		"NaN points":   {`{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"pod":"a"},"values":[[1764139940,"NaN"],[1764140000,"+Inf"]]}]}}`, "up[6m]", `{"available":true,"results":[{"metric":{"pod":"a"},"points":[],"value":null}]}`},
		"empty matrix": {`{"status":"success","data":{"resultType":"matrix","result":[]}}`, "up[7m]", `{"available":true,"results":[]}`},
		"string":       {`{"status":"success","data":{"resultType":"string","result":[1764140000,"hi"]}}`, `"hi"`, `{"available":true,"results":[{"metric":{},"text":"hi","value":null}]}`},
	} {
		instant = c.answer
		w := httptest.NewRecorder()
		h.PrometheusQuery(w, logSearchRequestAs("/api/v1/prometheus/query?query="+url.QueryEscape(c.query), "c1", "", everything))
		if w.Code != http.StatusOK || w.Body.String() != c.want+"\n" {
			t.Errorf("%s: %d %q, want 200 %q", name, w.Code, w.Body.String(), c.want)
		}
	}
}
