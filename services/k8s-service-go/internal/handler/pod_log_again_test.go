package handler

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/streamcap"
	"github.com/junginho0901/kubeast/services/pkg/audit"
)

// A followed log that goes on after an end: what the pod shows between a crash and its backoff, two pods in a crash loop,
// a restart that is not the followed container's, and an API server that is away for a moment.

// podStateOf is a pod of a StatefulSet whose app container is not up, in the state given.
func podStateOf(name string, restarts int, state string) string {
	return fmt.Sprintf(`{"metadata":{"name":%q,"namespace":"apps","creationTimestamp":"2026-12-19T10:00:00Z","ownerReferences":[{"apiVersion":"apps/v1","kind":"StatefulSet","name":"web","controller":true}]},"spec":{"containers":[{"name":"app"}]},"status":{"phase":"Running","containerStatuses":[{"name":"app","ready":false,"restartCount":%d,"state":%s}]}}`, name, restarts, state)
}

const (
	justCrashed = `{"terminated":{"exitCode":1,"reason":"Error"}}`
	inBackoff   = `{"waiting":{"reason":"CrashLoopBackOff"}},"lastState":{"terminated":{"exitCode":1,"reason":"Error"}}`
)

// againServe serves WorkloadLogsSSE for the StatefulSet "web" with each pod's own read answered by state, or as the list tells it.
func againServe(t *testing.T, api *reviewAPI, state func(pod string) (int, string)) func(want int, wait time.Duration) []sseFrame {
	t.Helper()
	read := againServeAlone(t, api, state)
	t.Parallel() // these wait for seconds; after NewService, which sets what the process has one of
	return read
}

// againServeAlone is againServe for a test that changes a variable of the package.
func againServeAlone(t *testing.T, api *reviewAPI, state func(pod string) (int, string)) func(want int, wait time.Duration) []sseFrame {
	t.Helper()
	_, srv := againHandler(t, api, state)
	return func(want int, wait time.Duration) []sseFrame {
		frames, stop := mergedFrames(t, srv, "container=app", want, wait)
		stop()
		return frames
	}
}

func againHandler(t *testing.T, api *reviewAPI, state func(pod string) (int, string)) (*Handler, *httptest.Server) {
	t.Helper()
	var version atomic.Int32
	h, _ := liveHandler(t, func(w http.ResponseWriter, r *http.Request) {
		if i := strings.LastIndex(r.URL.Path, "/pods/"); i >= 0 && !strings.HasSuffix(r.URL.Path, "/log") {
			name := r.URL.Path[i+len("/pods/"):]
			if state == nil {
				api.one(w, name)
				return
			}
			code, body := state(name)
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(code)
			fmt.Fprint(w, body)
			return
		}
		api.serve(w, r)
	}, &version)
	h.streamCaps = streamcap.New(0, 20)
	return h, streamServer(t, func(w http.ResponseWriter, r *http.Request) {
		h.WorkloadLogsSSE(w, asWorkload(r, "StatefulSet", "web"))
	})
}

// firstRead is when the first log was read: what the pods do is timed from there, not from the server's start.
type firstRead struct{ at atomic.Int64 }

func (f *firstRead) mark() { f.at.CompareAndSwap(0, time.Now().UnixMilli()) }

func (f *firstRead) since() time.Duration {
	if at := f.at.Load(); at > 0 {
		return time.Since(time.UnixMilli(at))
	}
	return 0
}

func textsOf(frames []sseFrame) string { return strings.Join(frameTexts(frames), ",") }

// Between the crash and its backoff the Pods list says Error: the pod is still one that will run again.
func TestAPodJustCrashedIsLookedForAgain(t *testing.T) {
	var ended atomic.Int64
	api := &reviewAPI{hits: map[string]int{}}
	api.pods = func() string {
		if e := ended.Load(); e > 0 && time.Now().UnixMilli()-e > 13000 {
			return podOf("web-0", "StatefulSet", "web", "2026-12-19T10:00:00Z", 1)
		}
		return podStateOf("web-0", 0, justCrashed)
	}
	api.log = func(_ string, hit int, w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "2026-12-19T10:00:0%d.000000000Z run-%d\n", hit, hit)
		w.(http.Flusher).Flush()
		if hit == 1 {
			ended.Store(time.Now().UnixMilli())
			return
		}
		<-r.Context().Done()
	}
	read := againServe(t, api, nil)
	if frames := read(99, 32*time.Second); textsOf(frames) != "run-1,run-2" {
		t.Fatalf("lines %s, want run-1,run-2 (%+v)", textsOf(frames), frames)
	}
}

// One pod of two in a crash loop comes back: the other is still looked for.
func TestAPodThatComesBackDoesNotEndTheLookForTheOthers(t *testing.T) {
	var first firstRead
	api := &reviewAPI{hits: map[string]int{}}
	api.pods = func() string {
		a, b := podStateOf("web-a", 1, inBackoff), podStateOf("web-b", 1, inBackoff)
		if first.since() > 3*time.Second {
			a = podOf("web-a", "StatefulSet", "web", "2026-12-19T10:00:00Z", 2)
		}
		if first.since() > 14*time.Second {
			b = podOf("web-b", "StatefulSet", "web", "2026-12-19T10:00:00Z", 2)
		}
		return a + "," + b
	}
	api.log = func(pod string, hit int, w http.ResponseWriter, r *http.Request) {
		first.mark()
		fmt.Fprintf(w, "2026-12-19T10:00:0%d.000000000Z %s-run-%d\n", hit, pod, hit)
		w.(http.Flusher).Flush()
		if hit > 1 {
			<-r.Context().Done()
		}
	}
	read := againServe(t, api, nil)
	got := textsOf(read(99, 34*time.Second))
	for _, want := range []string{"web-a-run-2", "web-b-run-2"} {
		if !strings.Contains(got, want) {
			t.Errorf("lines %s, want %s among them", got, want)
		}
	}
}

// A pod read again whose log still begins with lines that were sent: none of them is sent a second time.
func TestAPodReadAgainSendsNoLineTwice(t *testing.T) {
	var first firstRead
	api := &reviewAPI{hits: map[string]int{}}
	api.pods = func() string {
		if first.since() > 1500*time.Millisecond {
			return podStateOf("web-0", 2, inBackoff)
		}
		return podStateOf("web-0", 1, inBackoff)
	}
	api.log = func(_ string, _ int, w http.ResponseWriter, r *http.Request) {
		first.mark()
		lines := []string{"2026-12-19T10:00:01.000000000Z one\n", "2026-12-19T10:00:02.000000000Z two\n"}
		if strings.Contains(r.URL.RawQuery, "sinceTime=") {
			lines = lines[1:]
		}
		fmt.Fprint(w, strings.Join(lines, ""))
	}
	read := againServe(t, api, nil)
	frames := read(99, 16*time.Second)
	if api.reads("web-0") < 2 {
		t.Fatalf("read %d times: the case was not made", api.reads("web-0"))
	}
	if textsOf(frames) != "one,two" {
		t.Fatalf("lines %s, want one,two", textsOf(frames))
	}
}

// Another container of the pod restarts while the followed one waits: there is nothing new to read, and nothing is read.
func TestARestartOfAnotherContainerReadsNothing(t *testing.T) {
	var first firstRead
	api := &reviewAPI{hits: map[string]int{}}
	api.pods = func() string {
		sidecar := `{"name":"proxy","ready":true,"restartCount":1,"state":{"running":{}}},`
		if first.since() > 1500*time.Millisecond {
			sidecar = strings.Replace(sidecar, `:1,`, `:2,`, 1)
		}
		return strings.Replace(podStateOf("web-0", 1, inBackoff), `"containerStatuses":[`, `"containerStatuses":[`+sidecar, 1)
	}
	api.log = func(_ string, _ int, w http.ResponseWriter, _ *http.Request) {
		first.mark()
		fmt.Fprint(w, "2026-12-19T10:00:01.000000000Z one\n")
	}
	frames := againServe(t, api, nil)(99, 16*time.Second)
	if api.reads("web-0") != 1 || textsOf(frames) != "one" {
		t.Fatalf("read %d times, lines %s: want once", api.reads("web-0"), textsOf(frames))
	}
}

// The API server goes away for a moment: the log is cut, the pod cannot be read and the log cannot be opened; then all answer.
func TestAMergedLogGoesOnAfterTheAPIServerWasAway(t *testing.T) {
	api := &reviewAPI{hits: map[string]int{}, pods: func() string { return podOf("web-0", "StatefulSet", "web", "2026-12-19T10:00:00Z", 0) }}
	api.log = func(_ string, hit int, w http.ResponseWriter, r *http.Request) {
		switch hit {
		case 1:
			fmt.Fprint(w, "2026-12-19T10:00:01.000000000Z one\n")
			w.(http.Flusher).Flush()
			time.Sleep(100 * time.Millisecond)
			panic(http.ErrAbortHandler)
		case 2:
			http.Error(w, "away", http.StatusServiceUnavailable)
		default:
			fmt.Fprint(w, "2026-12-19T10:00:01.000000000Z one\n2026-12-19T10:00:02.000000000Z two\n")
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		}
	}
	read := againServe(t, api, func(string) (int, string) { return http.StatusServiceUnavailable, `{}` })
	frames := read(99, 16*time.Second)
	if textsOf(frames) != "one,two" {
		t.Fatalf("lines %s, want one,two (%+v)", textsOf(frames), frames)
	}
	var told []string
	for _, f := range frames {
		if f.event == "pod" || f.event == "finish" {
			told = append(told, f.event+" "+f.data)
		}
	}
	// the wait is said while it lasts, with its reason, and that it is over; the end of the pod is not told
	if len(told) != 2 || !strings.Contains(told[0], `"state":"retry"`) || !strings.Contains(told[0], "unable to handle the request") || !strings.Contains(told[1], `"state":"open"`) {
		t.Fatalf("told %q, want that the log waits to open and that it opened", told)
	}
}

// A pod whose read failed (not refused) is opened again at the browser's own pace, not a minute later.
func TestAPodReadThatFailedIsNotSlowedDown(t *testing.T) {
	var version atomic.Int32
	h, _ := liveHandler(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/log") {
			_, _ = w.Write([]byte("2026-12-19T10:00:01.000000000Z one\n"))
			return
		}
		http.Error(w, `{}`, http.StatusServiceUnavailable)
	}, &version)
	h.streamCaps = streamcap.New(0, 5)
	srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) {
		h.PodLogsSSE(w, asAccount(r, "apps", "resource.pod.read"))
	})
	req, _ := http.NewRequest(http.MethodGet, srv.URL+"/x?container=app", nil)
	resp, err := (&http.Client{Timeout: 15 * time.Second}).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	body := string(raw)
	// the one retry is the browser's usual time, set again once the log is open
	if !strings.Contains(body, "one") || !strings.Contains(body, "retry: 3000\n") || strings.Contains(body, "retry: 60000") || strings.Contains(body, "event: finish") {
		t.Fatalf("body %q, want the line, the usual retry and no finish", body)
	}
}

// A container that starts after its reader stopped waiting (an image pulled for long): its log is read once it is up.
func TestAPodThatStartsLateIsReadOnceItIsUp(t *testing.T) {
	orig := mergedStartWait
	mergedStartWait = 10 * time.Millisecond // 0.6 s in all
	t.Cleanup(func() { mergedStartWait = orig })
	var first firstRead
	up := func() bool { return first.since() > 5*time.Second }
	api := &reviewAPI{hits: map[string]int{}}
	api.pods = func() string {
		if up() {
			return podOf("web-0", "StatefulSet", "web", "2026-12-19T10:00:00Z", 0)
		}
		return podStateOf("web-0", 0, `{"waiting":{"reason":"ContainerCreating"}}`)
	}
	api.log = func(_ string, _ int, w http.ResponseWriter, r *http.Request) {
		first.mark()
		if !up() {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadRequest)
			fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"BadRequest","code":400,"message":"container \"app\" in pod \"web-0\" is waiting to start: ContainerCreating"}`)
			return
		}
		fmt.Fprint(w, "2026-12-19T10:00:01.000000000Z one\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}
	read := againServeAlone(t, api, nil)
	if frames := read(99, 20*time.Second); textsOf(frames) != "one" {
		t.Fatalf("lines %q, want one (%+v)", textsOf(frames), frames)
	}
}

// podAs is a pod of kind "web" in the state given, with what a merged log looks at.
func podAs(name, kind, created, phase, state string, ready bool, restarts int, deleting bool) string {
	del := ""
	if deleting {
		del = `"deletionTimestamp":"2026-12-19T10:30:00Z","deletionGracePeriodSeconds":30,`
	}
	return fmt.Sprintf(`{"metadata":{"name":%q,"namespace":"apps",%s"creationTimestamp":%q,"ownerReferences":[{"apiVersion":"apps/v1","kind":%q,"name":"web","controller":true}]},"spec":{"containers":[{"name":"app"}]},"status":{"phase":%q,"containerStatuses":[{"name":"app","ready":%v,"restartCount":%d,"state":%s}]}}`, name, del, created, kind, phase, ready, restarts, state)
}

const (
	madeBefore = "2026-12-19T10:00:00Z"
	isUp       = `{"running":{"startedAt":"2026-12-19T10:00:00Z"}}`
)

// refuseStarting is the kubelet's answer for a container that has not started.
func refuseStarting(w http.ResponseWriter, why string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusBadRequest)
	fmt.Fprintf(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"BadRequest","code":400,"message":"container \"app\" in pod \"web-0\" is waiting to start: %s"}`, why)
}

func shortStartWait(t *testing.T) {
	orig := mergedStartWait
	mergedStartWait = 10 * time.Millisecond
	t.Cleanup(func() { mergedStartWait = orig })
}

func lookingIn(frames []sseFrame) []string {
	var out []string
	for _, f := range frames {
		if _, rest, ok := strings.Cut(f.data, `"looking":`); ok && f.event == "pods" {
			out = append(out, rest[:strings.Index(rest, `,"pods"`)])
		}
	}
	return out
}

// A pod whose init container failed for good (restartPolicy Never): Failed, its container never starts. It is over: read
// once, and the log finishes, where it was read again every 37 s for as long as the page was open.
func TestAPodThatFailedBeforeItsContainerStartedIsOver(t *testing.T) {
	shortStartWait(t)
	api := &reviewAPI{hits: map[string]int{}, pods: func() string {
		return podAs("web-0", "StatefulSet", madeBefore, "Failed", `{"waiting":{"reason":"PodInitializing"}}`, false, 0, false)
	}}
	api.log = func(_ string, _ int, w http.ResponseWriter, _ *http.Request) { refuseStarting(w, "PodInitializing") }
	frames := againServeAlone(t, api, nil)(99, 25*time.Second)
	if n := len(frames); n == 0 || frames[n-1].event != "finish" || api.reads("web-0") != 7 {
		t.Fatalf("%d reads, want one round of 7 and the finish: %+v", api.reads("web-0"), frames)
	}
}

// A program that started late and fails its readiness probe is read: Ready is not what says it is up.
func TestAPodThatStartsLateAndIsNotReadyIsRead(t *testing.T) {
	shortStartWait(t)
	var first firstRead
	up := func() bool { return first.since() > 5*time.Second }
	api := &reviewAPI{hits: map[string]int{}}
	api.pods = func() string {
		if up() {
			return podAs("web-0", "StatefulSet", madeBefore, "Running", isUp, false, 0, false)
		}
		return podAs("web-0", "StatefulSet", madeBefore, "Pending", `{"waiting":{"reason":"ContainerCreating"}}`, false, 0, false)
	}
	api.log = func(_ string, _ int, w http.ResponseWriter, r *http.Request) {
		first.mark()
		if !up() {
			refuseStarting(w, "ContainerCreating")
			return
		}
		fmt.Fprint(w, "2026-12-19T10:00:01.000000000Z one\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}
	if frames := againServeAlone(t, api, nil)(99, 25*time.Second); textsOf(frames) != "one" {
		t.Fatalf("lines %q, want one (%+v)", textsOf(frames), frames)
	}
}

// slowlyReplaced is web-0 whose app container ends at once and which goes 12 s later, when its replacement is made.
func slowlyReplaced() *reviewAPI {
	var first firstRead
	var made atomic.Value
	api := &reviewAPI{hits: map[string]int{}}
	api.pods = func() string {
		if first.since() > 12*time.Second {
			made.CompareAndSwap(nil, time.Now().UTC().Format(time.RFC3339))
			return podAs("web-0", "StatefulSet", made.Load().(string), "Running", isUp, true, 0, false)
		}
		return podAs("web-0", "StatefulSet", madeBefore, "Running", `{"terminated":{"exitCode":0,"reason":"Completed"}}`, false, 0, first.since() > 0)
	}
	api.log = func(_ string, hit int, w http.ResponseWriter, r *http.Request) {
		first.mark()
		fmt.Fprintf(w, "2026-12-19T10:00:0%d.000000000Z pod-%d\n", hit, hit)
		w.(http.Flusher).Flush()
		if hit > 1 {
			<-r.Context().Done()
		}
	}
	return api
}

// A pod that takes its time to go (a sidecar, a preStop) after its container ended: the pod that replaces it is followed.
func TestTheReplacementOfASlowlyTerminatingPodIsFollowed(t *testing.T) {
	if frames := againServe(t, slowlyReplaced(), nil)(99, 35*time.Second); textsOf(frames) != "pod-1,pod-2" {
		t.Fatalf("lines %s, want pod-1,pod-2 (%+v)", textsOf(frames), frames)
	}
}

// One pod of twelve in a crash loop, with ten places: it keeps its place, and the screen is told it is looked for.
func TestACrashLoopingPodOfTwelveKeepsItsPlace(t *testing.T) {
	var first firstRead
	api := &reviewAPI{hits: map[string]int{}}
	api.pods = func() string {
		crash := podStateOf("web-crash", 3, inBackoff)
		if first.since() > 12*time.Second {
			crash = podAs("web-crash", "StatefulSet", madeBefore, "Running", isUp, true, 4, false)
		}
		out := []string{crash}
		for i := 0; i < 11; i++ {
			out = append(out, podAs(fmt.Sprintf("web-%02d", i), "StatefulSet", madeBefore, "Running", isUp, true, 0, false))
		}
		return strings.Join(out, ",")
	}
	api.log = func(pod string, hit int, w http.ResponseWriter, r *http.Request) {
		first.mark()
		fmt.Fprintf(w, "2026-12-19T10:00:0%d.000000000Z %s-run-%d\n", hit, pod, hit)
		w.(http.Flusher).Flush()
		if pod != "web-crash" || hit > 1 {
			<-r.Context().Done()
		}
	}
	frames := againServe(t, api, nil)(99, 40*time.Second)
	if !strings.Contains(textsOf(frames), "web-crash-run-2") {
		t.Errorf("the new run of the crash-looping pod is not followed: %s", textsOf(frames))
	}
	if got := strings.Join(lookingIn(frames), " "); got != `null ["web-crash"] null` {
		t.Errorf("looked for, as told: %s, want web-crash from its end to its new run", got)
	}
	if n := api.reads("web-09") + api.reads("web-10"); n != 0 {
		t.Errorf("a pod past the ten was read %d times", n)
	}
}

// Two pods of eleven crash, the second while the look for the first is made: it keeps its place, so the pod past the ten
// does not take it and both are read again.
func TestAPodThatEndsDuringALookKeepsItsPlace(t *testing.T) {
	var first firstRead
	const lateEnd = 7 * time.Second // the look begins 2 s after the first end and, with no rows kept here, lasts 5 s or more
	api := &reviewAPI{hits: map[string]int{}}
	api.pods = func() string {
		var out []string
		for i := 0; i < 11; i++ {
			name, made, crash := fmt.Sprintf("web-%02d", i), madeBefore, map[int]time.Duration{0: time.Millisecond, 1: lateEnd}[i]
			if i == 10 {
				made = "2026-12-19T09:00:00Z" // the last of the list, past the ten
			}
			switch {
			case crash > 0 && first.since() > 25*time.Second:
				out = append(out, podAs(name, "StatefulSet", made, "Running", isUp, true, 1, false))
			case crash > 0 && first.since() >= crash:
				out = append(out, podAs(name, "StatefulSet", made, "Running", inBackoff, false, 0, false))
			default:
				out = append(out, podAs(name, "StatefulSet", made, "Running", isUp, true, 0, false))
			}
		}
		return strings.Join(out, ",")
	}
	api.log = func(pod string, hit int, w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "2026-12-19T10:00:0%d.000000000Z %s-run-%d\n", hit, pod, hit)
		w.(http.Flusher).Flush()
		switch {
		case hit == 1 && pod == "web-00":
			first.mark()
		case hit == 1 && pod == "web-01":
			for first.since() < lateEnd && r.Context().Err() == nil {
				time.Sleep(50 * time.Millisecond)
			}
		default:
			<-r.Context().Done()
		}
	}
	got := textsOf(againServe(t, api, nil)(99, 80*time.Second))
	for _, want := range []string{"web-00-run-2", "web-01-run-2"} {
		if !strings.Contains(got, want) {
			t.Errorf("%s was not read: %s", want, got)
		}
	}
	if n := api.reads("web-10"); n != 0 {
		t.Errorf("the pod past the ten was read %d times", n)
	}
}

// The pods the person chose are followed again as the others are, and no other pod joins.
func TestAChosenPodInACrashLoopIsFollowedAgain(t *testing.T) {
	var first firstRead
	api := &reviewAPI{hits: map[string]int{}}
	api.pods = func() string {
		a := podStateOf("web-a", 1, inBackoff)
		if first.since() > 3*time.Second {
			a = podAs("web-a", "StatefulSet", madeBefore, "Running", isUp, true, 2, false)
		}
		return a + "," + podAs("web-b", "StatefulSet", madeBefore, "Running", isUp, true, 0, false)
	}
	api.log = func(pod string, hit int, w http.ResponseWriter, r *http.Request) {
		first.mark()
		fmt.Fprintf(w, "2026-12-19T10:00:0%d.000000000Z %s-run-%d\n", hit, pod, hit)
		w.(http.Flusher).Flush()
		if hit > 1 || pod == "web-b" {
			<-r.Context().Done()
		}
	}
	_, srv := againHandler(t, api, nil)
	t.Parallel()
	frames, stop := mergedFrames(t, srv, "container=app&pods=web-a", 99, 25*time.Second)
	stop()
	if textsOf(frames) != "web-a-run-1,web-a-run-2" {
		t.Fatalf("lines %s, want both runs of web-a and nothing of web-b", textsOf(frames))
	}
}

// Another pod is replaced while one waits out a long backoff: the new pod joins in seconds, not at the next far look.
func TestANewPodJoinsSoonWhileAnotherPodWaits(t *testing.T) {
	var first firstRead
	var made atomic.Value
	var replaced, joined atomic.Int64
	api := &reviewAPI{hits: map[string]int{}}
	api.pods = func() string {
		a, born := podStateOf("web-a", 3, inBackoff), madeBefore
		if at := replaced.Load(); at > 0 && time.Now().UnixMilli()-at < 500 {
			return a + "," + podAs("web-b", "StatefulSet", madeBefore, "Running", justCrashed, false, 0, true)
		} else if at > 0 {
			made.CompareAndSwap(nil, time.Now().UTC().Format(time.RFC3339))
			born = made.Load().(string)
		}
		return a + "," + podAs("web-b", "StatefulSet", born, "Running", isUp, true, 0, false)
	}
	api.log = func(pod string, hit int, w http.ResponseWriter, r *http.Request) {
		first.mark()
		fmt.Fprintf(w, "2026-12-19T10:00:0%d.000000000Z %s-run-%d\n", hit, pod, hit)
		w.(http.Flusher).Flush()
		switch {
		case pod == "web-a":
			return
		case hit == 1:
			select {
			case <-r.Context().Done():
				return
			case <-time.After(56 * time.Second): // the looks for web-a are 32 s apart by now
			}
			replaced.Store(time.Now().UnixMilli())
			return
		}
		joined.CompareAndSwap(0, time.Now().UnixMilli())
		<-r.Context().Done()
	}
	againServe(t, api, nil)(99, 75*time.Second)
	if joined.Load() == 0 || joined.Load()-replaced.Load() > 11000 {
		t.Fatalf("the new web-b was read %d ms after the old one ended, want a few seconds (2 to 5, and 4 for the stand-in's informers)", joined.Load()-replaced.Load())
	}
}

// The row of a pod that comes back cannot be stored: no line of it is sent, and it is read once the store takes rows again.
func TestAPodWhoseRowCouldNotBeStoredIsReadOnceItCan(t *testing.T) {
	var first firstRead
	api := &reviewAPI{hits: map[string]int{}}
	api.pods = func() string {
		if first.since() > time.Second {
			return podAs("web-0", "StatefulSet", madeBefore, "Running", isUp, true, 2, false)
		}
		return podStateOf("web-0", 1, inBackoff)
	}
	store := &againAudit{}
	api.log = func(_ string, hit int, w http.ResponseWriter, r *http.Request) {
		first.mark()
		store.refuse.Store(hit == 1)
		fmt.Fprintf(w, "2026-12-19T10:00:0%d.000000000Z run-%d\n", hit, hit)
		w.(http.Flusher).Flush()
		if hit > 1 {
			<-r.Context().Done()
		}
	}
	h, srv := againHandler(t, api, nil)
	store.lockedAudit = h.auditStore.(*lockedAudit)
	h.auditStore = store
	t.Parallel()
	frames, stop := mergedFrames(t, srv, "container=app", 99, 35*time.Second)
	stop()
	if store.refused.Load() != 1 || textsOf(frames) != "run-1,run-2" {
		t.Fatalf("%d rows refused, lines %s: want one refused and then run-2", store.refused.Load(), textsOf(frames))
	}
}

// againAudit refuses one row while refuse is on, then takes them again.
type againAudit struct {
	*lockedAudit
	refuse  atomic.Bool
	refused atomic.Int32
}

func (a *againAudit) Write(ctx context.Context, rec audit.Record) (int64, error) {
	if a.refuse.CompareAndSwap(true, false) {
		a.refused.Add(1)
		return 0, errors.New("the store takes no row")
	}
	return a.lockedAudit.Write(ctx, rec)
}

// A pod replaced at once under its name: its reader sees by the time the pod was made that its own is gone, where it took the
// new one for its own and the new one's lines came twice, from it and from the reader that joined.
func TestAPodReplacedAtOnceIsReadByOneReader(t *testing.T) {
	var first firstRead
	var made atomic.Value
	api := &reviewAPI{hits: map[string]int{}}
	api.pods = func() string {
		born := madeBefore
		if first.since() > 0 {
			made.CompareAndSwap(nil, time.Now().UTC().Format(time.RFC3339))
			born = made.Load().(string)
		}
		// another pod in a crash loop: the pods are looked for while web-0 is read
		return podAs("web-0", "StatefulSet", born, "Running", isUp, true, 0, false) + "," + podStateOf("web-z", 3, inBackoff)
	}
	api.log = func(pod string, hit int, w http.ResponseWriter, r *http.Request) {
		if pod == "web-z" {
			return
		}
		first.mark()
		if hit == 1 {
			time.Sleep(50 * time.Millisecond)
			fmt.Fprint(w, "2026-12-19T10:00:01.000000000Z old\n")
			return
		}
		fmt.Fprint(w, "2026-12-19T10:00:02.000000000Z new\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}
	frames := againServe(t, api, nil)(99, 22*time.Second)
	if textsOf(frames) != "old,new" || api.reads("web-0") != 2 {
		t.Fatalf("%d reads, lines %s: want old,new once each (%+v)", api.reads("web-0"), textsOf(frames), frames)
	}
}

// A log cut at random places and read again from the second of its last line, many lines a second, the same line often.
func TestNoLineIsLostNorSentTwiceWhereverTheLogIsCut(t *testing.T) {
	for _, back := range []bool{false, true} {
		lost, twice, rounds := 0, 0, 0
		for seed := int64(0); seed < 300; seed++ {
			rnd := rand.New(rand.NewSource(seed))
			at := time.Date(2026, 12, 19, 10, 0, 0, 0, time.UTC)
			var file []string
			var times []time.Time
			for i := 0; i < 400; i++ {
				at = at.Add(time.Duration(rnd.Intn(3)) * 5 * time.Millisecond) // many of one stamp
				ts := at
				if back && rnd.Intn(10) == 0 {
					ts = at.Add(-time.Duration(rnd.Intn(2000)) * time.Microsecond) // stdout and stderr, stamped apart
				}
				file = append(file, ts.Format(time.RFC3339Nano)+" "+[]string{"a", "b", "tick"}[rnd.Intn(3)])
				times = append(times, ts)
			}
			seen := newMergedSeen()
			want, got := map[string]int{}, map[string]int{}
			written := 0
			for written < len(file) {
				from := time.Time{}
				if !seen.last.IsZero() {
					from = seen.from()
					seen.replay()
				}
				cut := min(len(file), written+1+rnd.Intn(60))
				for i := 0; i < cut; i++ {
					if times[i].Before(from) {
						continue
					}
					if seen.take(file[i]) {
						got[file[i]]++
					}
				}
				written = cut
				rounds++
			}
			for _, l := range file {
				want[l]++
			}
			for l, n := range want {
				if d := n - got[l]; d > 0 {
					lost += d
				} else {
					twice -= d
				}
			}
		}
		if lost > 0 || twice > 0 {
			t.Errorf("stamps going back a little: %v, %d reads of 300 logs of 400 lines: %d lines lost, %d twice", back, rounds, lost, twice)
		}
	}
}

// A container that ended is looked for only where the pod may start it again.
func TestMayRunAgain(t *testing.T) {
	ended := func(code int32) corev1.ContainerState {
		return corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{ExitCode: code}}
	}
	waiting := corev1.ContainerState{Waiting: &corev1.ContainerStateWaiting{Reason: "CrashLoopBackOff"}}
	always := corev1.ContainerRestartPolicyAlways
	for _, c := range []struct {
		name   string
		policy corev1.RestartPolicy
		state  corev1.ContainerState
		change func(*corev1.Pod)
		want   bool
	}{
		{"a Deployment's container that exited 0", corev1.RestartPolicyAlways, ended(0), nil, true},
		{"one that failed for good", corev1.RestartPolicyNever, ended(1), nil, false},
		{"a Job's that is done", corev1.RestartPolicyOnFailure, ended(0), nil, false},
		{"a Job's that failed and is tried again", corev1.RestartPolicyOnFailure, ended(1), nil, true},
		{"one in its backoff", corev1.RestartPolicyAlways, waiting, nil, true},
		{"one of a pod being deleted", corev1.RestartPolicyAlways, waiting, func(p *corev1.Pod) { p.DeletionTimestamp = &metav1.Time{Time: time.Now()} }, false},
		{"one that never started in a pod that failed", corev1.RestartPolicyNever, waiting, func(p *corev1.Pod) { p.Status.Phase = corev1.PodFailed }, false},
		{"an init container that is done", corev1.RestartPolicyAlways, ended(0), asInit, false},
		{"a sidecar in a pod that restarts nothing", corev1.RestartPolicyNever, ended(0), func(p *corev1.Pod) { asInit(p); p.Spec.InitContainers[0].RestartPolicy = &always }, true},
	} {
		p := &corev1.Pod{
			Spec:   corev1.PodSpec{RestartPolicy: c.policy, Containers: []corev1.Container{{Name: "app"}}},
			Status: corev1.PodStatus{Phase: corev1.PodRunning, ContainerStatuses: []corev1.ContainerStatus{{Name: "app", State: c.state}}},
		}
		if c.change != nil {
			c.change(p)
		}
		if got := mayRunAgain(p, "app"); got != c.want {
			t.Errorf("%s: may run again %v, want %v", c.name, got, c.want)
		}
	}
}

// asInit makes the pod's container one of its init containers.
func asInit(p *corev1.Pod) {
	p.Spec.InitContainers, p.Spec.Containers = p.Spec.Containers, nil
	p.Status.InitContainerStatuses, p.Status.ContainerStatuses = p.Status.ContainerStatuses, nil
}
