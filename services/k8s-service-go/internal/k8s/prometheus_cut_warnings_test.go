package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

func TestTrimStoreWarnings_TwoLinesOf200AndNilWhenNone(t *testing.T) {
	if got := trimStoreWarnings(nil); got != nil {
		t.Errorf("nil: %v", got)
	}
	if got := trimStoreWarnings([]string{"", "  "}); got != nil {
		t.Errorf("blank lines: %v", got)
	}
	long := strings.Repeat("é", 250)
	got := trimStoreWarnings([]string{" first ", "", long, "third"})
	if len(got) != 2 || got[0] != "first" || len([]rune(got[1])) != 201 || !strings.HasSuffix(got[1], "…") {
		t.Fatalf("got %q", got)
	}
}

// A cut read of an external store keeps the store's warnings with its answer (two lines, cut), so the handler can pass
// them on; a read whose store sent none keeps none.
func TestPromFetchCut_KeepsTheStoresWarningsWithTheAnswer(t *testing.T) {
	forgetStoreWarnings("cut-warnings-a")
	captureLogs(t)
	warn := true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		body := `{"status":"success","data":{"resultType":"vector","result":[{"metric":{"pod":"a"},"value":[1,"2"]}]}`
		if warn {
			body += `,"warnings":["No StoreAPIs matched for this query","receive store unavailable","a third"]`
		}
		_, _ = w.Write([]byte(body + `}`))
	}))
	defer srv.Close()
	s := &Service{}
	s.promCut = newPromCutCache(time.Minute)
	src := &promSource{ext: &promExternal{baseURL: srv.URL}}
	ctx := cluster.WithID(context.Background(), "cut-warnings-a")

	ans, err := s.promFetchCut(ctx, src, "/api/v1/query?query=up", 200)
	if err != nil {
		t.Fatal(err)
	}
	if len(ans.series) != 1 || len(ans.warnings) != 2 || ans.warnings[0] != "No StoreAPIs matched for this query" || ans.warnings[1] != "receive store unavailable" {
		t.Fatalf("series %d, warnings %q", len(ans.series), ans.warnings)
	}

	warn = false
	ans, err = s.promFetchCut(ctx, src, "/api/v1/query?query=up2", 200)
	if err != nil {
		t.Fatal(err)
	}
	if ans.warnings != nil {
		t.Errorf("an answer with no warnings kept %q", ans.warnings)
	}
}

// The proxy path reads the same answer through decodeSeriesCut, whose third value is the warnings (the proxy cut read
// returned it and dropped it before).
func TestDecodeSeriesCut_ReturnsTheWarningsOfAProxyAnswer(t *testing.T) {
	body := `{"status":"success","data":{"resultType":"vector","result":[{"metric":{"pod":"a"},"value":[1,"2"]}]},"warnings":["partial"]}`
	kept, more, warnings, err := decodeSeriesCut(strings.NewReader(body), 10)
	if err != nil || len(kept) != 1 || more != 0 {
		t.Fatalf("%v %d %d", err, len(kept), more)
	}
	if got := trimStoreWarnings(warnings); len(got) != 1 || got[0] != "partial" {
		t.Fatalf("warnings %q", warnings)
	}
}
