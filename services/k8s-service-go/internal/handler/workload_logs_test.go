package handler

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/streamcap"
)

// asWorkload is asAccount for the workload route: namespace apps, the kind and name named.
func asWorkload(r *http.Request, kind, name string) *http.Request {
	r = asAccount(r, "apps", "resource.pod.read")
	rc := chi.RouteContext(r.Context())
	rc.URLParams.Add("kind", kind)
	rc.URLParams.Add("name", name)
	return r
}

// workloadAPI is a cluster with the pods of Deployment web (ReplicaSet web-7d9) and one pod of another Deployment;
// each pod's log is its kubeletLog, held open as the kubelet does for a followed one. A pod in broken answers 500.
type workloadAPI struct {
	logs   map[string]*kubeletLog
	broken map[string]bool
	reads  atomic.Int32
}

func (a *workloadAPI) serve(w http.ResponseWriter, r *http.Request) {
	if strings.HasSuffix(r.URL.Path, "/pods") {
		var items []string
		for _, p := range []struct{ name, rs, hash string }{{"web-7d9-a", "web-7d9", "7d9"}, {"web-7d9-b", "web-7d9", "7d9"}, {"web-7d9-c", "web-7d9", "7d9"}, {"other-5c-x", "other-5c", "5c"}} {
			items = append(items, fmt.Sprintf(`{"metadata":{"name":%q,"namespace":"apps","generateName":%q,"labels":{"pod-template-hash":%q},"creationTimestamp":"2026-12-19T10:00:00Z","ownerReferences":[{"apiVersion":"apps/v1","kind":"ReplicaSet","name":%q,"controller":true}]},"spec":{"containers":[{"name":"app"}]},"status":{"phase":"Running","containerStatuses":[{"name":"app","ready":true}]}}`,
				p.name, p.rs+"-", p.hash, p.rs))
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprintf(w, `{"kind":"PodList","apiVersion":"v1","metadata":{},"items":[%s]}`, strings.Join(items, ","))
		return
	}
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	if len(parts) >= 2 && parts[len(parts)-1] == "log" {
		pod := parts[len(parts)-2]
		a.reads.Add(1)
		if a.broken[pod] {
			http.Error(w, "container app is not available", http.StatusInternalServerError)
			return
		}
		if k := a.logs[pod]; k != nil {
			k.serve(w, r)
			return
		}
	}
	http.NotFound(w, r)
}

// sseFrame is one event of the merged stream.
type sseFrame struct{ event, id, data string }

// mergedFrames reads the merged stream until it has n frames or the time is out.
func mergedFrames(t *testing.T, srv *httptest.Server, query string, n int, wait time.Duration) ([]sseFrame, func()) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/x?"+query, nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	frames := make(chan sseFrame, 256)
	go func() {
		defer close(frames)
		sc := bufio.NewScanner(resp.Body)
		var f sseFrame
		for sc.Scan() {
			line := sc.Text()
			switch {
			case strings.HasPrefix(line, "event: "):
				f.event = strings.TrimPrefix(line, "event: ")
			case strings.HasPrefix(line, "id: "):
				f.id = strings.TrimPrefix(line, "id: ")
			case strings.HasPrefix(line, "data: "):
				f.data = strings.TrimPrefix(line, "data: ")
			case line == "" && f.data != "":
				frames <- f
				f = sseFrame{}
			}
		}
	}()
	var got []sseFrame
	deadline := time.After(wait)
	for len(got) < n {
		select {
		case f, ok := <-frames:
			if !ok {
				return got, cancel
			}
			got = append(got, f)
		case <-deadline:
			return got, cancel
		}
	}
	return got, func() { cancel(); resp.Body.Close() }
}

func workloadHandler(t *testing.T, api *workloadAPI, perAccount int) (*Handler, *lockedAudit, *httptest.Server) {
	t.Helper()
	var version atomic.Int32
	h, store := liveHandler(t, api.serve, &version)
	h.streamCaps = streamcap.New(0, perAccount)
	srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) {
		h.WorkloadLogsSSE(w, asWorkload(r, "Deployment", "web"))
	})
	return h, store, srv
}

func twoPodLogs() *workloadAPI {
	a := &workloadAPI{logs: map[string]*kubeletLog{"web-7d9-a": {}, "web-7d9-b": {}, "web-7d9-c": {}}, broken: map[string]bool{}}
	a.logs["web-7d9-a"].add("2026-12-19T10:00:02.000000000Z a-two", "2026-12-19T10:00:04.000000000Z a-four")
	a.logs["web-7d9-b"].add("2026-12-19T10:00:01.000000000Z b-one", "2026-12-19T10:00:03.000000000Z b-three")
	return a
}

// The pods of a Deployment follow in one stream: the pods event names them by index, the first second's lines come in
// the order of their stamps, each line says its pod, its place and its stamp, and the pods of another workload are not in.
func TestWorkloadLogsMergeThePodsOfTheWorkloadByStamp(t *testing.T) {
	api := twoPodLogs()
	api.logs["web-7d9-c"].add("2026-12-19T10:00:05.000000000Z c-five")
	h, store, srv := workloadHandler(t, api, 20)
	frames, stop := mergedFrames(t, srv, "container=app&tail_lines=50", 6, 5*time.Second)
	defer stop()
	if len(frames) < 6 || frames[0].event != "pods" {
		t.Fatalf("frames %+v, want the pods event first and five lines", frames)
	}
	var pods struct {
		Pods []struct {
			I    int
			Name string
		} `json:"pods"`
		Total int `json:"total"`
	}
	if err := json.Unmarshal([]byte(frames[0].data), &pods); err != nil || pods.Total != 3 || len(pods.Pods) != 3 {
		t.Fatalf("pods event %q: %+v (%v), want the 3 pods of web and no other", frames[0].data, pods, err)
	}
	var texts []string
	for _, f := range frames[1:6] {
		if f.event != "" || f.id == "" {
			t.Fatalf("line frame %+v, want a plain message with the stamp as id", f)
		}
		fields := strings.SplitN(f.data, " ", 4)
		if len(fields) != 4 || !strings.HasPrefix(f.id, fields[2]+"#") {
			t.Fatalf("line %q: want <i> <n> <stamp> <text> and an id of that stamp", f.data)
		}
		texts = append(texts, fields[3])
	}
	if got := strings.Join(texts, ","); got != "b-one,a-two,b-three,a-four,c-five" {
		t.Fatalf("lines in order %s, want the order of their stamps", got)
	}
	rows := logReadRows(t, store)
	if len(rows) != 1 || rows[0]["container"] != "app" {
		t.Fatalf("audit rows %v, want one for the stream", rows)
	}
	if ps, _ := rows[0]["pods"].([]any); len(ps) != 3 {
		t.Fatalf("audit pods %v, want the three followed", rows[0]["pods"])
	}
	stop()
	waitOpen(t, h.streamCaps, "u1", streamcap.FollowedLog, 0)
}

// A pod that cannot be read says which pod and why, and that it is asked again; the others go on.
func TestWorkloadLogsOnePodFailingLeavesTheOthers(t *testing.T) {
	api := twoPodLogs()
	api.broken["web-7d9-b"] = true
	h, _, srv := workloadHandler(t, api, 20)
	frames, stop := mergedFrames(t, srv, "container=app&tail_lines=50", 4, 5*time.Second)
	defer stop()
	var failed, lines int
	for _, f := range frames {
		switch {
		case f.event == "pod" && strings.Contains(f.data, `"state":"retry"`) && strings.Contains(f.data, "not available"):
			failed++
		case f.event == "" && strings.Contains(f.data, "a-two"), f.event == "" && strings.Contains(f.data, "a-four"):
			lines++
		}
	}
	if failed != 1 || lines != 2 {
		t.Fatalf("frames %+v: want the failed pod told once with its reason and a's two lines", frames)
	}
	stop()
	waitOpen(t, h.streamCaps, "u1", streamcap.FollowedLog, 0)
}

// The places are taken for every pod at once or for none: a cap of two places refuses a Deployment of three pods before
// anything is read from a pod, and the refusal is told as the cap's event.
func TestWorkloadLogsTakeAllTheirPlacesOrNone(t *testing.T) {
	api := twoPodLogs()
	h, store, srv := workloadHandler(t, api, 2)
	frames, stop := mergedFrames(t, srv, "container=app", 1, 5*time.Second)
	defer stop()
	if len(frames) != 1 || frames[0].event != streamcap.Event || frames[0].data != streamcap.FollowedLogReason {
		t.Fatalf("frames %+v, want the stream-limit event", frames)
	}
	if n := api.reads.Load(); n != 0 {
		t.Fatalf("%d log reads for a refused stream, want none", n)
	}
	if got := h.streamCaps.Open("u1", streamcap.FollowedLog); got != 0 {
		t.Fatalf("%d places held after the refusal, want none", got)
	}
	if rows := store.failedRows("k8s.pod.logs.read"); len(rows) != 1 {
		t.Fatalf("failed rows %+v, want the refusal recorded once", rows)
	}
}

// Closing the stream leaves no reader: every place is given back and the pods' log requests end.
func TestWorkloadLogsLeaveNothingOpenWhenTheScreenCloses(t *testing.T) {
	api := twoPodLogs()
	h, _, srv := workloadHandler(t, api, 20)
	frames, stop := mergedFrames(t, srv, "container=app", 3, 5*time.Second)
	if len(frames) < 3 {
		t.Fatalf("frames %+v", frames)
	}
	waitOpen(t, h.streamCaps, "u1", streamcap.FollowedLog, 3)
	stop()
	waitOpen(t, h.streamCaps, "u1", streamcap.FollowedLog, 0)
	if total := h.streamCaps.Total(); total != 0 {
		t.Fatalf("%d places held after the close", total)
	}
}

// A chosen pod that is not one of the workload's is left out and the others are followed; none left is told as a refusal,
// and no other pod's log is read.
func TestWorkloadLogsLeaveOutAChosenPodThatIsGone(t *testing.T) {
	api := twoPodLogs()
	api.logs["other-5c-x"] = &kubeletLog{}
	h, _, srv := workloadHandler(t, api, 20)
	frames, stop := mergedFrames(t, srv, "container=app&pods=web-7d9-gone,other-5c-x,web-7d9-a", 3, 5*time.Second)
	if len(frames) < 3 || frames[0].event != "pods" || !strings.Contains(frames[1].data, "a-two") || strings.Contains(frames[0].data, `"name":"other`) {
		t.Fatalf("frames %+v, want web-7d9-a alone and its lines", frames)
	}
	stop()
	waitOpen(t, h.streamCaps, "u1", streamcap.FollowedLog, 0)
	if n := len(api.logs["other-5c-x"].asked()); n != 0 {
		t.Fatalf("another workload's pod was read %d times", n)
	}
	before := api.reads.Load()
	frames, stop = mergedFrames(t, srv, "container=app&pods=web-7d9-gone,other-5c-x", 1, 5*time.Second)
	defer stop()
	if len(frames) != 1 || frames[0].event != "refused" || !strings.Contains(frames[0].data, "none of the chosen pods") {
		t.Fatalf("frames %+v, want one refusal with its reason", frames)
	}
	if n := api.reads.Load() - before; n != 0 {
		t.Fatalf("%d log reads for a refused stream", n)
	}
}

// A kind that has no pods of its own, a missing container and a period outside the week are a 400.
func TestWorkloadLogsRefuseWhatTheyCannotFollow(t *testing.T) {
	api := twoPodLogs()
	var version atomic.Int32
	h, _ := liveHandler(t, api.serve, &version)
	h.streamCaps = streamcap.New(0, 20)
	for _, c := range []struct{ kind, query, want string }{
		{"Pod", "container=app", "cannot be followed together"},
		{"Deployment", "", "container is required"},
		{"Deployment", "container=app&since_seconds=604801", "since_seconds"},
		{"Deployment", "container=app&tail_lines=0", "tail_lines"},
	} {
		rec := httptest.NewRecorder()
		h.WorkloadLogsSSE(rec, asWorkload(httptest.NewRequest(http.MethodGet, "/x?"+c.query, nil), c.kind, "web"))
		if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), c.want) {
			t.Fatalf("%s?%s: %d %s, want 400 with %q", c.kind, c.query, rec.Code, rec.Body.String(), c.want)
		}
	}
	if n := api.reads.Load(); n != 0 {
		t.Fatalf("%d log reads for refused requests", n)
	}
}

// A caller without the pod read permission gets a plain 403, not a stream.
func TestWorkloadLogsNeedThePodReadPermission(t *testing.T) {
	api := twoPodLogs()
	var version atomic.Int32
	h, _ := liveHandler(t, api.serve, &version)
	rec := httptest.NewRecorder()
	r := asAccount(httptest.NewRequest(http.MethodGet, "/x?container=app", nil), "apps", "resource.pod.delete")
	rc := chi.RouteContext(r.Context())
	rc.URLParams.Add("kind", "Deployment")
	rc.URLParams.Add("name", "web")
	h.WorkloadLogsSSE(rec, r)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status %d, want 403", rec.Code)
	}
	if n := api.reads.Load(); n != 0 {
		t.Fatalf("%d log reads", n)
	}
}

// A stream whose audit row cannot be written sends no line and takes no place.
func TestWorkloadLogsWithoutAnAuditRowSendNoLine(t *testing.T) {
	api := twoPodLogs()
	var version atomic.Int32
	h, _ := liveHandler(t, api.serve, &version)
	h.auditStore = &failingAudit{}
	h.streamCaps = streamcap.New(0, 20)
	rec := httptest.NewRecorder()
	h.WorkloadLogsSSE(rec, asWorkload(httptest.NewRequest(http.MethodGet, "/x?container=app", nil), "Deployment", "web"))
	if strings.Contains(rec.Body.String(), "a-two") || strings.Contains(rec.Body.String(), "data: 0 ") {
		t.Fatalf("body %q holds a line", rec.Body.String())
	}
	if n := api.reads.Load(); n != 0 {
		t.Fatalf("%d log reads without an audit row", n)
	}
	if got := h.streamCaps.Total(); got != 0 {
		t.Fatalf("%d places held", got)
	}
}

// A one-time read of a pod's log asks the kubelet for the period and the times, and the audit row says the period.
func TestAPodLogReadTakesASincePeriodAndTimestamps(t *testing.T) {
	var mu sync.Mutex
	var asked []url.Values
	kubelet := func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		asked = append(asked, r.URL.Query())
		mu.Unlock()
		_, _ = w.Write([]byte("2026-12-19T10:00:00Z line\n"))
	}
	var version atomic.Int32
	h, store := liveHandler(t, kubelet, &version)
	rec := httptest.NewRecorder()
	h.GetPodLogs(rec, withLogFileContext(httptest.NewRequest(http.MethodGet, "/x?container=app&since_seconds=900&timestamps=true", nil), "apps", "resource.pod.read"))
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	mu.Lock()
	got := asked[0]
	mu.Unlock()
	if got.Get("sinceSeconds") != "900" || got.Get("timestamps") != "true" {
		t.Fatalf("kubelet asked %v, want sinceSeconds=900 and timestamps=true", got)
	}
	if rows := logReadRows(t, store); len(rows) != 1 || rows[0]["since_seconds"] != float64(900) {
		t.Fatalf("audit rows %v, want since_seconds 900", rows)
	}
	for _, bad := range []string{"0", "-5", "604801", "abc"} {
		rec := httptest.NewRecorder()
		h.GetPodLogs(rec, withLogFileContext(httptest.NewRequest(http.MethodGet, "/x?container=app&since_seconds="+bad, nil), "apps", "resource.pod.read"))
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("since_seconds=%s: status %d, want 400", bad, rec.Code)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if len(asked) != 1 {
		t.Fatalf("%d kubelet reads, want only the valid one", len(asked))
	}
}
