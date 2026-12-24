package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/streamcap"
)

// Findings of the independent review of the log view (12-20), each held by a case.

// podOf is a pod of owner (kind/name) created at `created`, with its log container ready.
func podOf(name, kind, owner, created string, restarts int) string {
	return fmt.Sprintf(`{"metadata":{"name":%q,"namespace":"apps","creationTimestamp":%q,"ownerReferences":[{"apiVersion":"apps/v1","kind":%q,"name":%q,"controller":true}]},"spec":{"containers":[{"name":"app"}]},"status":{"phase":"Running","containerStatuses":[{"name":"app","ready":true,"restartCount":%d,"state":{"running":{"startedAt":"2026-12-19T10:00:00Z"}}}]}}`, name, created, kind, owner, restarts)
}

type reviewAPI struct {
	mu   sync.Mutex
	hits map[string]int
	pods func() string
	log  func(pod string, hit int, w http.ResponseWriter, r *http.Request)
}

func (a *reviewAPI) serve(w http.ResponseWriter, r *http.Request) {
	if strings.HasSuffix(r.URL.Path, "/pods") {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"kind":"PodList","apiVersion":"v1","metadata":{},"items":[%s]}`, a.pods())
		return
	}
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	if parts[len(parts)-1] == "log" {
		pod := parts[len(parts)-2]
		a.mu.Lock()
		a.hits[pod]++
		hit := a.hits[pod]
		a.mu.Unlock()
		a.log(pod, hit, w, r)
		return
	}
	http.NotFound(w, r)
}

// one answers the read of one pod with what the list says of it.
func (a *reviewAPI) one(w http.ResponseWriter, name string) {
	var list []json.RawMessage
	_ = json.Unmarshal([]byte("["+a.pods()+"]"), &list)
	for _, raw := range list {
		if strings.HasPrefix(string(raw), fmt.Sprintf(`{"metadata":{"name":%q`, name)) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write(raw)
			return
		}
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusNotFound)
	fmt.Fprintf(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404,"message":"pods %q not found"}`, name)
}

func (a *reviewAPI) reads(pod string) int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.hits[pod]
}

func reviewServe(t *testing.T, api *reviewAPI, kind, name string) (*Handler, *lockedAudit, *httptest.Server) {
	t.Helper()
	var version atomic.Int32
	h, store := liveHandler(t, api.serve, &version)
	h.streamCaps = streamcap.New(0, 20)
	return h, store, streamServer(t, func(w http.ResponseWriter, r *http.Request) { h.WorkloadLogsSSE(w, asWorkload(r, kind, name)) })
}

// R2: a log that ends on its own says so once, and the stream closes: a browser that finds it closed with no word
// opens it again every few seconds.
func TestAPodLogThatEndsOnItsOwnSaysItEndedAndCloses(t *testing.T) {
	// the program exited: one read of the pod says so
	var pod atomic.Value
	pod.Store(stateTerminated)
	var version atomic.Int32
	h, _ := liveHandler(t, logAndPod(&pod), &version)
	h.streamCaps = streamcap.New(0, 5)
	srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) {
		h.PodLogsSSE(w, asAccount(r, "apps", "resource.pod.read"))
	})
	frames, stop := mergedFrames(t, srv, "container=app", 3, 5*time.Second)
	defer stop()
	if len(frames) != 3 || frames[2].event != "finish" {
		t.Fatalf("frames %+v, want the two lines and then one finish event", frames)
	}
	waitOpen(t, h.streamCaps, "u1", streamcap.FollowedLog, 0)
}

// Y4: a carriage return inside a log line is a line end in an event stream, so it could write a message of its own, in
// the name of another pod, or end the stream. It leaves as a visible character, and none of the lines are lost.
func TestACarriageReturnInALogLineStaysInsideItsMessage(t *testing.T) {
	text := "2026-12-19T10:00:01.000000000Z 10%\r20%\rdone\n" +
		"2026-12-19T10:00:02.000000000Z x\r\rdata: 1 1 2026-12-19T10:00:03.000000000Z forged as web-b\r\revent: finish\rdata: {}\r\r\n"
	read := func(t *testing.T, srv *httptest.Server, query string) string {
		t.Helper()
		// the pods are looked for first, which waits for the informers a stand-in cluster never gives (about 4 s)
		ctx, cancel := context.WithTimeout(context.Background(), 9*time.Second)
		defer cancel()
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/x?"+query, nil)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		body, _ := io.ReadAll(resp.Body)
		return string(body)
	}
	hold := func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(text))
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}
	check := func(t *testing.T, body string) {
		t.Helper()
		if strings.Contains(body, "\r") {
			t.Fatalf("the stream holds a carriage return: %q", body)
		}
		if !strings.Contains(body, "10%\u240d20%\u240ddone") {
			t.Fatalf("the progress line lost its parts: %q", body)
		}
		for _, l := range strings.Split(body, "\n") {
			if strings.HasPrefix(l, "event: finish") {
				t.Fatalf("a log line wrote an event of its own: %q", body)
			}
		}
		if n := strings.Count(body, "\ndata: "); n > 3 {
			t.Fatalf("%d messages, want the two log lines (and the pods list of a merged log): %q", n, body)
		}
	}
	t.Run("one pod", func(t *testing.T) {
		var version atomic.Int32
		h, _ := liveHandler(t, hold, &version)
		srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) {
			h.PodLogsSSE(w, asAccount(r, "apps", "resource.pod.read"))
		})
		check(t, read(t, srv, "container=app"))
	})
	t.Run("merged", func(t *testing.T) {
		api := &reviewAPI{hits: map[string]int{}, pods: func() string { return podOf("web-a", "Job", "web", "2026-12-19T10:00:00Z", 0) },
			log: func(pod string, hit int, w http.ResponseWriter, r *http.Request) { hold(w, r) }}
		_, _, srv := reviewServe(t, api, "Job", "web")
		check(t, read(t, srv, "container=app"))
	})
}

// Y3: a pod that comes back under its name (a StatefulSet's rollout, a container restarted) is followed again; a pod that
// was only followed before and has not changed is not.
func TestAPodThatComesBackUnderItsNameIsFollowedAgain(t *testing.T) {
	var gen atomic.Int32
	var made atomic.Value
	api := &reviewAPI{hits: map[string]int{}}
	api.pods = func() string {
		created := "2026-12-19T10:00:00Z"
		if gen.Load() > 0 {
			made.CompareAndSwap(nil, time.Now().UTC().Format(time.RFC3339))
			created = made.Load().(string)
		}
		return podOf("db-0", "StatefulSet", "db", created, 0) + "," + podOf("db-1", "StatefulSet", "db", "2026-12-19T10:00:00Z", 0)
	}
	api.log = func(pod string, hit int, w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "2026-12-19T10:00:01.000000000Z %s run %d\n", pod, hit)
		w.(http.Flusher).Flush()
		if pod == "db-0" && hit == 1 {
			time.Sleep(1200 * time.Millisecond)
			gen.Store(1)
			return
		}
		<-r.Context().Done()
	}
	_, store, srv := reviewServe(t, api, "StatefulSet", "db")
	// each look at the pods waits about 4 s for informers a stand-in cluster never gives: the first, then the one after db-0 ends
	t.Parallel() // it waits for seconds; after NewService, which sets what the process has one of
	frames, stop := mergedFrames(t, srv, "container=app", 99, 20*time.Second)
	defer stop()
	if got := api.reads("db-0"); got != 2 {
		t.Fatalf("db-0 was read %d times, want 2: once, and once more after it came back", got)
	}
	if got := api.reads("db-1"); got != 1 {
		t.Fatalf("db-1 was read %d times, want 1: it never changed", got)
	}
	var second bool
	for _, f := range frames {
		if strings.Contains(f.data, "db-0 run 2") {
			second = true
		}
	}
	if !second {
		t.Fatalf("the new db-0's lines never came: %+v", frames)
	}
	if rows := logReadRows(t, store); len(rows) != 2 {
		t.Fatalf("%d audit rows, want one for the stream and one for the pod that joined", len(rows))
	}
}

// A rollout while a stream is open: the pods to choose from are those there are now, also when the person's choice keeps
// a new one from being followed.
func TestThePodsToChooseFromFollowARollout(t *testing.T) {
	var rolled atomic.Bool
	api := &reviewAPI{hits: map[string]int{}}
	api.pods = func() string {
		first := "web-a"
		if rolled.Load() {
			first = "web-c"
		}
		return podOf(first, "Job", "web", "2026-12-19T10:00:00Z", 0) + "," + podOf("web-b", "Job", "web", "2026-12-19T10:00:00Z", 0)
	}
	api.log = func(pod string, hit int, w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "2026-12-19T10:00:01.000000000Z %s run %d\n", pod, hit)
		w.(http.Flusher).Flush()
		if pod == "web-a" {
			time.Sleep(1200 * time.Millisecond)
			rolled.Store(true)
			return
		}
		<-r.Context().Done()
	}
	_, _, srv := reviewServe(t, api, "Job", "web")
	t.Parallel() // it waits for seconds
	frames, stop := mergedFrames(t, srv, "container=app&pods=web-a,web-b", 99, 20*time.Second)
	defer stop()
	var last string
	for _, f := range frames {
		if f.event == "pods" {
			last = f.data
		}
	}
	if !strings.Contains(last, `"all":["web-b","web-c"]`) && !strings.Contains(last, `"all":["web-c","web-b"]`) {
		t.Fatalf("the last pods event %s, want web-b and web-c to choose from", last)
	}
	if api.reads("web-c") != 0 {
		t.Fatalf("web-c was followed although it was not chosen")
	}
}

// Y5: a merged log whose session ends, or whose server leaves, says so as a pod's log does and writes the end row.
func TestAMergedLogTheServerEndsSaysSo(t *testing.T) {
	for _, end := range serverEnds {
		t.Run(end.name, func(t *testing.T) {
			api := twoPodLogs()
			var version atomic.Int32
			h, store := liveHandler(t, api.serve, &version)
			h.streamCaps = streamcap.New(0, 20)
			stop := end.set(h, &version)
			srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) { h.WorkloadLogsSSE(w, asWorkload(r, "Deployment", "web")) })
			whole := followToEnd(t, srv, "/x?container=app&pods=web-7d9-a&as=u1", "0 1 2026-12-19T10:00:02.000000000Z a-two")
			waitOpen(t, h.streamCaps, "u1", streamcap.FollowedLog, 1)
			stop()
			got := whole()
			if !strings.HasSuffix(got, end.last) {
				t.Fatalf("the stream ended with %q, want %q", got[max(0, len(got)-120):], end.last)
			}
			waitOpen(t, h.streamCaps, "u1", streamcap.FollowedLog, 0)
			if end.name == "session ended" {
				store.sessionEndRow(t)
			}
		})
	}
}

// Green 6: a created= that is no time is a 400, not a delete with no condition.
func TestADeleteWithABadCreatedIsRefused(t *testing.T) {
	var version atomic.Int32
	h, _ := liveHandler(t, func(w http.ResponseWriter, r *http.Request) { http.NotFound(w, r) }, &version)
	for _, bad := range []string{"abc", "1.5", "-3", ""} {
		rec := httptest.NewRecorder()
		h.DeletePod(rec, withDeleteParams(httptest.NewRequest(http.MethodDelete, "/x?created="+bad, nil)))
		want := http.StatusBadRequest
		if bad == "" {
			continue // no created= is the plain delete
		}
		if rec.Code != want {
			t.Fatalf("created=%q: status %d, want 400", bad, rec.Code)
		}
	}
}

func withDeleteParams(r *http.Request) *http.Request {
	r = asAccount(r, "apps", "resource.pod.delete")
	chi.RouteContext(r.Context()).URLParams.Add("pod_name", "web-0")
	return r
}

// Green 12: a pod list the cluster refuses leaves a failure row, as the other refused reads do.
func TestAMergedLogWhosePodListIsRefusedLeavesAFailureRow(t *testing.T) {
	var version atomic.Int32
	h, store := liveHandler(t, func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","message":"pods is forbidden","reason":"Forbidden","code":403}`, http.StatusForbidden)
	}, &version)
	h.streamCaps = streamcap.New(0, 20)
	rec := httptest.NewRecorder()
	h.WorkloadLogsSSE(rec, asWorkload(httptest.NewRequest(http.MethodGet, "/x?container=app", nil), "Deployment", "web"))
	if !strings.Contains(rec.Body.String(), "event: refused") {
		t.Fatalf("body %q, want the refused event", rec.Body.String())
	}
	if rows := store.failedRows("k8s.pod.logs.read"); len(rows) != 1 {
		t.Fatalf("%d failure rows, want 1", len(rows))
	}
}

// Green 11: the end of a pod that ended within the first second comes after its lines.
func TestAPodThatEndsInTheFirstSecondTellsItsEndAfterItsLines(t *testing.T) {
	api := &reviewAPI{hits: map[string]int{}, pods: func() string { return podOf("nightly-x", "Job", "nightly", "2026-12-19T10:00:00Z", 0) },
		log: func(pod string, hit int, w http.ResponseWriter, r *http.Request) {
			fmt.Fprint(w, "2026-12-19T10:00:01.000000000Z one\n2026-12-19T10:00:02.000000000Z two\n")
		}}
	_, _, srv := reviewServe(t, api, "Job", "nightly")
	frames, stop := mergedFrames(t, srv, "container=app", 5, 8*time.Second)
	defer stop()
	var order []string
	for _, f := range frames {
		switch {
		case f.event == "pod":
			order = append(order, "end")
		case f.event == "" && strings.Contains(f.data, " one"):
			order = append(order, "one")
		case f.event == "" && strings.Contains(f.data, " two"):
			order = append(order, "two")
		}
	}
	if got := strings.Join(order, ","); got != "one,two,end" {
		t.Fatalf("order %s, want one,two,end", got)
	}
}
