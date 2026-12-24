package handler

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/streamcap"
)

// twoViews is a cluster whose list may be behind the pod's own read, with a resourceVersion for each state.
type twoViews struct {
	mu   sync.Mutex
	list func() []string                 // what the list says
	get  func(name string) (int, string) // what one read of a pod says
	log  func(pod string, hit int, w http.ResponseWriter, r *http.Request)
	hits map[string]int
	gets map[string]int
}

func (c *twoViews) serve(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	last := parts[len(parts)-1]
	switch {
	case last == "pods":
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"kind":"PodList","apiVersion":"v1","metadata":{},"items":[%s]}`, strings.Join(c.list(), ","))
	case last == "log":
		pod := parts[len(parts)-2]
		c.mu.Lock()
		c.hits[pod]++
		hit := c.hits[pod]
		c.mu.Unlock()
		c.log(pod, hit, w, r)
	case len(parts) > 1 && parts[len(parts)-2] == "pods":
		c.mu.Lock()
		c.gets[last]++
		c.mu.Unlock()
		code, body := c.get(last)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(code)
		fmt.Fprint(w, body)
	default:
		http.NotFound(w, r)
	}
}

func (c *twoViews) n(m map[string]int, k string) int { c.mu.Lock(); defer c.mu.Unlock(); return m[k] }

func serveViews(t *testing.T, c *twoViews, kind string) (*Handler, *lockedAudit, *httptest.Server) {
	c.hits, c.gets = map[string]int{}, map[string]int{}
	var version atomic.Int32
	h, store := liveHandler(t, c.serve, &version)
	h.streamCaps = streamcap.New(0, 20)
	return h, store, streamServer(t, func(w http.ResponseWriter, r *http.Request) { h.WorkloadLogsSSE(w, asWorkload(r, kind, "web")) })
}

func podAt(rv int, name, created, phase string, deleting bool, statuses ...string) string {
	del := ""
	if deleting {
		del = `"deletionTimestamp":"2026-12-19T10:30:00Z","deletionGracePeriodSeconds":30,`
	}
	var specs []string
	for _, s := range statuses {
		specs = append(specs, s[:strings.Index(s, ",")]+"}")
	}
	return fmt.Sprintf(`{"metadata":{"name":%q,"namespace":"apps","resourceVersion":"%d",%s"creationTimestamp":%q,"ownerReferences":[{"apiVersion":"apps/v1","kind":"StatefulSet","name":"web","controller":true}]},"spec":{"restartPolicy":"Always","containers":[%s]},"status":{"phase":%q,"containerStatuses":[%s]}}`, name, rv, del, created, strings.Join(specs, ","), phase, strings.Join(statuses, ","))
}

func appAs(name string, ready bool, restarts int, state string) string {
	return fmt.Sprintf(`{"name":%q,"ready":%v,"restartCount":%d,"state":%s}`, name, ready, restarts, state)
}

const podGone = `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404,"message":"pods \"web-0\" not found"}`

func writeLine(w http.ResponseWriter, s int, text string) {
	fmt.Fprintf(w, "2026-12-19T10:00:%02d.000000000Z %s\n", s, text)
	w.(http.Flusher).Flush()
}

// writeNewPod writes the new pod's five lines, those from sinceTime on as the kubelet does.
func writeNewPod(w http.ResponseWriter, r *http.Request) {
	since, _ := time.Parse(time.RFC3339, r.URL.Query().Get("sinceTime"))
	for i := 0; i < 5; i++ {
		if at := time.Date(2026, 12, 19, 10, 0, 10+i, 0, time.UTC); !at.Before(since) {
			writeLine(w, 10+i, fmt.Sprintf("new-%d", i))
		}
	}
	w.(http.Flusher).Flush()
}

// The list is behind by 16 s (the informer's watch is opened again after the API server went away) while the pod itself says
// it waits in a crash loop. It is still looked for.
func TestAListBehindThePodDoesNotEndTheLook(t *testing.T) {
	var first firstRead
	old := podAt(10, "web-0", madeBefore, "Running", false, appAs("app", true, 0, isUp))
	backoff := podAt(12, "web-0", madeBefore, "Running", false, appAs("app", false, 0, inBackoff))
	again := podAt(14, "web-0", madeBefore, "Running", false, appAs("app", true, 1, isUp))
	c := &twoViews{}
	c.list = func() []string {
		switch s := first.since(); {
		case s < 16*time.Second: // the first look is some 10 s after the end here: 5 s, and 5 s that the rows wait for a cache this API never fills
			return []string{old}
		case s < 20*time.Second:
			return []string{backoff}
		}
		return []string{again}
	}
	c.get = func(string) (int, string) {
		if first.since() > 20*time.Second {
			return 200, again
		}
		return 200, backoff
	}
	c.log = func(_ string, hit int, w http.ResponseWriter, r *http.Request) {
		first.mark()
		writeLine(w, hit, fmt.Sprintf("run-%d", hit))
		if hit > 1 {
			<-r.Context().Done()
		}
	}
	_, _, srv := serveViews(t, c, "StatefulSet")
	t.Parallel()
	frames, stop := mergedFrames(t, srv, "container=app", 99, 50*time.Second)
	defer stop()
	if textsOf(frames) != "run-1,run-2" {
		t.Errorf("lines %s, want run-1,run-2", textsOf(frames))
	}
}

// A rollout: the container of the old web-0 ends, one read of the pod still says Running (the kubelet has not told its end
// yet), and 3 s later the name is the new pod's: its log is opened by the old pod's reader. Then the new program crashes once.
func TestAReaderThatCrossedToTheNewPodSendsNoLineTwice(t *testing.T) {
	var first firstRead
	made := time.Now().Add(6 * time.Second).UTC().Format(time.RFC3339)
	oldUp := podAt(10, "web-0", madeBefore, "Running", false, appAs("app", true, 0, isUp))
	newUp := podAt(20, "web-0", made, "Running", false, appAs("app", true, 0, isUp))
	now := func() string {
		if first.since() > 1500*time.Millisecond {
			return newUp
		}
		return oldUp
	}
	c := &twoViews{list: func() []string { return []string{now()} }, get: func(string) (int, string) { return 200, now() }}
	c.log = func(_ string, hit int, w http.ResponseWriter, r *http.Request) {
		first.mark()
		if hit == 1 {
			writeLine(w, 1, "old")
			return
		}
		writeNewPod(w, r)
		if hit == 2 {
			time.Sleep(2 * time.Second) // the connection is cut, the program runs on
			return
		}
		<-r.Context().Done()
	}
	_, _, srv := serveViews(t, c, "StatefulSet")
	t.Parallel()
	frames, stop := mergedFrames(t, srv, "container=app", 99, 30*time.Second)
	defer stop()
	seen := map[string]int{}
	twice := 0
	for _, x := range frameTexts(frames) {
		if seen[x]++; seen[x] == 2 {
			twice++
		}
	}
	if twice > 0 {
		t.Errorf("%d lines of the new pod came twice: %s", twice, textsOf(frames))
	}
}

// The log of a pod on a node that was just made cannot be opened at first (500, "tls: internal error": the kubelet's
// serving certificate is not signed yet); it opens 4 s later. The pod runs and is not Ready for a while.
func TestAJoiningPodWhoseLogOpensALittleLaterIsRead(t *testing.T) {
	var first, newFirst firstRead
	made := time.Now().Add(8 * time.Second).UTC().Format(time.RFC3339)
	c := &twoViews{}
	c.list = func() []string {
		if first.since() == 0 {
			return []string{podAt(10, "web-0", madeBefore, "Running", false, appAs("app", true, 0, isUp))}
		}
		if newFirst.since() > 12*time.Second {
			return []string{podAt(22, "web-0", made, "Running", false, appAs("app", true, 0, isUp))}
		}
		return []string{podAt(20, "web-0", made, "Running", false, appAs("app", false, 0, isUp))}
	}
	c.get = func(string) (int, string) { return 200, c.list()[0] }
	c.log = func(_ string, hit int, w http.ResponseWriter, r *http.Request) {
		if hit == 1 {
			writeLine(w, 1, "old")
			first.mark()
			return
		}
		newFirst.mark()
		if newFirst.since() < 4*time.Second {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(500)
			fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"InternalError","code":500,"message":"Get \"https://10.0.0.9:10250/containerLogs/apps/web-0/app\": remote error: tls: internal error"}`)
			return
		}
		writeLine(w, 2, "new")
		<-r.Context().Done()
	}
	_, _, srv := serveViews(t, c, "StatefulSet")
	t.Parallel()
	frames, stop := mergedFrames(t, srv, "container=app", 99, 45*time.Second)
	defer stop()
	if textsOf(frames) != "old,new" {
		t.Errorf("lines %s, want old,new", textsOf(frames))
	}
}

// The read of a pod that ended hangs: the lines of another pod come as they are written.
func TestALookHoldsNoOtherPodsLines(t *testing.T) {
	var first firstRead
	c := &twoViews{}
	c.list = func() []string {
		return []string{podAt(int(first.since()/time.Second)+10, "web-a", madeBefore, "Running", false, appAs("app", false, 1, inBackoff)), podAt(5, "web-b", madeBefore, "Running", false, appAs("app", true, 0, isUp))}
	}
	c.get = func(string) (int, string) {
		if first.since() > time.Second {
			time.Sleep(8 * time.Second)
		}
		return 200, c.list()[0]
	}
	c.log = func(pod string, _ int, w http.ResponseWriter, r *http.Request) {
		first.mark()
		writeLine(w, 1, pod)
		if pod == "web-a" {
			return
		}
		for {
			select {
			case <-r.Context().Done():
				return
			case <-time.After(100 * time.Millisecond):
				fmt.Fprintf(w, "%s tick\n", time.Now().UTC().Format(time.RFC3339Nano))
				w.(http.Flusher).Flush()
			}
		}
	}
	_, _, srv := serveViews(t, c, "StatefulSet")
	t.Parallel()
	resp, err := http.Get(srv.URL + "/x?container=app")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var worst time.Duration
	slow := 0
	last := time.Now()
	buf := make([]byte, 4096)
	end := time.Now().Add(40 * time.Second)
	started := false
	for time.Now().Before(end) {
		n, err := resp.Body.Read(buf)
		if err != nil {
			break
		}
		if !strings.Contains(string(buf[:n]), "tick") {
			continue
		}
		if started {
			gap := time.Since(last)
			worst = max(worst, gap)
			if gap > time.Second {
				slow++
			}
		}
		started, last = true, time.Now()
	}
	if !started || worst > 2*time.Second {
		t.Errorf("lines every 100 ms: the longest wait %.1f s, %d waits over 1 s in 40 s: a look holds the other pods' lines", worst.Seconds(), slow)
	}
}

// The followed container ended for good (exit 0, restartPolicy Never) and a sidecar runs on.
func TestAContainerThatWillNotRunAgainIsNotLookedFor(t *testing.T) {
	done := strings.Replace(podAt(10, "web-0", madeBefore, "Running", false, appAs("app", false, 0, `{"terminated":{"exitCode":0,"reason":"Completed"}}`), appAs("proxy", true, 0, isUp)), `"Always"`, `"Never"`, 1)
	c := &twoViews{list: func() []string { return []string{done} }, get: func(string) (int, string) { return 200, done }}
	c.log = func(_ string, _ int, w http.ResponseWriter, _ *http.Request) { writeLine(w, 1, "one") }
	_, _, srv := serveViews(t, c, "StatefulSet")
	t.Parallel()
	frames, stop := mergedFrames(t, srv, "container=app", 99, 25*time.Second)
	defer stop()
	if n := len(frames); n == 0 || frames[n-1].event != "finish" {
		t.Errorf("not finished 20 s after its end: it is said to be looked for")
	}
}

// A pod that changes all the time while it waits (each look finds another resourceVersion) and one that does not: the reads.
func TestAPodThatDoesNotChangeIsReadOnce(t *testing.T) {
	pod := podAt(10, "web-0", madeBefore, "Running", false, appAs("app", false, 3, inBackoff))
	c := &twoViews{list: func() []string { return []string{pod} }, get: func(string) (int, string) { return 200, pod }}
	c.log = func(_ string, _ int, w http.ResponseWriter, _ *http.Request) { writeLine(w, 1, "one") }
	_, store, srv := serveViews(t, c, "StatefulSet")
	t.Parallel()
	frames, stop := mergedFrames(t, srv, "container=app", 99, 45*time.Second)
	defer stop()
	store.mu.Lock()
	rows := len(store.rows)
	store.mu.Unlock()
	if c.n(c.gets, "web-0") != 2 || c.n(c.hits, "web-0") != 1 || rows != 1 {
		t.Errorf("40 s in backoff: %d reads of the pod (want 2: at its end and the first look), %d of its log, %d rows, %d frames", c.n(c.gets, "web-0"), c.n(c.hits, "web-0"), rows, len(frames))
	}
}

// A rollout whose new version crashes: web-0 is replaced, its container is being made for some seconds (the old pod's reader
// waits for it: same name), it writes five lines and crashes, and then waits in its backoff. The kubelet gives the log of
// the run that crashed while it waits.
func TestARolloutWhoseNewPodCrashesSendsItsLinesOnce(t *testing.T) {
	var first, crashed firstRead
	made := time.Now().Add(6 * time.Second).UTC().Format(time.RFC3339)
	now := func() string {
		switch s := first.since(); {
		case s < 1500*time.Millisecond:
			return podAt(10, "web-0", madeBefore, "Running", false, appAs("app", true, 0, isUp))
		case crashed.since() > 0:
			return podAt(23, "web-0", made, "Running", false, appAs("app", false, 0, inBackoff))
		case s < 7*time.Second:
			return podAt(20, "web-0", made, "Pending", false, appAs("app", false, 0, `{"waiting":{"reason":"ContainerCreating"}}`))
		}
		return podAt(21, "web-0", made, "Running", false, appAs("app", true, 0, isUp))
	}
	c := &twoViews{list: func() []string { return []string{now()} }, get: func(string) (int, string) { return 200, now() }}
	c.log = func(_ string, hit int, w http.ResponseWriter, r *http.Request) {
		if hit == 1 {
			writeLine(w, 1, "old")
			first.mark()
			return
		}
		if first.since() < 7*time.Second {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(400)
			fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"BadRequest","code":400,"message":"container \"app\" in pod \"web-0\" is waiting to start: ContainerCreating"}`)
			return
		}
		writeNewPod(w, r)
		time.Sleep(time.Second)
		crashed.mark()
	}
	_, _, srv := serveViews(t, c, "StatefulSet")
	t.Parallel()
	frames, stop := mergedFrames(t, srv, "container=app", 99, 45*time.Second)
	defer stop()
	if got := textsOf(frames); got != "old,new-0,new-1,new-2,new-3,new-4" {
		t.Errorf("lines %s", got)
	}
}

// The same with a new pod of another name (a Deployment's rollout): the old pod ends and the new one's log opens 4 s late.
func TestANewPodOfAnotherNameWhoseLogOpensLateIsRead(t *testing.T) {
	var first, newFirst firstRead
	made := time.Now().Add(6 * time.Second).UTC().Format(time.RFC3339)
	c := &twoViews{}
	c.list = func() []string {
		if first.since() == 0 {
			return []string{podAt(10, "web-a", madeBefore, "Running", false, appAs("app", true, 0, isUp))}
		}
		return []string{podAt(20, "web-b", made, "Running", false, appAs("app", newFirst.since() > 12*time.Second, 0, isUp))}
	}
	c.get = func(name string) (int, string) {
		if name == "web-a" {
			return 404, podGone
		}
		return 200, c.list()[0]
	}
	c.log = func(pod string, _ int, w http.ResponseWriter, r *http.Request) {
		if pod == "web-a" {
			writeLine(w, 1, "old")
			first.mark()
			return
		}
		newFirst.mark()
		if newFirst.since() < 4*time.Second {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(500)
			fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"InternalError","code":500,"message":"remote error: tls: internal error"}`)
			return
		}
		writeLine(w, 2, "new")
		<-r.Context().Done()
	}
	_, _, srv := serveViews(t, c, "StatefulSet")
	t.Parallel()
	frames, stop := mergedFrames(t, srv, "container=app", 99, 45*time.Second)
	defer stop()
	if got := textsOf(frames); got != "old,new" {
		t.Errorf("lines %s, want old,new", got)
	}
}
