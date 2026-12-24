package metrics

import (
	"bytes"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/prometheus/client_golang/prometheus"
)

type brokenCollector struct{}

func (brokenCollector) Describe(chan<- *prometheus.Desc) {}

func (brokenCollector) Collect(ch chan<- prometheus.Metric) {
	ch <- prometheus.NewInvalidMetric(prometheus.NewDesc("kubeast_broken", "always fails", nil, nil), errBroken{})
}

type errBroken struct{}

func (errBroken) Error() string { return "collector exploded" }

func TestHandler_OneFailingCollectorKeepsTheRest(t *testing.T) {
	m := New("partial")
	m.Registry.MustRegister(brokenCollector{})
	for i := 0; i < 2; i++ {
		w := httptest.NewRecorder()
		m.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/metrics", nil))
		if w.Code != http.StatusOK {
			t.Fatalf("scrape %d = %d, want 200 with the other collectors", i, w.Code)
		}
		body := w.Body.String()
		for _, want := range []string{"go_goroutines", "promhttp_metric_handler_errors_total"} {
			if !strings.Contains(body, want) {
				t.Fatalf("scrape %d lacks %q", i, want)
			}
		}
	}
}

// cutWriter takes limit bytes and then fails every write, as a scraper that hangs up part way.
type cutWriter struct {
	*httptest.ResponseRecorder
	limit int
}

func (c *cutWriter) Write(b []byte) (int, error) {
	if c.limit <= 0 {
		return 0, errors.New("broken pipe")
	}
	if len(b) > c.limit {
		n := c.limit
		c.limit = 0
		return n, errors.New("broken pipe")
	}
	c.limit -= len(b)
	return c.ResponseRecorder.Write(b)
}

func logged(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })
	return &buf
}

func TestHandler_AScrapeThatHangsUpLogsOneLine(t *testing.T) {
	buf := logged(t)
	m := New("cut")
	m.Handler().ServeHTTP(&cutWriter{ResponseRecorder: httptest.NewRecorder(), limit: 4096}, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	if len(lines) != 1 || !strings.Contains(lines[0], "scrape error") || !strings.Contains(lines[0], "errors=") {
		t.Fatalf("a cut scrape must log one summary line, got %d:\n%s", len(lines), buf.String())
	}
	if !strings.Contains(lines[0], "broken pipe") {
		t.Fatalf("the line names the first error: %s", lines[0])
	}
}

func TestHandler_AFailingCollectorLogsItsErrorOnce(t *testing.T) {
	buf := logged(t)
	m := New("one")
	m.Registry.MustRegister(brokenCollector{})
	w := httptest.NewRecorder()
	m.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	got := buf.String()
	if strings.Count(got, "scrape error") != 1 || !strings.Contains(got, "collector exploded") || !strings.Contains(got, "errors=1") {
		t.Fatalf("one failing collector is one line naming it:\n%s", got)
	}
	buf.Reset()
	m.Handler().ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if strings.Count(buf.String(), "scrape error") != 1 {
		t.Fatalf("the next scrape logs its own line, not the one before:\n%s", buf.String())
	}
}
