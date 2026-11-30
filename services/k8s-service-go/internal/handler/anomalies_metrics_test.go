package handler

import (
	"maps"
	"net/http"
	"testing"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/anomaly"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
)

// checkCounts reads kubeast_anomaly_checks_total as the service's registry serves it, by "<check>/<outcome>".
func checkCounts(t *testing.T) map[string]float64 {
	t.Helper()
	reg := prometheus.NewRegistry()
	reg.MustRegister(anomaly.CheckCollectors()...)
	families, err := reg.Gather()
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]float64{}
	for _, f := range families {
		for _, s := range f.GetMetric() {
			labels := map[string]string{}
			for _, l := range s.GetLabel() {
				labels[l.GetName()] = l.GetValue()
			}
			got[labels["check"]+"/"+labels["outcome"]] = s.GetCounter().GetValue()
		}
	}
	return got
}

func countedSince(t *testing.T, before map[string]float64) map[string]float64 {
	t.Helper()
	added := map[string]float64{}
	for k, v := range checkCounts(t) {
		if d := v - before[k]; d != 0 {
			added[k] = d
		}
	}
	return added
}

func TestAnomaliesCountEachCheckOnceAndNothingForACachedAnswerOrWhileOff(t *testing.T) {
	before := checkCounts(t)
	getAnomalies(&Handler{anomalySrc: &fakeAnomalies{prometheus: true}}, "/api/v1/namespaces/shop/anomalies", flowReader)
	getAnomalies(anomalyHandler(&fakeAnomalies{}, config.Config{}), "/api/v1/namespaces/shop/anomalies?start=nope", flowReader)
	if added := countedSince(t, before); len(added) != 0 {
		t.Fatalf("counted while off or for a refused window: %v", added)
	}

	h := anomalyHandler(&fakeAnomalies{prometheus: true}, config.Config{})
	w, res := getAnomalies(h, "/api/v1/namespaces/shop/anomalies", flowReader)
	if w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	want := map[string]float64{}
	for _, f := range res.Findings {
		want[f.Check+"/"+anomaly.VerdictAnomalous] = 1
	}
	for _, c := range res.Normal {
		want[c+"/"+anomaly.VerdictNormal] = 1
	}
	for _, n := range res.NotRun {
		want[n.Check+"/"+anomaly.VerdictNotRun] = 1
	}
	added := countedSince(t, before)
	if len(added) != len(anomaly.Checks) || !maps.Equal(added, want) {
		t.Fatalf("counted %v, the answer gives %v", added, want)
	}

	if w, _ := getAnomalies(h, "/api/v1/namespaces/shop/anomalies", flowReader); w.Code != http.StatusOK {
		t.Fatalf("asked again: %d", w.Code)
	}
	if again := countedSince(t, before); !maps.Equal(again, want) {
		t.Fatalf("the answer kept from a moment ago counted again: %v", again)
	}
}
