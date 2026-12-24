package logsearch

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestALogQLRangeLongerThanTheMaximumIsNotSent(t *testing.T) {
	sent := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		sent++
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"matrix","result":[]}}`))
	}))
	defer srv.Close()
	cfg := testConfig(srv.URL)
	// off, the default: the store decides
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	run := func(q string) error {
		_, err := s.Query(context.Background(), QueryRequest{Cluster: "self", Query: q, Start: time.Now().Add(-time.Hour), End: time.Now(), Limit: 10, Metric: true, Step: time.Minute})
		return err
	}
	if err := run(`count_over_time({a="b"}[30d])`); err != nil {
		t.Fatalf("with no limit set: %v", err)
	}
	cfg.MaxRangeSelector = 24 * time.Hour
	if s, err = New(cfg); err != nil {
		t.Fatal(err)
	}
	if err := run(`count_over_time({a="b"}[30d])`); err == nil || !strings.Contains(err.Error(), "features.logSearch.maxRangeSelector") {
		t.Errorf("the refusal does not name the setting: %v", err)
	}
	for _, q := range []string{
		`count_over_time({a="b"}[30d])`,
		`sum(rate({a="b"}[5m])) / sum(rate({a="b"} |= "x" [25h]))`,
		`count_over_time({a="b"}[ 1w ])`,
		`count_over_time({a="b"}[soon])`,
		`count_over_time({a="b"}[5m`,
	} {
		if err := run(q); !errors.Is(err, ErrInvalidLogQL) {
			t.Errorf("%s: %v", q, err)
		}
	}
	sent = 0
	for _, q := range []string{
		`count_over_time({a="b"}[24h])`,
		`count_over_time({a="b"} |= "[30d]" [1h30m]) # [30d]`,
		`{a="b"} |~ "[0-9]+" /* [30d] */`,
	} {
		if err := run(q); err != nil {
			t.Errorf("%s: %v", q, err)
		}
	}
	if sent != 3 {
		t.Fatalf("the store was sent %d requests", sent)
	}
}
