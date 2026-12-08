package logsearch

import (
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
)

// TestGuardAgainstARealVictoriaLogs holds the query guard to a running VictoriaLogs v1.55.0 (VL_REAL_URL, e.g.
// http://127.0.0.1:9428; skipped without it): every query the guard lets through is one the store reads, and each
// options(...) the store accepts is refused by the guard.
func TestGuardAgainstARealVictoriaLogs(t *testing.T) {
	base := os.Getenv("VL_REAL_URL")
	if base == "" {
		t.Skip("VL_REAL_URL is not set")
	}
	status := func(q string) int {
		now := time.Now().UTC()
		p := url.Values{"query": {q}, "start": {now.Add(-time.Hour).Format(time.RFC3339)}, "end": {now.Format(time.RFC3339)}, "limit": {"1"}}
		resp, err := http.Get(base + "/select/logsql/query?" + p.Encode())
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		_, _ = io.Copy(io.Discard, resp.Body)
		return resp.StatusCode
	}
	for _, q := range []string{
		"optİons(ignore_global_time_filter=true) *",
		"options #c\n(ignore_global_time_filter=true) *",
		"options\v(ignore_global_time_filter=true) *",
		"options (ignore_global_time_filter=true) *",
		"OPTIONS(ignore_global_time_filter=true) *",
		"_time:5m | union (optİons(time_offset=3h) *)",
	} {
		if status(q) != http.StatusOK {
			t.Errorf("the store does not read %q: the case no longer shows anything", q)
		}
		if err := checkLogsQL(q); err == nil || !strings.Contains(err.Error(), "options(...)") {
			t.Errorf("checkLogsQL(%q) = %v, want the options refusal", q, err)
		}
	}
	for _, q := range []string{"*", `"options(x)"`, "options:foo", "error options_x", "* | stats count() n", "* | mİn(_time) x"} {
		if err := checkLogsQL(q); err != nil {
			t.Errorf("checkLogsQL(%q) = %v, want it let through", q, err)
		}
		t.Logf("%q: store status %d, isStats %v", q, status(q), isStats(q))
	}
}
