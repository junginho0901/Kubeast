package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"testing"
	"time"
)

// One person's tabs asking the same range at the same moment cost the store about two reads (the one under way and one
// more for those who came during it), not one a tab.
func TestTheSamePersonsTabsAskingTheSameRangeReadTheStoreAtMostTwice(t *testing.T) {
	h, api := newPoolPromAPI(t)
	api.ranged = `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"pod":"a"},"values":[[1764140000,"1"],[1764140060,"2"]]}]}}`
	api.pause = 150 * time.Millisecond
	q := url.QueryEscape(`sum by (pod) (rate(container_cpu_usage_seconds_total[5m]))`)
	target := "/api/v1/prometheus/query_range?start=1764140000&end=1764140060&step=60&query=" + q

	const tabs = 8
	codes := make([]int, tabs)
	var wg sync.WaitGroup
	for i := 0; i < tabs; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			codes[i] = poolGet(h, (*Handler).PoolPrometheusQueryRange, target).Code
		}(i)
	}
	wg.Wait()
	for i, c := range codes {
		if c != http.StatusOK {
			t.Fatalf("tab %d: %d", i, c)
		}
	}
	api.mu.Lock()
	got := api.hits["query_range"]
	api.mu.Unlock()
	if got > 2 {
		t.Fatalf("%d tabs of one person reached the store %d times, want at most 2", tabs, got)
	}
}

// The tab whose read is the one under way leaving the screen fails no other tab of the person: they are answered by the
// read that goes on for them (the old singleflight gave them the leader's "context canceled").
func TestTheTabThatStartedASharedRangeReadLeavingFailsNoOtherTab(t *testing.T) {
	h, api := newPoolPromAPI(t)
	api.ranged = `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"pod":"a"},"values":[[1764140000,"1"],[1764140060,"2"]]}]}}`
	api.pause = 250 * time.Millisecond
	q := url.QueryEscape(`sum by (pod) (rate(container_cpu_usage_seconds_total[5m]))`)
	target := "/api/v1/prometheus/query_range?start=1764140000&end=1764140060&step=60&query=" + q

	lead := logSearchRequestAs(target, "c1", "", poolReader)
	leaderCtx, leave := context.WithCancel(lead.Context())
	defer leave()
	go h.PoolPrometheusQueryRange(httptest.NewRecorder(), lead.WithContext(leaderCtx))
	time.Sleep(60 * time.Millisecond)

	const others = 6
	codes := make([]int, others)
	var wg sync.WaitGroup
	for i := 0; i < others; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			codes[i] = poolGet(h, (*Handler).PoolPrometheusQueryRange, target).Code
		}(i)
	}
	time.Sleep(60 * time.Millisecond)
	leave()
	wg.Wait()
	for i, c := range codes {
		if c != http.StatusOK {
			t.Fatalf("tab %d: %d, the leader's leaving failed it", i, c)
		}
	}
}
