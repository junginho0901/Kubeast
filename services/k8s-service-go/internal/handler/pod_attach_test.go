package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/remotecommand"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

func attachPod(c corev1.Container, running bool) *corev1.Pod {
	c.Name = "app"
	p := &corev1.Pod{}
	p.Spec.Containers = []corev1.Container{c}
	p.Status.Phase = corev1.PodRunning
	st := corev1.ContainerStatus{Name: "app"}
	if running {
		st.State.Running = &corev1.ContainerStateRunning{}
	}
	p.Status.ContainerStatuses = []corev1.ContainerStatus{st}
	return p
}

func TestPlanAttach(t *testing.T) {
	for _, c := range []struct {
		name      string
		pod       *corev1.Pod
		container string
		status    int
	}{
		{"both opened", attachPod(corev1.Container{Stdin: true, TTY: true}, true), "app", 0},
		{"no stdin is Logs' job", attachPod(corev1.Container{TTY: true}, true), "app", http.StatusConflict},
		{"no tty is Logs' job", attachPod(corev1.Container{Stdin: true}, true), "app", http.StatusConflict},
		{"neither", attachPod(corev1.Container{}, true), "app", http.StatusConflict},
		{"stdinOnce ends the program", attachPod(corev1.Container{Stdin: true, StdinOnce: true, TTY: true}, true), "app", http.StatusConflict},
		{"not running", attachPod(corev1.Container{Stdin: true, TTY: true}, false), "app", http.StatusConflict},
		{"no such container", attachPod(corev1.Container{Stdin: true, TTY: true}, true), "other", http.StatusNotFound},
	} {
		t.Run(c.name, func(t *testing.T) {
			refusal := planAttach(c.pod, c.container)
			if c.status == 0 {
				if refusal != nil {
					t.Fatalf("refused: %+v", refusal)
				}
				return
			}
			if refusal == nil || refusal.status != c.status {
				t.Fatalf("refusal %+v, want status %d", refusal, c.status)
			}
		})
	}
}

// attachOpts is what PodAttachWS asks of the bridge for a container with a terminal and input.
var attachOpts = shellOptions{firstEnter: false, hangup: false, stdin: true, tty: true, bounded: true}

func bridgeWith(t *testing.T, fake remotecommand.Executor, opts shellOptions, held func() (context.Context, context.CancelCauseFunc)) (*websocket.Conn, <-chan error, context.CancelCauseFunc) {
	t.Helper()
	orig := newShellExecutor
	newShellExecutor = func(*rest.Config, *url.URL) (remotecommand.Executor, error) { return fake, nil }
	t.Cleanup(func() { newShellExecutor = orig })
	return bridgeServe(t, "/x", opts, held)
}

// bridgeServe is bridgeWith for an executor already installed: the window's stream is at path.
func bridgeServe(t *testing.T, path string, opts shellOptions, held func() (context.Context, context.CancelCauseFunc)) (*websocket.Conn, <-chan error, context.CancelCauseFunc) {
	t.Helper()
	done := make(chan error, 1)
	endCh := make(chan context.CancelCauseFunc, 1)
	up := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := up.Upgrade(w, r, nil)
		if err != nil {
			done <- err
			return
		}
		defer conn.Close()
		ctx, end := held()
		endCh <- end
		done <- streamShell(ctx, conn, readFrames(ctx, conn), &rest.Config{}, &url.URL{Path: path}, nil, "", opts)
	}))
	t.Cleanup(srv.Close)
	c, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	return c, done, <-endCh
}

func background() (context.Context, context.CancelCauseFunc) {
	return context.WithCancelCause(context.Background())
}

func waitDone(t *testing.T, done <-chan error) {
	t.Helper()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("streamShell: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("streamShell did not return")
	}
}

// The program was running before the window: what reaches it is what the person typed, however the window ends.
func TestAttachSendsTheProgramOnlyWhatThePersonTyped(t *testing.T) {
	withHangupGrace(t, 10*time.Second)
	t.Run("the browser closes", func(t *testing.T) {
		fake := &fakeExecutor{endOnEOT: true}
		c, done, _ := bridgeWith(t, fake, attachOpts, background)
		if ch, s := readFrame(t, c); ch != shellStderr || s != "ready" {
			t.Fatalf("first frame = %d %q", ch, s)
		}
		if err := c.WriteMessage(websocket.TextMessage, []byte("ls")); err != nil {
			t.Fatal(err)
		}
		if ch, s := readFrame(t, c); ch != shellStdout || s != "echo:ls" {
			t.Fatalf("echo = %d %q (no first Enter must be sent)", ch, s)
		}
		start := time.Now()
		c.Close()
		waitDone(t, done)
		if time.Since(start) > 2*time.Second {
			t.Fatal("the stream was held open after the browser left")
		}
		if got := fake.gotStdin(); !bytes.Equal(got, []byte("ls")) {
			t.Fatalf("the program was sent %q, want only %q", got, "ls")
		}
	})
	t.Run("the connection drops with nothing typed", func(t *testing.T) {
		fake := &fakeExecutor{}
		c, done, _ := bridgeWith(t, fake, attachOpts, background)
		readFrame(t, c)
		c.Close()
		waitDone(t, done)
		if got := fake.gotStdin(); len(got) != 0 {
			t.Fatalf("the program was sent %q", got)
		}
	})
	t.Run("the server leaves", func(t *testing.T) {
		fake := &fakeExecutor{}
		c, done, end := bridgeWith(t, fake, attachOpts, background)
		readFrame(t, c)
		if err := c.WriteMessage(websocket.TextMessage, []byte("a")); err != nil {
			t.Fatal(err)
		}
		readFrame(t, c)
		end(&auth.SessionEndError{Code: auth.SessionRevoked})
		waitDone(t, done)
		if got := fake.gotStdin(); !bytes.Equal(got, []byte("a")) {
			t.Fatalf("the program was sent %q, want only %q", got, "a")
		}
	})
}

func attachAPI(pod corev1.Pod) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/pods/web-0") {
			pod.APIVersion, pod.Kind = "v1", "Pod"
			pod.Name, pod.Namespace = "web-0", "apps"
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(pod)
			return
		}
		http.NotFound(w, r)
	}
}

// attachAPISeq answers the first read of the pod with first and every later one with later (nil: a 500).
func attachAPISeq(first corev1.Pod, later *corev1.Pod) http.HandlerFunc {
	var reads atomic.Int32
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || !strings.HasSuffix(r.URL.Path, "/pods/web-0") {
			http.NotFound(w, r)
			return
		}
		pod := first
		if reads.Add(1) > 1 {
			if later == nil {
				http.Error(w, "boom", http.StatusInternalServerError)
				return
			}
			pod = *later
		}
		pod.APIVersion, pod.Kind, pod.Name, pod.Namespace = "v1", "Pod", "web-0", "apps"
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(pod)
	}
}

func TestPodAttachWSRefusesAContainerThatClosesItsInputAndWritesAFailedRow(t *testing.T) {
	var version atomic.Int32
	pod := attachPod(corev1.Container{Stdin: true, StdinOnce: true, TTY: true}, true)
	h, store := liveHandler(t, attachAPI(*pod), &version)
	called := false
	orig := newShellExecutor
	newShellExecutor = func(*rest.Config, *url.URL) (remotecommand.Executor, error) {
		called = true
		return nil, errors.New("must not open")
	}
	t.Cleanup(func() { newShellExecutor = orig })
	rec := httptest.NewRecorder()
	req := withLogFileContext(httptest.NewRequest(http.MethodGet, "/x?container=app", nil), "apps", "resource.pod.exec")
	h.PodAttachWS(rec, req)
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "closes its input") {
		t.Fatalf("answer %d %s", rec.Code, rec.Body)
	}
	if called {
		t.Fatal("a stream was opened")
	}
	store.mu.Lock()
	defer store.mu.Unlock()
	if len(store.rows) != 1 || store.rows[0].Action != "k8s.pod.attach" || store.rows[0].Result != "failure" {
		t.Fatalf("rows %+v", store.rows)
	}
}

func TestPodAttachWSWithoutThePermissionOrContainerOpensNothing(t *testing.T) {
	var version atomic.Int32
	h, _ := liveHandler(t, attachAPI(*attachPod(corev1.Container{Stdin: true, TTY: true}, true)), &version)
	rec := httptest.NewRecorder()
	h.PodAttachWS(rec, withLogFileContext(httptest.NewRequest(http.MethodGet, "/x?container=app", nil), "apps", "resource.pod.read"))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("without resource.pod.exec: %d", rec.Code)
	}
	rec = httptest.NewRecorder()
	h.PodAttachWS(rec, withLogFileContext(httptest.NewRequest(http.MethodGet, "/x", nil), "apps", "resource.pod.exec"))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("without a container: %d", rec.Code)
	}
}

func TestPodAttachWSTypesNothingOfItsOwnAndKeepsTheRow(t *testing.T) {
	var version atomic.Int32
	pod := attachPod(corev1.Container{Stdin: true, TTY: true}, true)
	h, store := liveHandler(t, attachAPI(*pod), &version)
	fake := &fakeExecutor{}
	var sent atomic.Pointer[url.URL]
	orig := newShellExecutor
	newShellExecutor = func(_ *rest.Config, u *url.URL) (remotecommand.Executor, error) { sent.Store(u); return fake, nil }
	t.Cleanup(func() { newShellExecutor = orig })
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.PodAttachWS(w, withLogFileContext(r, "apps", "resource.pod.exec"))
	}))
	defer srv.Close()
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"?container=app", nil)
	if err != nil {
		t.Fatal(err)
	}
	readFrame(t, conn) // ready
	_ = conn.WriteMessage(websocket.TextMessage, []byte("x"))
	readFrame(t, conn)
	conn.Close()
	deadline := time.Now().Add(5 * time.Second)
	for len(fake.gotStdin()) == 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	time.Sleep(300 * time.Millisecond) // a hang-up would arrive within this
	if got := fake.gotStdin(); !bytes.Equal(got, []byte("x")) {
		t.Fatalf("the program was sent %q, want only %q", got, "x")
	}
	u := sent.Load()
	if u == nil || !strings.HasSuffix(u.Path, "/pods/web-0/attach") || u.Query().Get("container") != "app" || u.Query().Get("stdin") != "true" || u.Query().Get("tty") != "true" {
		t.Fatalf("attach url = %v", u)
	}
	store.mu.Lock()
	defer store.mu.Unlock()
	if len(store.rows) == 0 || store.rows[0].Action != "k8s.pod.attach" || store.rows[0].Result == "failure" {
		t.Fatalf("rows %+v", store.rows)
	}
}

// floodExecutor is a program that writes as much as it is let: Write returning an error is how the stream is let go.
type floodExecutor struct {
	chunk    int
	max      int
	wrote    atomic.Int64
	stopErr  atomic.Value // the error the write that ended it saw
	finished chan struct{}
}

func (f *floodExecutor) Stream(remotecommand.StreamOptions) error { return errors.New("unused") }
func (f *floodExecutor) StreamWithContext(ctx context.Context, o remotecommand.StreamOptions) error {
	defer close(f.finished)
	buf := bytes.Repeat([]byte("x"), f.chunk)
	for i := 0; i < f.max; i++ {
		if _, err := o.Stdout.Write(buf); err != nil {
			f.stopErr.Store(err.Error())
			return err
		}
		f.wrote.Add(int64(f.chunk))
		if ctx.Err() != nil {
			return ctx.Err()
		}
	}
	<-ctx.Done()
	return ctx.Err()
}

// A browser that stops reading must not hold the program's output: the window is cut within seconds, with a reason,
// where the stream's write used to wait for the socket's 60 s pong wait.
func TestAttachCutsAWindowThatCannotKeepUp(t *testing.T) {
	fake := &floodExecutor{chunk: 32 * 1024, max: 100000, finished: make(chan struct{})}
	c, done, _ := bridgeWith(t, fake, attachOpts, background)
	// the client never reads
	start := time.Now()
	select {
	case <-fake.finished:
	case <-time.After(20 * time.Second):
		t.Fatalf("the program's write was still held after 20 s (wrote %d bytes)", fake.wrote.Load())
	}
	if took := time.Since(start); took > 15*time.Second {
		t.Fatalf("took %s to let the program go", took)
	}
	if got, _ := fake.stopErr.Load().(string); got != errReaderTooSlow.Error() {
		t.Fatalf("the program's write ended with %q", got)
	}
	waitDone(t, done)
	// What a reader that comes back finds: the close with its reason if the socket could take it, else the end of the
	// connection (a full socket cannot take a close frame); the screen says the program was not stopped in both cases.
	_ = c.SetReadDeadline(time.Now().Add(10 * time.Second))
	for {
		_, _, err := c.ReadMessage()
		if err == nil {
			continue
		}
		var closed *websocket.CloseError
		if errors.As(err, &closed) && closed.Code != tooSlowCloseCode && closed.Code != websocket.CloseAbnormalClosure {
			t.Fatalf("closed with %d %q", closed.Code, closed.Text)
		}
		return
	}
}

// With less output than the queue holds, a browser that stops reading is cut by the write's own limit: a write it has
// not taken within 5 s ends the window.
func TestAttachCutsAStalledWindowBeforeTheQueueIsFull(t *testing.T) {
	var logs bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })
	fake := &floodExecutor{chunk: 32 * 1024, max: 384, finished: make(chan struct{})} // 12 MiB: more than the sockets hold, less than the queue
	_, done, _ := bridgeWith(t, fake, attachOpts, background)
	// the client never reads
	select {
	case <-fake.finished:
	case <-time.After(20 * time.Second):
		t.Fatalf("the window was still held after 20 s (wrote %d bytes)", fake.wrote.Load())
	}
	waitDone(t, done)
	if wrote := fake.wrote.Load(); wrote != 12<<20 {
		t.Fatalf("the program wrote %d bytes, want all 12 MiB taken by the queue", wrote)
	}
	if got := logs.String(); !strings.Contains(got, "could not keep up") || !strings.Contains(got, "stalled=true") {
		t.Fatalf("the window was not cut as stalled, logged: %q", got)
	}
}

// A browser that is slow but alive loses nothing and sees the output in order.
func TestAttachKeepsEveryFrameForASlowButLiveReader(t *testing.T) {
	fake := &numberedExecutor{n: 300}
	c, done, _ := bridgeWith(t, fake, attachOpts, background)
	next := 0
	for next < fake.n {
		ch, s := readFrame(t, c)
		if ch != shellStdout {
			continue
		}
		if s != fmt.Sprintf("line-%04d", next) {
			t.Fatalf("frame %d = %q", next, s)
		}
		next++
		if next%50 == 0 {
			time.Sleep(50 * time.Millisecond)
		}
	}
	c.Close()
	waitDone(t, done)
}

type numberedExecutor struct{ n int }

func (f *numberedExecutor) Stream(remotecommand.StreamOptions) error { return errors.New("unused") }
func (f *numberedExecutor) StreamWithContext(ctx context.Context, o remotecommand.StreamOptions) error {
	for i := 0; i < f.n; i++ {
		_, _ = o.Stdout.Write([]byte(fmt.Sprintf("line-%04d", i)))
	}
	<-ctx.Done()
	return ctx.Err()
}

// A window closed the ordinary way is not a failure: no failed row and no error line, where the stream's own
// "context canceled" used to be written as a second, failed row and to a socket already gone.
func TestAttachNormalCloseLeavesOneSuccessRowAndNoFailure(t *testing.T) {
	var version atomic.Int32
	pod := attachPod(corev1.Container{Stdin: true, TTY: true}, true)
	h, store := liveHandler(t, attachAPI(*pod), &version)
	fake := &fakeExecutor{blockAfterEOF: true}
	orig := newShellExecutor
	newShellExecutor = func(*rest.Config, *url.URL) (remotecommand.Executor, error) { return fake, nil }
	t.Cleanup(func() { newShellExecutor = orig })
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.PodAttachWS(w, withLogFileContext(r, "apps", "resource.pod.exec"))
	}))
	defer srv.Close()
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"?container=app", nil)
	if err != nil {
		t.Fatal(err)
	}
	readFrame(t, conn) // ready
	conn.Close()
	time.Sleep(700 * time.Millisecond)
	store.mu.Lock()
	defer store.mu.Unlock()
	if len(store.rows) != 1 || store.rows[0].Result == "failure" {
		t.Fatalf("rows after an ordinary close: %+v", store.rows)
	}
}

// A stream that ends on its own is told as far as the pod shows: the run is over, still running, or not known.
func TestAttachEndReasonSaysOnlyWhatThePodShows(t *testing.T) {
	running := attachPod(corev1.Container{Stdin: true, TTY: true}, true)
	running.Status.ContainerStatuses[0].ContainerID = "containerd://one"
	exited := running.DeepCopy()
	exited.Status.ContainerStatuses[0].State = corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{}}
	restarted := running.DeepCopy()
	restarted.Status.ContainerStatuses[0].ContainerID = "containerd://two"
	restarted.Status.ContainerStatuses[0].RestartCount = 1
	waiting := running.DeepCopy()
	waiting.Status.ContainerStatuses[0].State = corev1.ContainerState{Waiting: &corev1.ContainerStateWaiting{Reason: "CrashLoopBackOff"}}
	for _, c := range []struct {
		name string
		now  *corev1.Pod
		err  error
		want string
	}{
		{"it exited", exited, nil, programEndReason},
		{"a new run replaced it", restarted, nil, programEndReason},
		{"the same run goes on", running, nil, programRunningReason},
		{"the pod cannot be read", nil, errors.New("down"), programUnknownReason},
		{"waiting says nothing", waiting, nil, programUnknownReason},
	} {
		t.Run(c.name, func(t *testing.T) {
			if got := attachEndReason(c.now, c.err, "app", "containerd://one", 0); got != c.want {
				t.Fatalf("%q, want %q", got, c.want)
			}
		})
	}
}

func closeReasonOf(t *testing.T, srvURL string, api http.HandlerFunc, h *Handler) (code int, reason string) {
	t.Helper()
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srvURL, "http")+"?container=app", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	readFrame(t, conn)
	_ = conn.WriteMessage(websocket.TextMessage, []byte("q"))
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	for {
		_, _, err := conn.ReadMessage()
		if err != nil {
			var closed *websocket.CloseError
			if !errors.As(err, &closed) {
				t.Fatalf("end: %v", err)
			}
			return closed.Code, closed.Text
		}
	}
}

// A program that ends by itself closes the window with its own reason, which the screen tells apart from a lost
// connection: said only when the pod shows the run is over.
func TestAttachProgramEndIsToldApartFromALostConnection(t *testing.T) {
	first := *attachPod(corev1.Container{Stdin: true, TTY: true}, true)
	first.Status.ContainerStatuses[0].ContainerID = "containerd://one"
	exited := first.DeepCopy()
	exited.Status.ContainerStatuses[0].State = corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{}}
	for _, c := range []struct {
		name  string
		later *corev1.Pod
		want  string
	}{
		{"the run is over", exited, programEndReason},
		{"the same run goes on", first.DeepCopy(), programRunningReason},
		{"the pod cannot be read", nil, programUnknownReason},
	} {
		t.Run(c.name, func(t *testing.T) {
			var version atomic.Int32
			api := attachAPISeq(first, c.later)
			h, _ := liveHandler(t, api, &version)
			fake := &fakeExecutor{endAfterPrompt: true}
			orig := newShellExecutor
			newShellExecutor = func(*rest.Config, *url.URL) (remotecommand.Executor, error) { return fake, nil }
			t.Cleanup(func() { newShellExecutor = orig })
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				h.PodAttachWS(w, withLogFileContext(r, "apps", "resource.pod.exec"))
			}))
			defer srv.Close()
			code, reason := closeReasonOf(t, srv.URL, api, h)
			if code != websocket.CloseNormalClosure || reason != c.want {
				t.Fatalf("closed with %d %q, want %q", code, reason, c.want)
			}
		})
	}
}

// startAttach runs PodAttachWS for the stdin and tty pod web-0 behind a test server, the executor swapped for fake.
func startAttach(t *testing.T, fake remotecommand.Executor) *httptest.Server {
	t.Helper()
	var version atomic.Int32
	pod := attachPod(corev1.Container{Stdin: true, TTY: true}, true)
	h, _ := liveHandler(t, attachAPI(*pod), &version)
	orig := newShellExecutor
	newShellExecutor = func(*rest.Config, *url.URL) (remotecommand.Executor, error) { return fake, nil }
	t.Cleanup(func() { newShellExecutor = orig })
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.PodAttachWS(w, withLogFileContext(r, "apps", "resource.pod.exec"))
	}))
	t.Cleanup(srv.Close)
	return srv
}

// The handler's own line is what keeps a window from holding the program: with the queue off (bounded false in
// PodAttachWS) the program's write waits for the browser, and this test, which goes through PodAttachWS, fails.
func TestPodAttachWSNeverHoldsTheProgramForAWindowThatStopsReading(t *testing.T) {
	fake := &floodExecutor{chunk: 32 * 1024, max: 100000, finished: make(chan struct{})}
	srv := startAttach(t, fake)
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"?container=app", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close() // never read
	select {
	case <-fake.finished:
	case <-time.After(20 * time.Second):
		t.Fatalf("the program's write was held for 20 s by a window that reads nothing (wrote %d bytes)", fake.wrote.Load())
	}
	if got, _ := fake.stopErr.Load().(string); got != errReaderTooSlow.Error() {
		t.Fatalf("the program's write ended with %q", got)
	}
}

// A window that reads, even slowly, is not cut for one big output: 8 MiB written at once arrives whole.
func TestAttachDoesNotCutAReadingWindowForOneBigOutput(t *testing.T) {
	const total = 8 << 20
	fake := &burstExecutor{total: total, chunk: 32 * 1024}
	c, done, _ := bridgeWith(t, fake, attachOpts, background)
	got := 0
	_ = c.SetReadDeadline(time.Now().Add(30 * time.Second))
	for got < total {
		mt, data, err := c.ReadMessage()
		if err != nil {
			t.Fatalf("after %d of %d bytes: %v", got, total, err)
		}
		if mt == websocket.BinaryMessage && len(data) > 0 && data[0] == shellStdout {
			got += len(data) - 1
		}
	}
	c.Close()
	waitDone(t, done)
}

type burstExecutor struct{ total, chunk int }

func (b *burstExecutor) Stream(remotecommand.StreamOptions) error { return errors.New("unused") }
func (b *burstExecutor) StreamWithContext(ctx context.Context, o remotecommand.StreamOptions) error {
	buf := bytes.Repeat([]byte("y"), b.chunk)
	for sent := 0; sent < b.total; sent += b.chunk {
		if _, err := o.Stdout.Write(buf); err != nil {
			return err
		}
	}
	<-ctx.Done()
	return ctx.Err()
}

// An error after a quiet spell still reaches the window: the writer's own deadline does not outlive it.
func TestAttachErrorAfterAQuietSpellIsStillTold(t *testing.T) {
	orig := boundedWriteWait
	boundedWriteWait = 300 * time.Millisecond
	t.Cleanup(func() { boundedWriteWait = orig })
	fake := &failLaterExecutor{after: 700 * time.Millisecond}
	srv := startAttach(t, fake)
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"?container=app", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	for {
		mt, data, err := conn.ReadMessage()
		if err != nil {
			t.Fatalf("no error line reached the window: %v", err)
		}
		if mt == websocket.TextMessage && strings.Contains(string(data), "failed to connect") {
			return
		}
	}
}

type failLaterExecutor struct{ after time.Duration }

func (f *failLaterExecutor) Stream(remotecommand.StreamOptions) error { return errors.New("unused") }
func (f *failLaterExecutor) StreamWithContext(ctx context.Context, o remotecommand.StreamOptions) error {
	_, _ = o.Stdout.Write([]byte("hello"))
	select {
	case <-time.After(f.after):
	case <-ctx.Done():
	}
	return errors.New("stream broke")
}

// attachAPIExits shows the run going for `running` reads after the first, then exited, as a kubelet that notices an
// exit a second after it happens.
func attachAPIExits(first corev1.Pod, running int) http.HandlerFunc {
	var reads atomic.Int32
	exited := first.DeepCopy()
	exited.Status.ContainerStatuses[0].State = corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{}}
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || !strings.HasSuffix(r.URL.Path, "/pods/web-0") {
			http.NotFound(w, r)
			return
		}
		pod := first
		if int(reads.Add(1)) > running+1 {
			pod = *exited
		}
		pod.APIVersion, pod.Kind, pod.Name, pod.Namespace = "v1", "Pod", "web-0", "apps"
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(pod)
	}
}

func endReasonOf(t *testing.T, api http.HandlerFunc) (int, string) {
	t.Helper()
	var version atomic.Int32
	h, _ := liveHandler(t, api, &version)
	fake := &fakeExecutor{endAfterPrompt: true}
	orig := newShellExecutor
	newShellExecutor = func(*rest.Config, *url.URL) (remotecommand.Executor, error) { return fake, nil }
	t.Cleanup(func() { newShellExecutor = orig })
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.PodAttachWS(w, withLogFileContext(r, "apps", "resource.pod.exec"))
	}))
	defer srv.Close()
	return closeReasonOf(t, srv.URL, api, h)
}

// The pod shows an exit a moment after the stream ends: one read at once says "still running" of a program that is over.
func TestAttachEndWaitsForThePodToShowTheExit(t *testing.T) {
	origWait, origPoll := attachEndWait, attachEndPoll
	attachEndWait, attachEndPoll = 3*time.Second, 20*time.Millisecond
	t.Cleanup(func() { attachEndWait, attachEndPoll = origWait, origPoll })
	first := *attachPod(corev1.Container{Stdin: true, TTY: true}, true)
	first.Status.ContainerStatuses[0].ContainerID = "containerd://one"
	if code, reason := endReasonOf(t, attachAPIExits(first, 8)); code != websocket.CloseNormalClosure || reason != programEndReason {
		t.Fatalf("a program the pod shows as over after 8 reads: %d %q, want %q", code, reason, programEndReason)
	}
	attachEndWait = 300 * time.Millisecond
	if _, reason := endReasonOf(t, attachAPIExits(first, 1<<20)); reason != programRunningReason {
		t.Fatalf("a run the pod shows going for the whole wait: %q, want %q", reason, programRunningReason)
	}
}

// What the program wrote last is the part that says why it ended: it reaches a window that takes it, however slowly,
// where the queue used to be set aside after one write time.
func TestAttachSendsTheLastOutputToAWindowThatTakesIt(t *testing.T) {
	orig := boundedWriteWait
	boundedWriteWait = time.Second // four of the pauses below: on a busy machine one write waits for two of them
	t.Cleanup(func() { boundedWriteWait = orig })
	const total = 12 << 20
	fake := &lastLineExecutor{total: total, chunk: 32 * 1024}
	c, done, _ := bridgeWith(t, fake, attachOpts, background)
	got, last := 0, ""
	_ = c.SetReadDeadline(time.Now().Add(30 * time.Second))
	for {
		mt, data, err := c.ReadMessage()
		if err != nil {
			break
		}
		if mt == websocket.BinaryMessage && len(data) > 0 && data[0] == shellStdout {
			got += len(data) - 1
			if len(data) > 9 {
				last = string(data[len(data)-9:])
			}
			if got%(1<<20) < 32*1024 {
				time.Sleep(250 * time.Millisecond) // about 4 MiB/s: 12 MiB take about 3 s, three write times
			}
		}
	}
	waitDone(t, done)
	if got != total+len("LAST-LINE") || last != "LAST-LINE" {
		t.Fatalf("received %d of %d bytes, ending %q", got, total+len("LAST-LINE"), last)
	}
}

type lastLineExecutor struct{ total, chunk int }

func (f *lastLineExecutor) Stream(remotecommand.StreamOptions) error { return errors.New("unused") }
func (f *lastLineExecutor) StreamWithContext(ctx context.Context, o remotecommand.StreamOptions) error {
	buf := bytes.Repeat([]byte("z"), f.chunk)
	for sent := 0; sent < f.total; sent += f.chunk {
		if _, err := o.Stdout.Write(buf); err != nil {
			return err
		}
	}
	_, _ = o.Stdout.Write([]byte("LAST-LINE"))
	return nil // the program ended
}

// All the windows of a server together hold at most its budget: the one furthest behind is cut, one that keeps up is not.
func TestAttachQueuesOfAServerStayWithinItsBudget(t *testing.T) {
	origBudget := boundedServerBytes
	boundedServerBytes = 3 << 20
	t.Cleanup(func() { boundedServerBytes = origBudget })

	var peak atomic.Int64
	stopSampling := make(chan struct{})
	go func() {
		for {
			select {
			case <-stopSampling:
				return
			default:
				if n := boundedQueues.total.Load(); n > peak.Load() {
					peak.Store(n)
				}
				time.Sleep(time.Millisecond)
			}
		}
	}()
	defer close(stopSampling)

	// one executor per window, found by the window's path: the executor is installed once, so no running window sees it change
	executors := map[string]remotecommand.Executor{}
	var floods []*floodExecutor
	for i := 0; i < 3; i++ {
		f := &floodExecutor{chunk: 32 * 1024, max: 100000, finished: make(chan struct{})}
		floods = append(floods, f)
		executors[fmt.Sprintf("/flood%d", i)] = f
	}
	keeps := &numberedExecutor{n: 300}
	executors["/keeps"] = keeps
	origExec := newShellExecutor
	newShellExecutor = func(_ *rest.Config, u *url.URL) (remotecommand.Executor, error) { return executors[u.Path], nil }
	t.Cleanup(func() { newShellExecutor = origExec })
	for i := range floods {
		bridgeServe(t, fmt.Sprintf("/flood%d", i), attachOpts, background) // never read
	}
	// and one that keeps up, beside them
	c, done, _ := bridgeServe(t, "/keeps", attachOpts, background)
	next := 0
	for next < keeps.n {
		ch, s := readFrame(t, c)
		if ch != shellStdout {
			continue
		}
		if s != fmt.Sprintf("line-%04d", next) {
			t.Fatalf("the window that keeps up lost its frame %d: %q", next, s)
		}
		next++
	}
	for _, f := range floods {
		select {
		case <-f.finished:
		case <-time.After(20 * time.Second):
			t.Fatal("a window that reads nothing was not let go")
		}
	}
	c.Close()
	waitDone(t, done)
	// the budget, and the frames in flight of the four windows
	if got := peak.Load(); got > boundedServerBytes+4*64*1024 {
		t.Fatalf("the windows held %d bytes at once, the budget is %d", got, boundedServerBytes)
	}
}
