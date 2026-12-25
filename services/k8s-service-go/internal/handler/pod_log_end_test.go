package handler

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/streamcap"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
)

// A followed log that ends is the program's end only when the pod says so. The node's kubelet or the runtime restarting
// cuts the stream with the program still running, and "the log ended" would then stop the follow of a pod that goes on.

// podState is the pod web-0 with the status of its container "app" as the cluster tells it.
func podState(status string) string {
	const head = `{"apiVersion":"v1","kind":"Pod","metadata":{"name":"web-0","namespace":"apps","creationTimestamp":"2026-12-19T10:00:00Z","ownerReferences":[{"apiVersion":"apps/v1","kind":"ReplicaSet","name":"web-7d9","controller":true}]},"spec":{"containers":[{"name":"app"}]},"status":{"phase":"Running","containerStatuses":[{"name":"app","ready":true,"restartCount":3,`
	return head + status + `}]}}`
}

const (
	stateRunning    = `"state":{"running":{"startedAt":"2026-12-19T10:00:00Z"}}`
	stateTerminated = `"state":{"terminated":{"exitCode":1,"reason":"Error"}}`
	stateBackoff    = `"state":{"waiting":{"reason":"CrashLoopBackOff"}},"lastState":{"terminated":{"exitCode":1,"reason":"Error"}}`
	stateStarting   = `"state":{"waiting":{"reason":"ContainerCreating"}}`
)

// logAndPod serves a pod's log (two lines, then the stream ends) and the pod itself as `pod` tells it: a status, "gone" for
// a pod that is not there, "error" for a read that fails.
func logAndPod(pod *atomic.Value) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/log"):
			_, _ = w.Write([]byte("2026-12-19T10:00:01.000000000Z one\n2026-12-19T10:00:02.000000000Z two\n"))
		case strings.HasSuffix(r.URL.Path, "/pods/web-0"):
			switch s := pod.Load().(string); s {
			case "gone":
				http.Error(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404,"message":"pods \"web-0\" not found"}`, http.StatusNotFound)
			case "error":
				http.Error(w, "boom", http.StatusInternalServerError)
			default:
				w.Header().Set("Content-Type", "application/json")
				_, _ = fmt.Fprint(w, podState(s))
			}
		default:
			http.NotFound(w, r)
		}
	}
}

func TestAPodLogThatEndsIsToldEndedOnlyWhenTheContainerEnded(t *testing.T) {
	for _, c := range []struct {
		name  string
		state string
		ended bool
	}{
		{"the program exited", stateTerminated, true},
		{"the pod is gone", "gone", true},
		{"it waits to restart after a crash (CrashLoopBackOff)", stateBackoff, true},
		{"the program still runs: the node cut the stream", stateRunning, false},
		{"the pod could not be read", "error", false},
		{"a container still being created", stateStarting, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			var pod atomic.Value
			pod.Store(c.state)
			var version atomic.Int32
			h, _ := liveHandler(t, logAndPod(&pod), &version)
			h.streamCaps = streamcap.New(0, 5)
			srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) {
				h.PodLogsSSE(w, asAccount(r, "apps", "resource.pod.read"))
			})
			frames, stop := mergedFrames(t, srv, "container=app", 3, 6*time.Second)
			defer stop()
			var finished bool
			for _, f := range frames {
				if f.event == "finish" {
					finished = true
				}
			}
			if finished != c.ended {
				t.Fatalf("finish sent = %v, want %v: %+v", finished, c.ended, frames)
			}
			waitOpen(t, h.streamCaps, "u1", streamcap.FollowedLog, 0)
		})
	}
}

// A stream that cannot be opened and closes with no word is opened again by the browser within seconds, for as long as the
// view is up: it is told to stop, or to ask slowly, and each opening leaves one failed row.
func TestAPodLogThatCannotBeOpenedIsNotAskedAgainAtOnce(t *testing.T) {
	for _, c := range []struct {
		name   string
		code   int
		reason string
		pod    string
		stop   bool
	}{
		{"the pod is gone", http.StatusNotFound, "NotFound", "gone", true},
		{"the log is refused", http.StatusForbidden, "Forbidden", stateRunning, true},
		{"the kubelet does not answer", http.StatusInternalServerError, "InternalError", stateRunning, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			var pod atomic.Value
			pod.Store(c.pod)
			podOnly := logAndPod(&pod)
			var version atomic.Int32
			h, store := liveHandler(t, func(w http.ResponseWriter, r *http.Request) {
				if !strings.HasSuffix(r.URL.Path, "/log") {
					podOnly(w, r)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(c.code)
				_, _ = fmt.Fprintf(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":%q,"code":%d,"message":"no log"}`, c.reason, c.code)
			}, &version)
			h.streamCaps = streamcap.New(0, 5)
			srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) {
				h.PodLogsSSE(w, asAccount(r, "apps", "resource.pod.read"))
			})
			for opened := 1; opened <= 2; opened++ {
				resp, err := http.Get(srv.URL + "/x?container=app")
				if err != nil {
					t.Fatal(err)
				}
				body, err := io.ReadAll(resp.Body)
				resp.Body.Close()
				if err != nil {
					t.Fatal(err)
				}
				stop := strings.Contains(string(body), "event: finish\ndata: {\"reason\":\"not_read\"}")
				slow := strings.Contains(string(body), fmt.Sprintf("retry: %d\n", slowRetryMs))
				if !strings.Contains(string(body), "event: error") || stop != c.stop || !slow {
					t.Fatalf("opening %d: %q", opened, body)
				}
				store.mu.Lock()
				failed := 0
				for _, row := range store.rows {
					if row.Action == "k8s.pod.logs.read" && row.Result == audit.ResultFailure {
						failed++
					}
				}
				store.mu.Unlock()
				if failed != opened {
					t.Fatalf("failed rows = %d after %d openings", failed, opened)
				}
			}
		})
	}
}

// A merged log reads again the pod whose stream was cut with its program running, from where it was, with no line twice,
// and tells the end of a pod whose container ended.
func TestAMergedLogGoesOnWithAPodWhoseStreamWasCutAndEndsOneThatEnded(t *testing.T) {
	var state atomic.Value
	state.Store(stateRunning)
	api := &reviewAPI{hits: map[string]int{}, pods: func() string { return podOf("web-0", "Job", "web", "2026-12-19T10:00:00Z", 0) }}
	api.log = func(pod string, hit int, w http.ResponseWriter, r *http.Request) {
		if hit == 1 {
			fmt.Fprint(w, "2026-12-19T10:00:01.000000000Z one\n2026-12-19T10:00:02.000000000Z two\n")
			return // the stream ends, the program runs on
		}
		if hit == 2 {
			// the kubelet reads from the second of the last line: the line before is read again
			fmt.Fprint(w, "2026-12-19T10:00:02.000000000Z two\n2026-12-19T10:00:03.000000000Z three\n")
			state.Store(stateTerminated)
			return
		}
		<-r.Context().Done()
	}
	inner := api.serve
	api2 := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/pods/web-0") {
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, podState(state.Load().(string)))
			return
		}
		inner(w, r)
	})
	var version atomic.Int32
	h, _ := liveHandler(t, api2, &version)
	h.streamCaps = streamcap.New(0, 20)
	srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) { h.WorkloadLogsSSE(w, asWorkload(r, "Job", "web")) })
	t.Parallel() // it waits for seconds; after NewService, which sets what the process has one of
	frames, stop := mergedFrames(t, srv, "container=app", 99, 20*time.Second)
	defer stop()
	var texts []string
	var ended int
	for _, f := range frames {
		switch {
		case f.event == "" && f.data != "":
			texts = append(texts, f.data[strings.LastIndex(f.data, " ")+1:])
		case f.event == "pod" && strings.Contains(f.data, `"state":"ended"`):
			ended++
		}
	}
	if got := strings.Join(texts, ","); got != "one,two,three" {
		t.Fatalf("lines %s, want one,two,three: the cut stream is read again, and a line is not told twice (%+v)", got, frames)
	}
	if ended != 1 {
		t.Fatalf("%d pod end events, want one once the container ended (%+v)", ended, frames)
	}
	if got := api.reads("web-0"); got != 2 {
		t.Fatalf("%d log reads, want 2", got)
	}
}

// A container still to start was already waited for: the browser asks again at its usual time, not a minute on.
func TestAPodLogOfAContainerStillToStartIsAskedAgainAtTheUsualTime(t *testing.T) {
	var pod atomic.Value
	pod.Store(stateStarting)
	var version atomic.Int32
	h, _ := liveHandler(t, logAndPod(&pod), &version)
	w := httptest.NewRecorder()
	h.sayLogNotOpened(context.Background(), w, w, "apps", "web-0", "app",
		apierrors.NewBadRequest(`container "app" in pod "web-0" is waiting to start: ContainerCreating`))
	if got := w.Body.String(); got != "retry: 3000\n\n" {
		t.Fatalf("%q, want the usual retry and no finish", got)
	}
}
