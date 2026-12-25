package k8s

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// countedRoom marks a read as one whose caller holds room for its answer.
type countedRoom struct{ ReadRoom }

// An answer of the Prometheus Service through the API server's proxy is read to 32 MiB at most, by each of the reads
// that take it whole; one just under it is read as before.
func TestPrometheusProxyAnswerIsBounded(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	var size, sent atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		head, tail := `{"status":"success","data":{"resultType":"vector","result":[]`, `}}`
		n, _ := io.WriteString(w, head)
		sent.Add(int64(n))
		pad := strings.Repeat(" ", 1<<20)
		for left := size.Load(); left > 0; left -= int64(len(pad)) {
			chunk := pad
			if left < int64(len(chunk)) {
				chunk = chunk[:left]
			}
			n, err := io.WriteString(w, chunk)
			sent.Add(int64(n))
			if err != nil {
				return
			}
		}
		_, _ = io.WriteString(w, tail)
	}))
	defer srv.Close()
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	info := &promServiceInfo{Namespace: "monitoring", Name: "prometheus", Port: 9}
	s := &Service{promQ: newPromQueryCache(0)}
	s.defaultBundle.Store(&clientBundle{clientset: cs, prom: &promCache{}, promSvc: info})
	source := &promSource{proxy: info, configured: true}
	ctx := context.Background()
	for _, read := range []struct {
		name string
		do   func() error
	}{
		{"explore", func() error { _, err := s.promReadData(ctx, source, "/api/v1/rules"); return err }},
		{"explore, counted", func() error {
			_, err := s.promReadData(WithReadRoom(ctx, countedRoom{}), source, "/api/v1/rules")
			return err
		}},
		{"query", func() error {
			_, err := s.prometheusViaProxyRead(ctx, info, "/api/v1/query?query=up", false)
			return err
		}},
	} {
		size.Store(31 << 20)
		if err := read.do(); err != nil {
			t.Errorf("%s: an answer under the cap: %.300v", read.name, err)
		}
		size.Store(100 << 20)
		sent.Store(0)
		err := read.do()
		if !errors.Is(err, errPromAnswerTooLarge) || !errors.Is(err, ErrPrometheusUpstream) {
			t.Errorf("%s: an answer past the cap: %.300v", read.name, err)
		}
		// only a query has a range to take shorter
		if want := read.name == "query"; err != nil && strings.Contains(err.Error(), "shorter range") != want {
			t.Errorf("%s: the advice: %v, want %v", read.name, err, want)
		}
		// past the cap the server has sent only what the sockets' buffers hold
		if got := sent.Load(); got > 40<<20 {
			t.Errorf("%s: the server sent %d MiB", read.name, got>>20)
		}
	}
	// exemplars take more of the heap a byte, and are read to less
	size.Store(17 << 20)
	if _, err := s.promReadData(ctx, source, "/api/v1/query_exemplars?query=up"); !errors.Is(err, errPromAnswerTooLarge) {
		t.Errorf("exemplars past their cap: %.300v", err)
	}
	size.Store(15 << 20)
	if _, err := s.promReadData(ctx, source, "/api/v1/query_exemplars?query=up"); err != nil {
		t.Errorf("exemplars under their cap: %.300v", err)
	}
}

// A targets answer past the read's cap gives the targets `up` knows, through the API server's proxy and from a store by
// its URL.
func TestPrometheusTargetsPastTheCapReadUp(t *testing.T) {
	big := strings.Repeat(" ", 33<<20)
	handle := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/api/v1/targets") {
			_, _ = io.WriteString(w, `{"status":"success","data":{"activeTargets":[]`+big+`}}`)
			return
		}
		_, _ = io.WriteString(w, `{"status":"success","data":{"resultType":"vector","result":[{"metric":{"job":"kubelet","instance":"n1:10250"},"value":[1764140000,"1"]}]}}`)
	}
	check := func(name string, s *Service) {
		targets, source, err := s.PrometheusTargets(context.Background())
		if err != nil || source != "up_metric" || len(targets) != 1 || targets[0].Health != "up" {
			t.Errorf("%s: %d targets from %q, %.300v", name, len(targets), source, err)
		}
	}
	t.Setenv("PROMETHEUS_ENABLED", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	srv := httptest.NewServer(http.HandlerFunc(handle))
	defer srv.Close()
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	proxied := &Service{promQ: newPromQueryCache(0)}
	proxied.defaultBundle.Store(&clientBundle{clientset: cs, prom: &promCache{}, promSvc: &promServiceInfo{Namespace: "monitoring", Name: "prometheus", Port: 9}})
	check("proxy", proxied)
	byURL := &Service{promQ: newPromQueryCache(0)}
	byURL.defaultBundle.Store(&clientBundle{prom: &promCache{}, promExt: &promExternal{baseURL: srv.URL}})
	check("url", byURL)
}
