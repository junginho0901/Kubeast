package handler

import (
	"context"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// A store's PATCH keeps the scrape interval, and its audit row says what it was and is.
func TestPostgresStorePatchKeepsTheScrapeInterval(t *testing.T) {
	h, rows, _, id := labelNamesHandler(t)
	wantStatus(t, "set the address", patchClusterAs(h, id, `{"prometheus_url":"http://prom.example.com:9090"}`), 200)
	for _, c := range []struct{ body, want, before, after string }{
		{`{"scrape_interval":" 1m "}`, "1m", "", `"scrape_interval":"1m"`},
		{`{"scrape_interval":"2m"}`, "2m", `"scrape_interval":"1m"`, `"scrape_interval":"2m"`},
	} {
		wantStatus(t, c.body, patchStoreAs(h, id, "metrics", "default", c.body), 200)
		s, err := h.registry.GetStore(context.Background(), id, cluster.SignalMetrics, "default")
		if err != nil {
			t.Fatal(err)
		}
		if s.ScrapeInterval != c.want {
			t.Fatalf("%s: stored %q", c.body, s.ScrapeInterval)
		}
		row := rows.written[len(rows.written)-1]
		if got := string(row.Before); !strings.Contains(got, c.before) {
			t.Errorf("%s: audit before = %s", c.body, got)
		}
		if got := string(row.After); !strings.Contains(got, c.after) {
			t.Errorf("%s: audit after = %s", c.body, got)
		}
	}
}
