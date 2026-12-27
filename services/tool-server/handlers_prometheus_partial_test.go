package main

import (
	"net/http"
	"strings"
	"testing"
)

// A store that answered only in part says so, and the names result does not call a missing name absent.
func TestPrometheusNamesResultsCarryTheStoreWarnings(t *testing.T) {
	const warning = "a part of the store did not answer"
	fakeK8sService(t, func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "/metrics") {
			return 200, `{"available":true,"total":0,"metrics":[],"warnings":["` + warning + `"]}`
		}
		return 200, `{"available":true,"names":[],"since":"1h0m0s","warnings":["` + warning + `"]}`
	})
	metrics, err := handlePrometheusMetrics(ctxFor("c1"), map[string]interface{}{"pattern": "nope"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	labels, err := handlePrometheusLabels(ctxFor("c1"), map[string]interface{}{"selector": "x"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	for _, out := range []string{metrics, labels} {
		m := decode(t, out)
		list, _ := m["warnings"].([]interface{})
		hint, _ := m["hint"].(string)
		if len(list) != 1 || list[0] != warning || !strings.Contains(hint, "may still exist") {
			t.Errorf("a partial answer: %s", out)
		}
	}
	fakeK8sService(t, func(r *http.Request) (int, string) { return 200, `{"available":true,"total":0,"metrics":[]}` })
	out, _ := handlePrometheusMetrics(ctxFor("c1"), map[string]interface{}{"pattern": "nope"}, bearer())
	if m := decode(t, out); m["warnings"] != nil || strings.Contains(m["hint"].(string), "may still exist") {
		t.Errorf("a whole answer: %s", out)
	}
}

// A query result carries what k8s-service warned about it.
func TestPrometheusQueryResultCarriesTheStoreWarnings(t *testing.T) {
	fakeK8sService(t, func(*http.Request) (int, string) {
		return 200, `{"available":true,"results":[],"warnings":["a part of the store did not answer"]}`
	})
	out, err := handlePrometheusQuery(ctxFor("c1"), map[string]interface{}{"promql": "up"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if list, _ := decode(t, out)["warnings"].([]interface{}); len(list) != 1 {
		t.Errorf("result: %s", out)
	}
}

// The warning stands in front of a long result, which the model reads from the start and only so far.
func TestPrometheusQueryWarningsSurviveACutResult(t *testing.T) {
	points := strings.TrimSuffix(strings.Repeat(`{"ts":1764140000,"value":1},`, 60), ",")
	series := strings.TrimSuffix(strings.Repeat(`{"metric":{"pod":"a-pod-name-long-enough"},"values":[`+points+`]},`, 10), ",")
	fakeK8sService(t, func(*http.Request) (int, string) {
		return 200, `{"available":true,"results":[` + series + `],"warnings":["a part of the store did not answer"]}`
	})
	out, err := handlePrometheusQuery(ctxFor("c1"), map[string]interface{}{"promql": "up", "since": "1h"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if len(out) <= 6000 || !strings.Contains(out[:6000], "a part of the store did not answer") {
		t.Errorf("%d chars: %.300s", len(out), out)
	}
}

// A claim whose usage was refused or not read is not explained as a driver or scrape gap.
func TestStorageSummarySaysUsageWasNotRead(t *testing.T) {
	for unread, want := range map[string]string{"refused": "may not read", "failed": "could not be read", "off": "no Prometheus is set up or found"} {
		fakeK8sService(t, func(r *http.Request) (int, string) {
			if strings.HasSuffix(r.URL.Path, "/pvcs") {
				return 200, `[{"namespace":"shop","name":"data","usage":null,"usage_unread":"` + unread + `"}]`
			}
			if strings.HasSuffix(r.URL.Path, "/pvs") {
				return 200, `[]`
			}
			return 200, `{}`
		})
		out, err := handleStorageSummary(ctxFor("c1"), map[string]interface{}{}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		if note := decode(t, out)["note"].(string); !strings.Contains(note, want) || strings.Contains(note, "driver reports none") {
			t.Errorf("%s: %s", unread, note)
		}
	}
}

// A trend that could not be read is said, so that no "fills in" is not taken for a volume that is not filling.
func TestStorageSummarySaysTheTrendWasNotRead(t *testing.T) {
	fakeK8sService(t, func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "/pvcs") {
			return 200, `[{"namespace":"shop","name":"data","usage":{"percent":50},"usage_trend_unread":true}]`
		}
		if strings.HasSuffix(r.URL.Path, "/pvs") {
			return 200, `[]`
		}
		return 200, `{}`
	})
	out, err := handleStorageSummary(ctxFor("c1"), map[string]interface{}{}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if note, _ := decode(t, out)["note"].(string); strings.Count(note, "growth trend could not be read") != 1 {
		t.Errorf("note: %s", out)
	}
}

// A claim whose usage the store refused is not explained as a driver or scrape gap.
func TestStorageSummarySaysWhyUsageWasRefused(t *testing.T) {
	fakeK8sService(t, func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "/pvcs") {
			return 200, `[{"namespace":"shop","name":"data","usage":null,"usage_blocked":true}]`
		}
		if strings.HasSuffix(r.URL.Path, "/pvs") {
			return 200, `[]`
		}
		return 200, `{}`
	})
	out, err := handleStorageSummary(ctxFor("c1"), map[string]interface{}{}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	// the same answer comes for a shared store with no value for the cluster, refused to everyone
	if note, _ := decode(t, out)["note"].(string); !strings.Contains(note, "until an admin fixes this cluster's registration") || strings.Contains(note, "limited to namespaces") {
		t.Errorf("note: %s", out)
	}
}

// The refusal of a Service store with a value reads as a conflict an admin clears, not as a plain failure.
func TestTheServiceValueRefusalIsAConflict(t *testing.T) {
	out, ok, err := featureFailure("prometheus", "alt", http.StatusConflict,
		[]byte(`{"detail":"this metrics store is a Service with a cluster value or a tenant, which queries do not apply"}`))
	if !ok || err != nil || decode(t, out)["status"] != "conflict" {
		t.Errorf("%v %v %s", ok, err, out)
	}
}
