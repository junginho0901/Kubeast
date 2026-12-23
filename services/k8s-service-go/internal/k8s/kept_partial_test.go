package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// A name list made from part of the store's data says so to everyone the kept answer is given to.
func TestAKeptNameListStaysMarkedAsPartial(t *testing.T) {
	var asked atomic.Int32
	t.Setenv("PROMETHEUS_ENABLED", "")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		data := `["x"]`
		if strings.HasSuffix(r.URL.Path, "/metadata") {
			data = `{}`
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"success","isPartial":true,"data":` + data + `}`))
	}))
	t.Cleanup(srv.Close)
	s := &Service{promQ: newPromQueryCache(time.Minute)}
	s.defaultBundle.Store(&clientBundle{prom: &promCache{}, promExt: &promExternal{baseURL: srv.URL}})
	for name, read := range map[string]func(context.Context) error{
		"label names": func(ctx context.Context) error {
			_, err := s.PrometheusLabels(ctx, "", "", time.Hour, 200)
			return err
		},
		"label values": func(ctx context.Context) error {
			_, err := s.PrometheusLabels(ctx, "pod", "", time.Hour, 200)
			return err
		},
		"metric names": func(ctx context.Context) error {
			_, _, err := s.PrometheusMetricNames(ctx, "", 10)
			return err
		},
	} {
		var again int32
		withinOneSlot(t, &asked, func() {
			s.promQ.clear()
			for i, who := range []string{"a", "b"} {
				ctx, warnings := WithPartialNote(metricsReader(who))
				before := asked.Load()
				if err := read(ctx); err != nil {
					t.Fatal(err)
				}
				if len(warnings()) != 1 {
					t.Errorf("%s: read %d warns %v", name, i+1, warnings())
				}
				again = asked.Load() - before
			}
		})
		if again != 0 {
			t.Errorf("%s: the second read asked the store %d times, so it shows nothing of the kept answer", name, again)
		}
	}
}

// A Service read although its registration names a cluster value may hold other clusters' series.
func TestTheTSDBStatusOfAServiceWithAnUnappliedClusterValueIsNotGiven(t *testing.T) {
	forgetTSDB()
	t.Setenv("PROMETHEUS_ENABLED", "")
	s := &Service{promQ: newPromQueryCache(time.Minute)}
	s.defaultBundle.Store(&clientBundle{prom: &promCache{}, promSvc: &promServiceInfo{Namespace: "monitoring", Name: "prometheus", Port: 9, valueNotApplied: true}})
	status, shared, err := s.PrometheusTSDBStatus(metricsReader("a"))
	if err != nil || status != nil || !shared {
		t.Fatalf("status %v, shared %v, err %v; want nothing but shared", status, shared, err)
	}
}
