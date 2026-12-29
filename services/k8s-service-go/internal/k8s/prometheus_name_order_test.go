package k8s

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"
)

// A store of thousands of names, most of them one family: a cut list still shows the others, whatever the family and the
// wanted names are called.
func TestPrometheusMetricNamesOrdered_ACutListIsNotFilledByOneFamily(t *testing.T) {
	for _, c := range []struct{ family, first, second string }{
		{"apiserver", "payments_latency_seconds", "zoo_total"},
		{"code:recorded", "가게_orders_total", "up"},
	} {
		var names []string
		for i := range 4000 {
			names = append(names, fmt.Sprintf("%s_%04d", c.family, i))
		}
		names = append(names, c.first, c.second)
		raw, _ := json.Marshal(names)
		s := storeService(t, &fakeStore{paths: map[string]string{"/api/v1/label/__name__/values": string(raw)}}, "")
		got, total, _, _, err := s.PrometheusMetricNamesOrdered(context.Background(), "", nil, 20, 0, PromNameOrder{Spread: true})
		if err != nil || total != 4002 || len(got) != 20 {
			t.Fatal(total, len(got), err)
		}
		var listed []string
		for _, m := range got {
			listed = append(listed, m.Name)
		}
		if !slices.Contains(listed, c.first) || !slices.Contains(listed, c.second) {
			t.Errorf("%s: %v", c.family, listed)
		}
	}
}

// The names the series of a namespace have stand first, whatever was searched for, on whichever label the store keeps a
// namespace in.
func TestPrometheusMetricNamesOrdered_TheNamespacesNamesFirst(t *testing.T) {
	for _, c := range []struct{ label, namespace, held, pattern string }{
		{"namespace", "shop", "zz_checkout_total", ""},
		{"k8s_namespace_name", "billing", "zz_결제_seconds", "seconds"},
	} {
		t.Setenv("PROMETHEUS_NAMESPACE_LABEL", c.label)
		var names []string
		for i := range 300 {
			names = append(names, fmt.Sprintf("aa_%03d_seconds", i))
		}
		names = append(names, c.held)
		raw, _ := json.Marshal(names)
		held, _ := json.Marshal([]string{c.held})
		f := &fakeStore{paths: map[string]string{"/api/v1/label/__name__/values": string(raw)}}
		f.byMatch = map[string]string{"{" + c.label + `="` + c.namespace + `"}`: string(held)}
		s := storeService(t, f, "")
		got, _, _, inside, err := s.PrometheusMetricNamesOrdered(context.Background(), c.pattern, nil, 10, 0, PromNameOrder{Namespaces: []string{c.namespace}, Spread: true})
		if err != nil || len(got) != 10 || got[0].Name != c.held || inside != 1 || !strings.HasPrefix(got[1].Name, "aa_") {
			t.Errorf("%s: %d inside, %+v %v", c.label, inside, got, err)
		}
	}
}

// A namespace read that does not answer in time costs the order and nothing else.
func TestPrometheusMetricNamesOrdered_ASlowNamespaceReadCostsTheOrderAlone(t *testing.T) {
	was := promNameNamespaceTimeout
	promNameNamespaceTimeout = 100 * time.Millisecond
	t.Cleanup(func() { promNameNamespaceTimeout = was })
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("match[]") != "" {
			select {
			case <-release:
			case <-time.After(3 * time.Second):
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"success","data":["a_total","b_total"]}`))
	}))
	t.Cleanup(func() { close(release); srv.Close() })
	t.Setenv("PROMETHEUS_ENABLED", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	s := &Service{promQ: newPromQueryCache(0)}
	s.defaultBundle.Store(&clientBundle{prom: &promCache{}, promExt: &promExternal{baseURL: srv.URL}})
	began := time.Now()
	got, total, _, inside, err := s.PrometheusMetricNamesOrdered(context.Background(), "", nil, 10, 0, PromNameOrder{Namespaces: []string{"shop"}, Spread: true})
	if err != nil || total != 2 || len(got) != 2 || inside != -1 || time.Since(began) > time.Second {
		t.Errorf("%v %d %d %v %s", got, total, inside, err, time.Since(began))
	}
}

// Of the names found, those that hold what was written stand before those found by its shortened form.
func TestPrometheusMetricNamesOrdered_AsWrittenFirst(t *testing.T) {
	s := storeService(t, &fakeStore{paths: map[string]string{"/api/v1/label/__name__/values": `["a_ready_total","b_read_total","c_reads","d_ready"]`}}, "")
	got, _, _, _, err := s.PrometheusMetricNamesOrdered(context.Background(), "read", nil, 2, 0, PromNameOrder{Spread: true, Prefer: "ready"})
	if err != nil || len(got) != 2 || got[0].Name != "a_ready_total" || got[1].Name != "d_ready" {
		t.Errorf("%+v %v", got, err)
	}
}
