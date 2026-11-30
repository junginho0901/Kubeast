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

// forgetStoreWarnings clears what an earlier run of the same test left, so a run with -count above 1 starts afresh.
func forgetStoreWarnings(ids ...cluster.ID) {
	storeWarnLog.Lock()
	defer storeWarnLog.Unlock()
	for _, id := range ids {
		delete(storeWarnLog.at, id)
	}
}

// Thanos answers with what the stores that did answer hold, and names the others in warnings (partial_response, on by
// default). The series are used as they came, and k8s-service writes one line saying so: the cluster, the API path
// without the query, how many warnings and the first.
func TestPromExternal_WarningsAreLoggedOnceAMinutePerCluster(t *testing.T) {
	forgetStoreWarnings("store-warnings-a", "store-warnings-b")
	logs := captureLogs(t)
	warn := true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		body := `{"status":"success","data":{"resultType":"vector","result":[{"metric":{"cluster":"a"},"value":[1,"2"]}]}`
		if warn {
			body += `,"warnings":["No StoreAPIs matched for this query","receive store unavailable"]`
		}
		_, _ = w.Write([]byte(body + `}`))
	}))
	defer srv.Close()
	s := &Service{}
	ext := &promExternal{baseURL: srv.URL}
	ctx := cluster.WithID(context.Background(), "store-warnings-a")
	for i := 0; i < 3; i++ {
		res, err := s.prometheusExternal(ctx, ext, `/api/v1/query?query=up{namespace="team-secret"}`)
		if err != nil || len(res) != 1 || res[0]["metric"].(map[string]interface{})["cluster"] != "a" {
			t.Fatalf("answer %v %v", res, err)
		}
	}
	lines := strings.Split(strings.TrimSpace(logs.take()), "\n")
	if len(lines) != 1 {
		t.Fatalf("log lines %d, want one for three answers within a minute: %q", len(lines), lines)
	}
	for _, want := range []string{"level=WARN", "cluster=store-warnings-a", "path=/api/v1/query", "warnings=2", `first="No StoreAPIs matched for this query"`} {
		if !strings.Contains(lines[0], want) {
			t.Errorf("line %q lacks %s", lines[0], want)
		}
	}
	if strings.Contains(lines[0], "team-secret") {
		t.Errorf("the query reached the log: %q", lines[0])
	}

	warn = false
	if _, err := s.prometheusExternal(cluster.WithID(context.Background(), "store-warnings-b"), ext, "/api/v1/query?query=up"); err != nil {
		t.Fatal(err)
	}
	if got := logs.take(); got != "" {
		t.Errorf("an answer without warnings wrote %q", got)
	}
}

func TestLogStoreWarnings_OneLineAMinutePerClusterAndTheFirstCut(t *testing.T) {
	forgetStoreWarnings("store-warnings-c", "store-warnings-d")
	logs := captureLogs(t)
	t0 := time.Date(2026, 11, 27, 16, 0, 0, 0, time.UTC)
	long := strings.Repeat("é", 250)
	logStoreWarnings("store-warnings-c", "/api/v1/query_range?query=x", []string{long}, t0)
	logStoreWarnings("store-warnings-c", "/api/v1/query_range?query=x", []string{"again"}, t0.Add(59*time.Second))
	logStoreWarnings("store-warnings-d", "/api/v1/query", []string{"other cluster"}, t0.Add(59*time.Second))
	logStoreWarnings("store-warnings-c", "/api/v1/query", []string{"a minute later"}, t0.Add(61*time.Second))
	got := logs.take()
	if n := strings.Count(got, "\n"); n != 3 {
		t.Fatalf("%d lines, want 3: %s", n, got)
	}
	if !strings.Contains(got, strings.Repeat("é", 200)+"…") || strings.Contains(got, strings.Repeat("é", 201)) {
		t.Errorf("the first warning is not cut to 200 characters: %s", got)
	}
	for _, want := range []string{"path=/api/v1/query_range ", "other cluster", "a minute later"} {
		if !strings.Contains(got, want) {
			t.Errorf("log lacks %q: %s", want, got)
		}
	}
	if strings.Contains(got, "again") {
		t.Errorf("a second line within the minute: %s", got)
	}
}
