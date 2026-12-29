package k8s

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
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
