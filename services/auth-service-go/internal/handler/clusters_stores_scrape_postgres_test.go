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

// The interval goes with the address on the cluster's form; its audit row keeps the value that was taken off.
func TestPostgresClusterPatchAuditsTheClearedScrapeInterval(t *testing.T) {
	h, rows, _, id := labelNamesHandler(t)
	wantStatus(t, "set the address", patchClusterAs(h, id, `{"prometheus_url":"http://prom.example.com:9090"}`), 200)
	wantStatus(t, "set the interval", patchStoreAs(h, id, "metrics", "default", `{"scrape_interval":"1m"}`), 200)
	const cleared = `"scrape_interval_cleared":"1m"`
	wantStatus(t, "another field", patchClusterAs(h, id, `{"prometheus_url":"http://prom.example.com:9090"}`), 200)
	if got := string(rows.written[len(rows.written)-1].After); strings.Contains(got, "scrape_interval_cleared") {
		t.Errorf("the same address: audit after = %s", got)
	}
	wantStatus(t, "move", patchClusterAs(h, id, `{"prometheus_url":"https://prom.example.com:9090"}`), 200)
	if got := string(rows.written[len(rows.written)-1].After); !strings.Contains(got, cleared) {
		t.Errorf("a new address: audit after = %s", got)
	}
}
