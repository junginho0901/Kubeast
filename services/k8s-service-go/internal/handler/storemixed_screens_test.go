package handler

import (
	"context"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/netdrops"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/nettraffic"
)

const mixedStore = "this store holds several clusters"

type mixedDrops struct{ *fakeDrops }

func (mixedDrops) PrometheusSharedWarning(context.Context) string { return mixedStore }

type mixedTraffic struct{ *fakeTraffic }

func (mixedTraffic) PrometheusSharedWarning(context.Context) string { return mixedStore }

type mixedBackendUsage struct{ *fakeBackendUsage }

func (mixedBackendUsage) PrometheusSharedWarning(context.Context) string { return mixedStore }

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

func TestNetworkDropsSayWhatTheStoreWarns(t *testing.T) {
	f := &fakeDrops{available: true, labels: dropsShape, workload: &netdrops.Workload{Kind: "Deployment", Name: "web"}}
	_, res := getDrops(&Handler{netdropsSrc: mixedDrops{f}}, "/api/v1/namespaces/flows-demo/networkdrops?kind=Deployment&name=web", flowReader)
	if !res.Available || !slices.Equal(res.Warnings, []string{mixedStore}) {
		t.Fatalf("%+v", res)
	}
	// without the drop metric nothing of the store was counted
	_, res = getDrops(&Handler{netdropsSrc: mixedDrops{&fakeDrops{available: true}}}, "/api/v1/namespaces/flows-demo/networkdrops", flowReader)
	if res.Warnings != nil {
		t.Fatalf("%v", res.Warnings)
	}
}

func TestNetworkTrafficSaysWhatTheStoreWarns(t *testing.T) {
	f := &fakeTraffic{available: true, labels: map[string][]string{nettraffic.TCPMetric: tcpShape, netdrops.Metric: dropsShape}}
	url := "/api/v1/networktraffic?namespaces=flows-demo&source=metrics"
	_, res := getTraffic(&Handler{netdropsSrc: mixedTraffic{f}, auditStore: &memAudit{}}, url, flowReader)
	if !res.Available || !slices.Equal(res.Warnings, []string{mixedStore}) {
		t.Fatalf("%+v", res)
	}
	_, res = getTraffic(&Handler{netdropsSrc: mixedTraffic{&fakeTraffic{available: true}}}, url, flowReader)
	if res.Warnings != nil {
		t.Fatalf("%v", res.Warnings)
	}
}

func TestServiceBackendUsageSaysWhatTheStoreWarns(t *testing.T) {
	w := httptest.NewRecorder()
	f := &fakeBackendUsage{available: true, pods: []string{"web-1"}}
	(&Handler{backendUsageSrc: mixedBackendUsage{f}}).ServiceBackendUsage(w, logSearchRequestAs("/api/v1/namespaces/shop/services/web/backend-usage", "self", "shop", clusterReader))
	if !strings.Contains(w.Body.String(), mixedStore) {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
}
