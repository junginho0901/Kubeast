package handler

import (
	"context"
	"slices"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
)

const mixedStore = "this store holds several clusters"

type mixedCalls struct{ *fakeCalls }

func (mixedCalls) PrometheusSharedWarning(context.Context) string { return mixedStore }

type mixedAnomalies struct{ *fakeAnomalies }

func (mixedAnomalies) PrometheusSharedWarning(context.Context) string { return mixedStore }

func TestResourceGraphCallsSayWhatTheStoreWarns(t *testing.T) {
	h := &Handler{netdropsSrc: mixedCalls{callsSource()}, cfg: config.Config{CallGraphEnabled: true}}
	res, err := h.resourceGraphCalls(logSearchRequestAs("/api/v1/namespaces/shop/resource-graph?include=calls", "self", "shop", flowReader), "shop", callsGraph, "")
	if err != nil || !slices.Equal(res.Warnings, []string{mixedStore}) {
		t.Fatalf("%v %v", res.Warnings, err)
	}
}

func TestAnomaliesSayWhatTheStoreWarns(t *testing.T) {
	f := &fakeAnomalies{prometheus: true}
	h := anomalyHandler(f, config.Config{})
	h.anomalySrc = mixedAnomalies{f}
	_, res := getAnomalies(h, "/api/v1/namespaces/shop/anomalies", flowReader)
	if !slices.Equal(res.Warnings, []string{mixedStore}) {
		t.Fatalf("%v", res.Warnings)
	}
	// with no Prometheus nothing of a store is read
	none := &fakeAnomalies{}
	h = anomalyHandler(none, config.Config{})
	h.anomalySrc = mixedAnomalies{none}
	if _, res = getAnomalies(h, "/api/v1/namespaces/shop/anomalies", flowReader); res.Warnings != nil {
		t.Fatalf("%v", res.Warnings)
	}
}
