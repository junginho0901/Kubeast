package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

const warnedAnswer = `{"status":"success","warnings":["store 10.0.3.4:10901 timed out","Get \"http://thanos-store.monitoring:10902/api\": dial tcp 10.0.3.5:10902: connect: refused","partial response"],` +
	`"data":{"resultType":"vector","result":[{"metric":{"pod":"a"},"value":[1,"1"]}]}}`

func checkWarnings(t *testing.T, how string, warnings []string) {
	t.Helper()
	if len(warnings) != 3 || warnings[2] != "partial response" {
		t.Fatalf("%s: warnings %q", how, warnings)
	}
	for _, w := range warnings {
		if strings.Contains(w, "10.0.3.") || strings.Contains(w, "thanos-store") || strings.Contains(w, ":1090") {
			t.Errorf("%s: an address is in the warning %q", how, w)
		}
	}
}

// A store's warnings are kept with a cut answer, through the external store's path and the API server's proxy, with no
// address in them.
func TestACutAnswerKeepsTheStoresWarningsWithoutItsAddresses(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(warnedAnswer))
	}))
	t.Cleanup(srv.Close)
	s := &Service{promQ: newPromQueryCache(time.Minute), promCut: newPromCutCache(time.Minute)}
	ext := &promSource{ext: &promExternal{baseURL: srv.URL}}
	a, _, err := s.promFetchCut(asCaller(auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"c1": {"resource.*.read"}}}), ext, "/api/v1/query?query=up", 200)
	if err != nil {
		t.Fatal(err)
	}
	checkWarnings(t, "external", a.warnings)

	px, _ := proxyAPIServer(t, map[string]answer{promProxy + "/api/v1/query": {code: http.StatusOK, contentType: "application/json", body: warnedAnswer}})
	px.promCut = newPromCutCache(time.Minute)
	cut, err := px.PrometheusInstantCut(context.Background(), "up", time.Time{}, false, 200)
	if err != nil {
		t.Fatal(err)
	}
	checkWarnings(t, "proxy", cut.Warnings)
}
