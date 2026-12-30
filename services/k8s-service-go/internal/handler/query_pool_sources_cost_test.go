package handler

import (
	"net/http/httptest"
	"testing"
)

func TestOnlyALogReadWithSourcesCountsMoreOfTheStoresAnswer(t *testing.T) {
	for target, want := range map[string]int64{
		"/api/v1/logsearch/query?q=%7Ba%3D%22b%22%7D":               queryPoolHeapPerStoreByte,
		"/api/v1/logsearch/query?q=%7Ba%3D%22b%22%7D&sources=false": queryPoolHeapPerStoreByte,
		"/api/v1/logsearch/query?q=%7Ba%3D%22b%22%7D&sources=true":  queryPoolHeapPerSourcesByte,
		"/api/v1/logsearch/logql?q=%7Ba%3D%22b%22%7D":               queryPoolHeapPerStoreByte,
		"/api/v1/logsearch/logql?q=%7Ba%3D%22b%22%7D&sources=1":     queryPoolHeapPerSourcesByte,
		"/api/v1/traces/trace?id=0bf92f3577&sources=true":           queryPoolHeapPerStoreByte,
	} {
		if got := poolHeapPerByte(httptest.NewRequest("GET", target, nil)); got != want {
			t.Errorf("%s: %d, want %d", target, got, want)
		}
	}
}
