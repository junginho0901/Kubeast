package handler

import (
	"bufio"
	"encoding/json"
	"fmt"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"net/url"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

const (
	streamProxy        = "/api/v1/namespaces/monitoring/services/prometheus:9090/proxy/api/v1/query_range"
	streamProxyInstant = "/api/v1/namespaces/monitoring/services/prometheus:9090/proxy/api/v1/query"
)

// streamStoreReads counts the reads the synthetic stores have answered, so a test can tell reads that were made apart
// from reads that were one.
var streamStoreReads atomic.Int64

// streamStore is an API server whose Prometheus answers a range query with n series of points samples, written as they
// are made, in an order of the labels that is not the order of their names.
func streamStore(t *testing.T, n, points int) *Handler {
	return streamStoreAt(t, n, points, streamProxy)
}

// streamStoreAt is streamStore answering the API path path (the instant query's too, with a matrix: a range vector).
func streamStoreAt(t *testing.T, n, points int, path string) *Handler {
	t.Helper()
	t.Setenv("PROMETHEUS_ENABLED", "true")
	t.Setenv("PROMETHEUS_SERVICE", "monitoring/prometheus:9090")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	var sb strings.Builder
	sb.WriteString(`"values":[`)
	for i := 0; i < points; i++ {
		if i > 0 {
			sb.WriteByte(',')
		}
		sb.WriteString("[" + strconv.Itoa(1764140000+15*i) + `,"` + strconv.Itoa(i*37) + `.5"]`)
	}
	sb.WriteString("]}")
	values := sb.String()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == path {
			streamStoreReads.Add(1)
		}
		if r.URL.Path != path {
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		bw := bufio.NewWriterSize(w, 64<<10)
		_, _ = bw.WriteString(`{"status":"success","data":{"resultType":"matrix","result":[`)
		for i := 0; i < n; i++ {
			if i > 0 {
				_ = bw.WriteByte(',')
			}
			_, _ = bw.WriteString(`{"metric":{"__name__":"container_network_receive_bytes_total","namespace":"ns-`)
			_, _ = bw.WriteString(strconv.Itoa(i % 97))
			_, _ = bw.WriteString(`","pod":"pod-`)
			_, _ = bw.WriteString(strconv.Itoa(1000000 + (i*7919)%n))
			_, _ = bw.WriteString(`","interface":"eth0","id":"/kubepods/burstable/pod0000-0000"},`)
			_, _ = bw.WriteString(values)
		}
		_, _ = bw.WriteString(`],"stats":{"samples":{"totalQueryableSamples":` + strconv.Itoa(n*points) + `}}}}`)
		_ = bw.Flush()
	}))
	t.Cleanup(api.Close)
	return metricsHandler(t, api.URL)
}

type streamAnswer struct {
	Results []struct {
		Metric map[string]string `json:"metric"`
		Points []struct{ T, V float64 }
	} `json:"results"`
	More    *int   `json:"more"`
	Samples *int64 `json:"samples"`
}

// allocated runs read and says what it allocated, with the server of the synthetic store in the same process.
func allocated(read func()) uint64 {
	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	read()
	runtime.ReadMemStats(&after)
	return after.TotalAlloc - before.TotalAlloc
}

// measure reads one full range of a store and says what it allocated.
func measure(t *testing.T, h *Handler, query string) (streamAnswer, uint64) {
	t.Helper()
	var w *httptest.ResponseRecorder
	total := allocated(func() {
		w = poolGet(h, (*Handler).PoolPrometheusQueryRange, "/x?start=1764140000&end=1764143600&step=15&query="+url.QueryEscape(query))
	})
	if w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	var a streamAnswer
	if err := json.Unmarshal(w.Body.Bytes(), &a); err != nil {
		t.Fatal(err)
	}
	return a, total
}

// A full range of 7 495 series of 241 points (what a dashboard's panel reads of the demo's cluster) allocates under 64
// MiB (the old read allocated about 815 MiB for it and was killed by a 512 MiB limit at about 4 500), and answers 200
// series and 7 295 more whatever the series the store has.
func TestThePoolReadsARangeOfThousandsOfSeriesInBoundedMemory(t *testing.T) {
	if testing.Short() {
		t.Skip("allocates tens of MiB")
	}
	for _, n := range []int{4482, 7495, 20000} {
		h := streamStore(t, n, 241)
		a, total := measure(t, h, "up")
		t.Logf("%d series: %d MiB allocated", n, total>>20)
		if len(a.Results) != 200 || a.More == nil || *a.More != n-200 {
			t.Fatalf("%d series: %d kept, more %v", n, len(a.Results), a.More)
		}
		if a.Samples == nil || *a.Samples != int64(n*241) {
			t.Fatalf("%d series: samples %v", n, a.Samples)
		}
		if len(a.Results[0].Points) != 241 {
			t.Fatalf("%d points in a series", len(a.Results[0].Points))
		}
		if n == 7495 && total > 64<<20 {
			t.Errorf("7 495 series allocated %d MiB, over 64", total>>20)
		}
	}
}

// A range vector of an instant query (x[2d]) is held as typed samples as a range is: 200 series of 2 000 samples
// allocate under 64 MiB (as maps they took 104), and the answer is {"t","v"} points with a value that is not
// finite left out.
func TestThePoolsInstantRangeVectorIsHeldAsTypedSamples(t *testing.T) {
	if testing.Short() {
		t.Skip("allocates tens of MiB")
	}
	h := streamStoreAt(t, 200, 1000, streamProxyInstant)
	var w *httptest.ResponseRecorder
	total := allocated(func() { w = poolGet(h, (*Handler).PoolPrometheusQuery, "/x?query=x%5B2d%5D&time=1764140000") })
	t.Logf("200 series of 1 000 samples: %d MiB allocated", total>>20)
	if w.Code != http.StatusOK || total > 64<<20 {
		t.Fatalf("%d, %d MiB allocated: %.200s", w.Code, total>>20, w.Body.String())
	}
	var a streamAnswer
	if err := json.Unmarshal(w.Body.Bytes(), &a); err != nil || len(a.Results) != 200 || len(a.Results[0].Points) != 1000 {
		t.Fatalf("%v, %d series", err, len(a.Results))
	}
	// the points' JSON as the answer has always written them
	api := newPoolPromAPI
	h2, store := api(t)
	store.instant = `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"a":"b"},"values":[[1764140000,"1.5"],[1764140015,"NaN"],[1764140030,"+Inf"],[1764140045,"2"]]}]}}`
	for _, target := range []string{"/x?query=y1&time=1764140000", "/x?query=y2"} {
		got := poolGet(h2, (*Handler).PoolPrometheusQuery, target).Body.String()
		want := `{"available":true,"results":[{"metric":{"a":"b"},"points":[{"t":1764140000,"v":1.5},{"t":1764140045,"v":2}]`
		if !strings.Contains(got, want) {
			t.Errorf("%s: %s", target, got)
		}
		if strings.Contains(got, `"value"`) && target == "/x?query=y1&time=1764140000" {
			t.Errorf("%s holds a value: %s", target, got)
		}
	}
}

// The same range vector asked with no time (queryResultItems, the store's now) is held as typed samples too: 200 series
// of 2 000 samples allocate under 128 MiB, as the read with a time does; written as maps per sample they took over 100.
func TestThePoolsInstantRangeVectorWithNoTimeIsHeldAsTypedSamples(t *testing.T) {
	if testing.Short() {
		t.Skip("allocates tens of MiB")
	}
	h := streamStoreAt(t, 200, 2000, streamProxyInstant)
	var w *httptest.ResponseRecorder
	total := allocated(func() { w = poolGet(h, (*Handler).PoolPrometheusQuery, "/x?query=notime%5B2d%5D") })
	t.Logf("no time, 200 series of 2 000 samples: %d MiB allocated", total>>20)
	var a streamAnswer
	if err := json.Unmarshal(w.Body.Bytes(), &a); w.Code != http.StatusOK || err != nil || len(a.Results) != 200 || len(a.Results[0].Points) != 2000 {
		t.Fatalf("%d, %v, %d series: %.200s", w.Code, err, len(a.Results), w.Body.String())
	}
	if total > 128<<20 {
		t.Errorf("allocated %d MiB, over 128 (typed samples took 91, maps 259)", total>>20)
	}
}

// A series of 2 100 000 samples (a year of 15 s steps in an instant query's range vector) is refused with a 422 and
// takes under 160 MiB to refuse, a bound by the bytes of one element of the result and the samples a read holds, not by
// the series (read whole it took 394 MiB); three at once take under 3 times as much.
func TestThePoolRefusesOneHugeSeriesInBoundedMemory(t *testing.T) {
	if testing.Short() {
		t.Skip("allocates tens of MiB")
	}
	h := streamStoreAt(t, 1, 2100000, streamProxyInstant)
	var w *httptest.ResponseRecorder
	total := allocated(func() { w = poolGet(h, (*Handler).PoolPrometheusQuery, "/x?query=x%5B365d%5D&time=1764140000") })
	t.Logf("1 series of 2 100 000 samples: %d MiB allocated", total>>20)
	if w.Code != http.StatusUnprocessableEntity || !strings.Contains(w.Body.String(), "500,000 samples") || total > 160<<20 {
		t.Fatalf("%d, %d MiB allocated: %.200s", w.Code, total>>20, w.Body.String())
	}
	// three different queries, so the store is asked three times and each answer is read on its own
	var ws [3]*httptest.ResponseRecorder
	readsBefore := streamStoreReads.Load()
	total = allocated(func() {
		var wg sync.WaitGroup
		for i := range ws {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				ws[i] = poolGet(h, (*Handler).PoolPrometheusQuery, "/x?query=x"+strconv.Itoa(i)+"%5B365d%5D&time=1764140000")
			}(i)
		}
		wg.Wait()
	})
	t.Logf("3 at once: %d MiB allocated", total>>20)
	if reads := streamStoreReads.Load() - readsBefore; reads != 3 {
		t.Errorf("the store answered %d reads for three different queries, want 3", reads)
	}
	for i, w := range ws {
		if w.Code != http.StatusUnprocessableEntity {
			t.Errorf("%d: %d %.200s", i, w.Code, w.Body.String())
		}
	}
	if total > 3*160<<20 {
		t.Errorf("3 at once allocated %d MiB", total>>20)
	}
}

// An answer that would hold more than 500 000 samples is refused with a 422 saying so (as maps and typed values alike it
// would take the pool past its memory); the queries the 0.9.0 screens make (200×1 441, 174×1 441, 200×1 251) are
// answered, and so is 200 series of 1 000.
func TestThePoolRefusesAnAnswerOfMoreThanHalfAMillionSamples(t *testing.T) {
	if testing.Short() {
		t.Skip("allocates tens of MiB")
	}
	for _, c := range []struct {
		name    string
		path    string
		serve   func(*Handler, http.ResponseWriter, *http.Request)
		target  string
		n, p    int
		want    int
		message string
	}{
		{"range 200×11 001", streamProxy, (*Handler).PoolPrometheusQueryRange, "/x?start=1764140000&end=1764305000&step=15&query=r1", 200, 11001, http.StatusUnprocessableEntity, "500,000 samples"},
		{"range 200×2 501", streamProxy, (*Handler).PoolPrometheusQueryRange, "/x?start=1764140000&end=1764177500&step=15&query=r4", 200, 2501, http.StatusUnprocessableEntity, "500,000 samples"},
		{"range 200×1 000", streamProxy, (*Handler).PoolPrometheusQueryRange, "/x?start=1764140000&end=1764155000&step=15&query=r2", 200, 1000, http.StatusOK, ""},
		{"range 200×1 441 (a 6 hour dashboard at a 15 s step)", streamProxy, (*Handler).PoolPrometheusQueryRange, "/x?start=1764140000&end=1764161600&step=15&query=r5", 200, 1441, http.StatusOK, ""},
		{"range 174×1 441 (174 series, the same range)", streamProxy, (*Handler).PoolPrometheusQueryRange, "/x?start=1764140000&end=1764161600&step=15&query=r6", 174, 1441, http.StatusOK, ""},
		{"range 200×1 251 (a panel of about 1 234 px)", streamProxy, (*Handler).PoolPrometheusQueryRange, "/x?start=1764140000&end=1764158750&step=15&query=r7", 200, 1251, http.StatusOK, ""},
		{"instant 200×10 000", streamProxyInstant, (*Handler).PoolPrometheusQuery, "/x?query=i1&time=1764140000", 200, 10000, http.StatusUnprocessableEntity, "500,000 samples"},
		{"range, 7 495 series of 241 (what is dropped does not count)", streamProxy, (*Handler).PoolPrometheusQueryRange, "/x?start=1764140000&end=1764143600&step=15&query=r3", 7495, 241, http.StatusOK, ""},
	} {
		h := streamStoreAt(t, c.n, c.p, c.path)
		w := poolGet(h, c.serve, c.target)
		if w.Code != c.want || (c.message != "" && !strings.Contains(w.Body.String(), c.message)) {
			t.Errorf("%s: %d %.200s", c.name, w.Code, w.Body.String())
		}
	}
}

// A store's warnings reach the pool's answer (at most five, each cut to 300 letters), the same again from the cache;
// an answer without them has no warnings key.
func TestThePoolsAnswerCarriesTheStoresWarnings(t *testing.T) {
	h, api := newPoolPromAPI(t)
	long := strings.Repeat("w", 400)
	api.ranged = `{"status":"success","warnings":["a","b","c","d","e","f","` + long + `"],"data":{"resultType":"matrix","result":[{"metric":{"pod":"x"},"values":[[1764140000,"1"]]}]}}`
	for i := 0; i < 2; i++ {
		w := poolGet(h, (*Handler).PoolPrometheusQueryRange, "/x?start=1764140000&end=1764140000&step=1&query=warned")
		var got struct{ Warnings []string }
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || w.Code != 200 || len(got.Warnings) != 5 || got.Warnings[4] != "e" {
			t.Fatalf("read %d: %d %v %s", i, w.Code, err, w.Body.String())
		}
	}
	api.ranged = `{"status":"success","warnings":["` + long + `"],"data":{"resultType":"matrix","result":[]}}`
	w := poolGet(h, (*Handler).PoolPrometheusQueryRange, "/x?start=1764140000&end=1764140000&step=1&query=long")
	var got struct{ Warnings []string }
	_ = json.Unmarshal(w.Body.Bytes(), &got)
	if len(got.Warnings) != 1 || len([]rune(got.Warnings[0])) != 301 {
		t.Fatalf("a long warning: %s", w.Body.String())
	}
	api.ranged = `{"status":"success","data":{"resultType":"matrix","result":[]}}`
	w = poolGet(h, (*Handler).PoolPrometheusQueryRange, "/x?start=1764140000&end=1764140000&step=1&query=clean")
	if w.Code != 200 || strings.Contains(w.Body.String(), "warnings") {
		t.Fatalf("no warnings: %d %s", w.Code, w.Body.String())
	}
	api.instant = `{"status":"success","warnings":["part"],"data":{"resultType":"vector","result":[{"metric":{"pod":"x"},"value":[1764140000,"1"]}]}}`
	for _, target := range []string{"/x?query=now", "/x?query=at&time=1764140000"} {
		w = poolGet(h, (*Handler).PoolPrometheusQuery, target)
		if w.Code != 200 || !strings.Contains(w.Body.String(), `"warnings":["part"]`) {
			t.Fatalf("instant %s: %d %s", target, w.Code, w.Body.String())
		}
	}
}

// A read that got no room is a 503 that says when to ask again, also for those who waited on another's read.
func TestARefusedReadRoomIsBusy(t *testing.T) {
	w := httptest.NewRecorder()
	(&Handler{}).handleError(w, fmt.Errorf("read: %w", k8s.ErrReadRoom))
	if w.Code != http.StatusServiceUnavailable || w.Header().Get("Retry-After") != retryAfterBusy {
		t.Fatalf("%d, Retry-After %q", w.Code, w.Header().Get("Retry-After"))
	}
}

// The 200 an answer keeps, and their order, are those the console's cut made when it read the whole answer: the first
// 200 by labels (all in the order they came, up to 200), the same for random answers of up to 500 series whose labels
// come in any order and repeat.
func TestThePoolsStreamedCutKeepsWhatTheWholeAnswersCutKept(t *testing.T) {
	h, api := newPoolPromAPI(t)
	rng := rand.New(rand.NewSource(20261210))
	names := []string{"pod", "namespace", "container", "job", "a_b", "__name__"}
	for round := 0; round < 40; round++ {
		n := rng.Intn(501)
		if round < 4 {
			n = []int{0, 200, 201, 500}[round]
		}
		items := make([]map[string]interface{}, n)
		parts := make([]string, n)
		for i := range items {
			labels := map[string]interface{}{}
			for _, name := range names {
				if rng.Intn(3) == 0 {
					labels[name] = strconv.Itoa(rng.Intn(40))
				}
			}
			items[i] = map[string]interface{}{"metric": labels, "idx": i}
			b, _ := json.Marshal(labels)
			// values written before metric in some rows, the object's own order being no rule
			if rng.Intn(2) == 0 {
				parts[i] = `{"values":[[1764140000,"` + strconv.Itoa(i) + `"]],"metric":` + string(b) + `}`
			} else {
				parts[i] = `{"metric":` + string(b) + `,"values":[[1764140000,"` + strconv.Itoa(i) + `"]]}`
			}
		}
		api.ranged = `{"status":"success","data":{"resultType":"matrix","result":[` + strings.Join(parts, ",") + `]}}`
		want := cutSeriesOracle(items)
		w := poolGet(h, (*Handler).PoolPrometheusQueryRange, fmt.Sprintf("/x?start=1764140000&end=1764140000&step=1&query=q%d", round))
		var got struct {
			Results []struct {
				Metric map[string]interface{}
				Points []struct{ T, V float64 }
			}
			More *int
		}
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || w.Code != 200 {
			t.Fatalf("round %d: %d %v %s", round, w.Code, err, w.Body.String())
		}
		wantItems := want["results"].([]map[string]interface{})
		if len(got.Results) != len(wantItems) {
			t.Fatalf("round %d (%d series): %d kept, want %d", round, n, len(got.Results), len(wantItems))
		}
		wantMore, hasMore := want["more"].(int)
		if hasMore != (got.More != nil) || (hasMore && wantMore != *got.More) {
			t.Fatalf("round %d: more %v, want %v", round, got.More, want["more"])
		}
		for i, item := range wantItems {
			wb, _ := json.Marshal(item["metric"])
			gb, _ := json.Marshal(got.Results[i].Metric)
			if string(wb) != string(gb) {
				t.Fatalf("round %d series %d: %s, want %s", round, i, gb, wb)
			}
			if len(got.Results[i].Points) != 1 || int(got.Results[i].Points[0].V) != item["idx"].(int) {
				t.Fatalf("round %d series %d: points %v, want the one that came %d-th", round, i, got.Results[i].Points, item["idx"])
			}
		}
	}
}
