package handler

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/streamcap"
)

// The last review of the log fixes (12-20): a read that breaks is not the program's end, a pod followed is not followed a
// second time, a quiet pod cut keeps the period the person chose, what a merged log keeps of the lines it sent is small,
// a pod that crashes and comes back is followed again, and a pod that cannot be read is not asked every few seconds.

func frameTexts(frames []sseFrame) []string {
	var out []string
	for _, f := range frames {
		if f.event == "" && f.data != "" {
			out = append(out, f.data[strings.LastIndex(f.data, " ")+1:])
		}
	}
	return out
}

// Y-1: the connection to the API server breaks in the middle of a followed log and the program runs: no finish.
func TestABrokenReadWithTheProgramRunningIsNotTheEnd(t *testing.T) {
	var version atomic.Int32
	h, _ := liveHandler(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/log") {
			_, _ = w.Write([]byte("2026-12-19T10:00:01.000000000Z one\n2026-12-19T10:00:02.000000000Z two\n"))
			w.(http.Flusher).Flush()
			time.Sleep(200 * time.Millisecond)
			panic(http.ErrAbortHandler) // the connection is cut, as by an API server that goes away
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, podState(stateRunning))
	}, &version)
	h.streamCaps = streamcap.New(0, 5)
	srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) {
		h.PodLogsSSE(w, asAccount(r, "apps", "resource.pod.read"))
	})
	t.Parallel() // it waits for seconds; after NewService, which sets what the process has one of
	frames, stop := mergedFrames(t, srv, "container=app", 99, 5*time.Second)
	defer stop()
	for _, f := range frames {
		if f.event == "finish" || f.event == "error" {
			t.Fatalf("%q sent though the container runs: %+v", f.event, frames)
		}
	}
	if got := strings.Join(frameTexts(frames), ","); got != "one,two" {
		t.Fatalf("lines %s, want one,two", got)
	}
}

// Y-1: a line over 1 MiB is the one read error that is the log's own end, said with its reason.
func TestALineOverAMebibyteEndsTheLogWithItsReason(t *testing.T) {
	var version atomic.Int32
	h, _ := liveHandler(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/log") {
			_, _ = w.Write([]byte("2026-12-19T10:00:01.000000000Z " + strings.Repeat("x", 1100000) + "\n"))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, podState(stateRunning))
	}, &version)
	h.streamCaps = streamcap.New(0, 5)
	srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) {
		h.PodLogsSSE(w, asAccount(r, "apps", "resource.pod.read"))
	})
	frames, stop := mergedFrames(t, srv, "container=app", 2, 5*time.Second)
	defer stop()
	var told string
	var finished bool
	for _, f := range frames {
		if f.event == "error" {
			told = f.data
		}
		if f.event == "finish" {
			finished = true
		}
	}
	if !finished || !strings.Contains(told, "1 MiB") {
		t.Fatalf("frames %+v, want the reason and the finish", frames)
	}
}

// Y-1 (merged): a read that breaks with the program running is read again, not ended.
func TestAMergedLogReadsAgainAPodWhoseReadBroke(t *testing.T) {
	var state atomic.Value
	state.Store(stateRunning)
	api := &reviewAPI{hits: map[string]int{}, pods: func() string { return podOf("web-0", "Job", "web", "2026-12-19T10:00:00Z", 0) }}
	api.log = func(pod string, hit int, w http.ResponseWriter, r *http.Request) {
		if hit == 1 {
			fmt.Fprint(w, "2026-12-19T10:00:01.000000000Z one\n")
			w.(http.Flusher).Flush()
			time.Sleep(100 * time.Millisecond)
			panic(http.ErrAbortHandler)
		}
		fmt.Fprint(w, "2026-12-19T10:00:01.000000000Z one\n2026-12-19T10:00:02.000000000Z two\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}
	inner := api.serve
	var version atomic.Int32
	h, _ := liveHandler(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/pods/web-0") {
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, podState(state.Load().(string)))
			return
		}
		inner(w, r)
	}, &version)
	h.streamCaps = streamcap.New(0, 20)
	srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) { h.WorkloadLogsSSE(w, asWorkload(r, "Job", "web")) })
	t.Parallel() // it waits for seconds; after NewService, which sets what the process has one of
	frames, stop := mergedFrames(t, srv, "container=app", 99, 14*time.Second)
	defer stop()
	if got := strings.Join(frameTexts(frames), ","); got != "one,two" {
		t.Fatalf("lines %s, want one,two: read again, none twice (%+v)", got, frames)
	}
	for _, f := range frames {
		if f.event == "pod" {
			t.Fatalf("a pod end was told though its program runs: %+v", frames)
		}
	}
}

// Y-2: a pod that is being read is not read a second time when its restart count moves (a sidecar) and another pod ends.
func TestAPodStillFollowedIsNotFollowedTwice(t *testing.T) {
	var gen atomic.Int32
	api := &reviewAPI{hits: map[string]int{}}
	api.pods = func() string {
		r := 0
		if gen.Load() > 0 {
			r = 1
		}
		return podOf("web-a", "StatefulSet", "web", "2026-12-19T10:00:00Z", r) + "," + podOf("web-b", "StatefulSet", "web", "2026-12-19T10:00:00Z", 0)
	}
	api.log = func(pod string, hit int, w http.ResponseWriter, r *http.Request) {
		fl := w.(http.Flusher)
		if pod == "web-b" {
			fmt.Fprintf(w, "2026-12-19T10:00:01.000000000Z b\n")
			fl.Flush()
			time.Sleep(1200 * time.Millisecond)
			gen.Store(1)
			return
		}
		for i := 0; ; i++ {
			fmt.Fprintf(w, "2026-12-19T10:01:%02d.000000000Z line-%d\n", i%60, i)
			fl.Flush()
			select {
			case <-r.Context().Done():
				return
			case <-time.After(time.Second):
			}
		}
	}
	// web-b's container ended: the pod reads as over
	inner := api.serve
	var version atomic.Int32
	h, _ := liveHandler(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/pods/web-b") {
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, strings.Replace(podState(stateTerminated), `"web-0"`, `"web-b"`, 1))
			return
		}
		inner(w, r)
	}, &version)
	h.streamCaps = streamcap.New(0, 20)
	srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) {
		h.WorkloadLogsSSE(w, asWorkload(r, "StatefulSet", "web"))
	})
	t.Parallel() // it waits for seconds; after NewService, which sets what the process has one of
	frames, stop := mergedFrames(t, srv, "container=app", 99, 20*time.Second)
	defer stop()
	if got := api.reads("web-a"); got != 1 {
		t.Errorf("web-a, whose followed container never stopped, is read %d times at once", got)
	}
	seen := map[string]int{}
	for _, f := range frames {
		if i := strings.Index(f.data, "line-"); f.event == "" && i >= 0 {
			seen[f.data[i:]]++
		}
	}
	for line, n := range seen {
		if n > 1 {
			t.Errorf("%s came %d times", line, n)
		}
	}
}

// Y-3: the last five minutes of a quiet pod, the stream cut: the read again keeps the period and the lines asked for.
func TestAQuietPodCutIsReadAgainWithItsPeriod(t *testing.T) {
	var mu sync.Mutex
	var asked []string
	api := &reviewAPI{hits: map[string]int{}, pods: func() string { return podOf("web-0", "Job", "web", "2026-12-19T10:00:00Z", 0) }}
	api.log = func(pod string, hit int, w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		asked = append(asked, r.URL.RawQuery)
		mu.Unlock()
		if hit == 1 {
			w.WriteHeader(200)
			return
		}
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}
	inner := api.serve
	var version atomic.Int32
	h, _ := liveHandler(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/pods/web-0") {
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, podState(stateRunning))
			return
		}
		inner(w, r)
	}, &version)
	h.streamCaps = streamcap.New(0, 20)
	srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) { h.WorkloadLogsSSE(w, asWorkload(r, "Job", "web")) })
	t.Parallel() // it waits for seconds; after NewService, which sets what the process has one of
	_, stop := mergedFrames(t, srv, "container=app&since_seconds=300&tail_lines=100", 99, 14*time.Second)
	defer stop()
	mu.Lock()
	defer mu.Unlock()
	if len(asked) < 2 {
		t.Fatalf("%d reads, want the cut one read again: %v", len(asked), asked)
	}
	for i, q := range asked {
		if !strings.Contains(q, "sinceTime=") || !strings.Contains(q, "tailLines=100") {
			t.Errorf("read %d asks %q: want the period (sinceTime) and the lines (tailLines=100) the person chose", i+1, q)
		}
	}
}

// Y-4: what a merged stream keeps of the lines it sent: ten pods of 2 KB lines. The lines of the last second only, as hashes.
func TestWhatTheSentLinesHoldIsSmall(t *testing.T) {
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	pods := make([]*mergedSeen, 10)
	for p := range pods {
		pods[p] = newMergedSeen()
		for i := 0; i < 12000; i++ {
			// 100 lines a second
			pods[p].take(fmt.Sprintf("2026-12-19T%02d:%02d:%02d.%09dZ p%d %s", i/100/3600, i/100/60%60, i/100%60, i%100, p, strings.Repeat("x", 2000)))
		}
	}
	runtime.GC()
	runtime.ReadMemStats(&after)
	held := int64(after.HeapAlloc) - int64(before.HeapAlloc)
	t.Logf("ten pods, 2 KB lines, 12,000 each: %d KiB held (a map of the lines held 90 MiB before)", held>>10)
	if held > 1<<20 {
		t.Fatalf("%d KiB held for the lines already sent, want under 1 MiB", held>>10)
	}
	runtime.KeepAlive(pods)
}

// Y-4: the lines a stream opened again reads over are skipped as often as they were sent, and no more.
func TestTheLinesOfTheLastSecondAreSkippedWhenReadAgain(t *testing.T) {
	s := newMergedSeen()
	for _, l := range []string{"2026-12-19T10:00:01.100000000Z a", "2026-12-19T10:00:02.100000000Z b", "2026-12-19T10:00:02.100000000Z b", "2026-12-19T10:00:02.900000000Z c"} {
		if !s.take(l) {
			t.Fatalf("%s skipped the first time", l)
		}
	}
	s.replay()
	var got []bool
	for _, l := range []string{"2026-12-19T10:00:02.100000000Z b", "2026-12-19T10:00:02.100000000Z b", "2026-12-19T10:00:02.100000000Z b", "2026-12-19T10:00:02.900000000Z c", "2026-12-19T10:00:03.500000000Z d"} {
		got = append(got, s.take(l))
	}
	want := []bool{false, false, true, false, true}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("take = %v, want %v", got, want)
		}
	}
	if !s.last.Equal(mustTime(t, "2026-12-19T10:00:03.5Z")) {
		t.Fatalf("last = %v", s.last)
	}
}

func mustTime(t *testing.T, s string) time.Time {
	t.Helper()
	v, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

// podWaitingOf is a pod whose container waits in a crash loop after a run that ended.
func podWaitingOf(name, kind, owner string, restarts int) string {
	return fmt.Sprintf(`{"metadata":{"name":%q,"namespace":"apps","creationTimestamp":"2026-12-19T10:00:00Z","ownerReferences":[{"apiVersion":"apps/v1","kind":%q,"name":%q,"controller":true}]},"spec":{"containers":[{"name":"app"}]},"status":{"phase":"Running","containerStatuses":[{"name":"app","ready":false,"restartCount":%d,"state":{"waiting":{"reason":"CrashLoopBackOff"}},"lastState":{"terminated":{"exitCode":1,"reason":"Error"}}}]}}`, name, kind, owner, restarts)
}

// Y-5: a pod in a crash loop that comes back some seconds after its end is followed again.
func TestACrashLoopingPodIsFollowedAgain(t *testing.T) {
	var ended atomic.Int64
	api := &reviewAPI{hits: map[string]int{}}
	api.pods = func() string {
		if e := ended.Load(); e > 0 && time.Now().UnixMilli()-e > 8000 {
			return podOf("web-0", "StatefulSet", "web", "2026-12-19T10:00:00Z", 4) // running again, one restart more
		}
		return podWaitingOf("web-0", "StatefulSet", "web", 3)
	}
	api.log = func(pod string, hit int, w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "2026-12-19T10:00:0%d.000000000Z run-%d\n", hit, hit)
		w.(http.Flusher).Flush()
		if hit == 1 {
			ended.Store(time.Now().UnixMilli())
			return
		}
		<-r.Context().Done()
	}
	inner := api.serve
	var version atomic.Int32
	h, _ := liveHandler(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/pods/web-0") {
			api.one(w, "web-0")
			return
		}
		inner(w, r)
	}, &version)
	h.streamCaps = streamcap.New(0, 20)
	srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) {
		h.WorkloadLogsSSE(w, asWorkload(r, "StatefulSet", "web"))
	})
	t.Parallel() // it waits for seconds; after NewService, which sets what the process has one of
	frames, stop := mergedFrames(t, srv, "container=app", 99, 40*time.Second)
	defer stop()
	if got := strings.Join(frameTexts(frames), ","); got != "run-1,run-2" {
		t.Fatalf("lines %s, want run-1,run-2: the pod that crashed and came back is followed again (%+v)", got, frames)
	}
	for _, f := range frames {
		if f.event == "finish" {
			t.Fatalf("finish sent though the pod came back: %+v", frames)
		}
	}
}

// Green: a pod that cannot be read is asked again slowly: the stream says when to open it again.
func TestAPodThatCannotBeReadIsAskedAgainSlowly(t *testing.T) {
	var version atomic.Int32
	h, _ := liveHandler(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/log") {
			_, _ = w.Write([]byte("2026-12-19T10:00:01.000000000Z one\n"))
			return
		}
		http.Error(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403,"message":"pods \"web-0\" is forbidden"}`, http.StatusForbidden)
	}, &version)
	h.streamCaps = streamcap.New(0, 5)
	srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) {
		h.PodLogsSSE(w, asAccount(r, "apps", "resource.pod.read"))
	})
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/x?container=app", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if !strings.Contains(string(body), "retry: 60000") || strings.Contains(string(body), "event: finish") {
		t.Fatalf("body %q, want a retry of a minute and no finish", body)
	}
}

// Green: a first second of long lines is sent as it holds a few mebibytes, not after the second.
func TestTheFirstSecondIsNotHeldPastItsBytes(t *testing.T) {
	line := strings.Repeat("y", 900000)
	api := &reviewAPI{hits: map[string]int{}, pods: func() string {
		var ps []string
		for _, n := range []string{"web-a", "web-b", "web-c"} {
			ps = append(ps, podOf(n, "Job", "web", "2026-12-19T10:00:00Z", 0))
		}
		return strings.Join(ps, ",")
	}}
	api.log = func(pod string, hit int, w http.ResponseWriter, r *http.Request) {
		for i := 0; i < 4; i++ {
			fmt.Fprintf(w, "2026-12-19T10:00:0%d.000000000Z %s\n", i+1, line)
		}
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}
	_, _, srv := reviewServe(t, api, "Job", "web")
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/x?container=app", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	buf := make([]byte, 64*1024)
	var podsAt, lineAt time.Time
	var all strings.Builder
	for lineAt.IsZero() {
		n, err := resp.Body.Read(buf)
		all.Write(buf[:n])
		if podsAt.IsZero() && strings.Contains(all.String(), "event: pods") {
			podsAt = time.Now()
		}
		s := all.String()
		if !podsAt.IsZero() && (strings.Contains(s, "\ndata: 0 ") || strings.Contains(s, "\ndata: 1 ") || strings.Contains(s, "\ndata: 2 ")) {
			lineAt = time.Now()
		}
		if err != nil {
			break
		}
	}
	if podsAt.IsZero() || lineAt.IsZero() {
		t.Fatalf("no pods event or no line came")
	}
	if d := lineAt.Sub(podsAt); d > 700*time.Millisecond {
		t.Fatalf("the first line came %v after the pods: the first second was held past its bytes", d)
	}
}

// Green: an Evict with a created= that is no whole number is a 400, not an eviction with no condition.
func TestAnEvictWithABadCreatedIsRefused(t *testing.T) {
	var version atomic.Int32
	h, _ := liveHandler(t, func(w http.ResponseWriter, r *http.Request) { http.NotFound(w, r) }, &version)
	for _, bad := range []string{"abc", "1.5", "-3"} {
		rec := httptest.NewRecorder()
		h.EvictPod(rec, asAccount(httptest.NewRequest(http.MethodPost, "/x?created="+bad, nil), "apps", "resource.pod.delete"))
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("created=%q: status %d, want 400", bad, rec.Code)
		}
	}
}
