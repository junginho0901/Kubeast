package handler

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/remotecommand"
	utilexec "k8s.io/client-go/util/exec"
)

func TestExecAndAttachURL(t *testing.T) {
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: "https://k8s.example:6443"})
	if err != nil {
		t.Fatalf("clientset: %v", err)
	}
	u := execURL(cs, "team-a", "web-0", "app", "/bin/sh")
	if u.Host != "k8s.example:6443" || u.Path != "/api/v1/namespaces/team-a/pods/web-0/exec" {
		t.Fatalf("exec url = %s", u)
	}
	q := u.Query()
	for k, want := range map[string]string{"command": "/bin/sh", "container": "app", "stdin": "true", "stdout": "true", "stderr": "true", "tty": "true"} {
		if got := q.Get(k); got != want {
			t.Errorf("exec %s = %q, want %q", k, got, want)
		}
	}
	a := attachURL(cs, "kubeast-node-shell", "node-debugger-x", "debugger")
	if a.Path != "/api/v1/namespaces/kubeast-node-shell/pods/node-debugger-x/attach" || a.Query().Get("container") != "debugger" || a.Query().Get("tty") != "true" {
		t.Fatalf("attach url = %s", a)
	}
}

// fakeExecutor stands in for the API server stream: it says "ready" on
// stderr, echoes stdin to stdout, and ends with result — after the first
// input when endAfterPrompt is set (the process ended on its own), on a
// Ctrl-D when endOnEOT is set (a shell at its prompt), otherwise when stdin
// closes (the stream was cut).
type fakeExecutor struct {
	result         error
	endAfterPrompt bool
	endOnEOT       bool
	// blockAfterEOF holds the stream open after stdin closes until the context ends and then returns its error, as the
	// API server's stream does for a container that goes on running.
	blockAfterEOF bool
	gotCfg        *rest.Config

	mu    sync.Mutex
	stdin []byte
}

func (f *fakeExecutor) gotStdin() []byte {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]byte(nil), f.stdin...)
}

func (f *fakeExecutor) Stream(remotecommand.StreamOptions) error { return errors.New("unused") }

func (f *fakeExecutor) StreamWithContext(ctx context.Context, o remotecommand.StreamOptions) error {
	if !o.Tty || o.Stdin == nil || o.Stdout == nil || o.Stderr == nil {
		return errors.New("stream options: want tty + all three streams")
	}
	_, _ = o.Stderr.Write([]byte("ready"))
	buf := make([]byte, 64)
	for {
		n, err := o.Stdin.Read(buf)
		if n > 0 {
			f.mu.Lock()
			f.stdin = append(f.stdin, buf[:n]...)
			f.mu.Unlock()
			_, _ = o.Stdout.Write(append([]byte("echo:"), buf[:n]...))
			if f.endAfterPrompt || (f.endOnEOT && bytes.IndexByte(buf[:n], 0x04) >= 0) {
				return f.result
			}
		}
		if err != nil {
			if f.blockAfterEOF {
				<-ctx.Done()
				return ctx.Err()
			}
			return f.result
		}
	}
}

// bridge runs streamShell behind a test WebSocket server and returns a client
// connection plus a channel that yields streamShell's return value.
func bridge(t *testing.T, fake *fakeExecutor) (*websocket.Conn, <-chan error) {
	t.Helper()
	orig := newShellExecutor
	newShellExecutor = func(cfg *rest.Config, u *url.URL) (remotecommand.Executor, error) {
		fake.gotCfg = cfg
		return fake, nil
	}
	t.Cleanup(func() { newShellExecutor = orig })

	done := make(chan error, 1)
	up := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := up.Upgrade(w, r, nil)
		if err != nil {
			done <- err
			return
		}
		defer conn.Close()
		done <- streamShell(r.Context(), conn, readFrames(r.Context(), conn), &rest.Config{Host: "https://k8s.example:6443", Impersonate: rest.ImpersonationConfig{UserName: "u@example.com"}}, &url.URL{Path: "/x"}, nil, "", shellFull)
	}))
	t.Cleanup(srv.Close)
	c, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { c.Close() })
	return c, done
}

func readFrame(t *testing.T, c *websocket.Conn) (byte, string) {
	t.Helper()
	_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
	mt, data, err := c.ReadMessage()
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if mt != websocket.BinaryMessage || len(data) == 0 {
		t.Fatalf("frame type %d len %d", mt, len(data))
	}
	return data[0], string(data[1:])
}

func withHangupGrace(t *testing.T, d time.Duration) {
	t.Helper()
	orig := shellHangupGrace
	shellHangupGrace = d
	t.Cleanup(func() { shellHangupGrace = orig })
}

func TestStreamShell_BridgesFramesAndIdentity(t *testing.T) {
	withHangupGrace(t, 100*time.Millisecond)
	fake := &fakeExecutor{}
	c, done := bridge(t, fake)

	if ch, s := readFrame(t, c); ch != shellStderr || s != "ready" {
		t.Fatalf("first frame = %d %q, want stderr ready", ch, s)
	}
	// The bridge sends a first Enter so the prompt appears.
	if ch, s := readFrame(t, c); ch != shellStdout || s != "echo:\r" {
		t.Fatalf("prompt frame = %d %q", ch, s)
	}
	if err := c.WriteMessage(websocket.TextMessage, []byte("ls\r")); err != nil {
		t.Fatal(err)
	}
	if ch, s := readFrame(t, c); ch != shellStdout || s != "echo:ls\r" {
		t.Fatalf("echo frame = %d %q", ch, s)
	}
	if fake.gotCfg == nil || fake.gotCfg.Impersonate.UserName != "u@example.com" {
		t.Fatalf("executor did not get the identity config: %+v", fake.gotCfg)
	}
	// Browser goes away: the stream is cut after the hang-up grace, streamShell returns nil.
	c.Close()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("streamShell: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("streamShell did not return after the browser closed")
	}
}

// #63: a browser that goes away without "exit" left the shell running in the
// container. The bridge now hangs it up (Ctrl-C, Ctrl-D) and a shell at its
// prompt ends there — well before the grace runs out.
func TestStreamShell_BrowserGoneHangsUpTheShell(t *testing.T) {
	withHangupGrace(t, 10*time.Second)
	fake := &fakeExecutor{endOnEOT: true}
	c, done := bridge(t, fake)
	readFrame(t, c) // ready
	readFrame(t, c) // prompt echo
	if err := c.WriteMessage(websocket.TextMessage, []byte("sleep 100")); err != nil {
		t.Fatal(err)
	}
	readFrame(t, c)
	start := time.Now()
	c.Close()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("streamShell: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the shell was not hung up")
	}
	if waited := time.Since(start); waited > 2*time.Second {
		t.Fatalf("waited %s: the shell should end on Ctrl-D, not on the grace", waited)
	}
	if got := fake.gotStdin(); !bytes.HasSuffix(got, []byte("sleep 100\x03\x04")) {
		t.Fatalf("stdin = %q, want the typed line then Ctrl-C Ctrl-D", got)
	}
}

// A process that ignores the hang-up (an editor, say) is cut when the grace
// runs out instead of holding the stream open.
func TestStreamShell_HangupGraceCutsWhatIgnoresIt(t *testing.T) {
	withHangupGrace(t, time.Second)
	origPause := shellHangupPause
	shellHangupPause = 50 * time.Millisecond
	t.Cleanup(func() { shellHangupPause = origPause })
	fake := &fakeExecutor{}
	c, done := bridge(t, fake)
	readFrame(t, c)
	readFrame(t, c)
	c.Close()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("streamShell: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("streamShell kept the stream past the grace")
	}
	if got := fake.gotStdin(); !bytes.HasSuffix(got, []byte("\x03\x04\x04")) {
		t.Fatalf("stdin = %q, want Ctrl-C then Ctrl-D twice before the cut", got)
	}
}

func TestStreamShell_ExitStatusOnErrorChannel(t *testing.T) {
	fake := &fakeExecutor{result: utilexec.CodeExitError{Err: errors.New("command terminated with exit code 2"), Code: 2}, endAfterPrompt: true}
	c, done := bridge(t, fake)
	readFrame(t, c) // ready
	readFrame(t, c) // prompt echo
	ch, s := readFrame(t, c)
	if ch != shellError || !strings.Contains(s, "exit code 2") {
		t.Fatalf("exit frame = %d %q", ch, s)
	}
	if err := <-done; err != nil {
		t.Fatalf("a non-zero exit is not a bridge error, got %v", err)
	}
}

func TestStreamShell_TransportErrorReturned(t *testing.T) {
	fake := &fakeExecutor{result: io.ErrUnexpectedEOF, endAfterPrompt: true}
	c, done := bridge(t, fake)
	readFrame(t, c)
	readFrame(t, c)
	if err := <-done; !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("got %v, want the executor error", err)
	}
}

func TestRecordingNoticeFollowsTheScreenLanguage(t *testing.T) {
	for lang, want := range map[string]string{
		"ko":    "[Kubeast] 이 세션은 녹화됩니다 (r1).",
		"ko-KR": "[Kubeast] 이 세션은 녹화됩니다 (r1).",
		"en":    "[Kubeast] This session is recorded (r1).",
		"":      "[Kubeast] This session is recorded (r1).", // a page or client that sends none
		"fr":    "[Kubeast] This session is recorded (r1).",
	} {
		if got := recordingNotice("r1", lang); got != "\r\n"+want+"\r\n" {
			t.Errorf("lang %q: %q, want %q", lang, got, want)
		}
	}
}

// shellFull is what an exec and a node shell ask of the bridge.
var shellFull = shellOptions{firstEnter: true, hangup: true, stdin: true, tty: true}

// queueWindow is a queued window whose drain is not running: what a window holds while its drain waits on a socket.
func queueWindow(t *testing.T) *shellWriter {
	t.Helper()
	serverConn := make(chan *websocket.Conn, 1)
	up := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		c, err := up.Upgrade(rw, r, nil)
		if err != nil {
			return
		}
		serverConn <- c
	}))
	t.Cleanup(srv.Close)
	client, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	sc := <-serverConn
	w := &shellWriter{conn: sc, q: newOutQueue()}
	w.register()
	t.Cleanup(func() {
		w.unregister()
		client.Close()
		sc.Close()
	})
	return w
}

// A window that is cut stops counting against its server at once, while its frames are still queued: a window that
// keeps up is not cut for them, and the server's total returns to where it was, once, whatever is written after.
func TestACutWindowsQueueStopsCountingAgainstTheServerAtOnce(t *testing.T) {
	origBudget := boundedServerBytes
	boundedServerBytes = 256 << 10
	t.Cleanup(func() { boundedServerBytes = origBudget })
	boundedQueues.mu.Lock()
	left := len(boundedQueues.all)
	boundedQueues.mu.Unlock()
	if left != 0 || boundedQueues.total.Load() != 0 {
		t.Fatalf("a window of an earlier test is still registered (%d windows, %d bytes): the total is not this test's alone", left, boundedQueues.total.Load())
	}

	good := queueWindow(t)
	hog1 := queueWindow(t)
	hog2 := queueWindow(t)
	// A frame is 8 KiB + 1 byte, the budget 256 KiB, so the 32nd frame written to both is the first to cross it. hog1
	// gets two frames first and then the two take turns, so the 32nd frame is hog2's write and hog1, with 17 frames to
	// hog2's 15, is the one furthest behind: that write is taken, and the budget cuts the other window (the path that
	// closes a window by another's write). hog2 then writes alone and is cut by its own 32nd frame (the path that
	// closes the writer itself), which gives that frame back.
	frame := make([]byte, 8*1024)
	one := int64(len(frame) + 1)
	for i := 0; i < 2; i++ {
		if _, err := hog1.channel(shellStdout).Write(frame); err != nil {
			t.Fatalf("a first frame of hog1 was refused: %v", err)
		}
	}
	var crossing error
	for i := 0; i < 64 && !hog1.q.cut.Load(); i++ {
		if _, err := hog1.channel(shellStdout).Write(frame); err != nil {
			t.Fatalf("hog1 was refused before the budget was crossed: %v", err)
		}
		_, crossing = hog2.channel(shellStdout).Write(frame)
	}
	if crossing != nil {
		t.Fatalf("the write that crossed the budget was refused although another window was the one cut: %v", crossing)
	}
	if !hog1.q.cut.Load() || hog2.q.cut.Load() {
		t.Fatalf("the budget should have cut hog1 (cut=%v) and not hog2 (cut=%v)", hog1.q.cut.Load(), hog2.q.cut.Load())
	}
	for i := 0; i < 64 && !hog2.q.cut.Load(); i++ {
		_, _ = hog2.channel(shellStdout).Write(frame)
	}
	if !hog2.q.cut.Load() {
		t.Fatal("hog2 was not cut by the budget")
	}
	if got, want := hog1.q.queued.Load(), 17*one; got != want {
		t.Fatalf("hog1 holds %d bytes, want %d (its 17 frames, still queued)", got, want)
	}
	if got, want := hog2.q.queued.Load(), 31*one; got != want {
		t.Fatalf("hog2 holds %d bytes, want %d (31 frames: the frame whose write cut it was given back)", got, want)
	}

	line := make([]byte, 16*1024)
	if _, err := good.channel(shellStdout).Write(line); err != nil {
		t.Fatalf("the window that keeps up was cut for the bytes of cut windows: %v", err)
	}
	if good.q.cut.Load() {
		t.Fatal("the window that keeps up is cut")
	}
	if got := boundedQueues.total.Load(); got != int64(len(line)+1) {
		t.Fatalf("the server total holds %d bytes, want only the window that keeps up (%d)", got, len(line)+1)
	}

	for _, w := range []*shellWriter{hog1, hog2, good} {
		go w.drain()
		w.finish(nil)
	}
	if got := boundedQueues.total.Load(); got != 0 {
		t.Fatalf("the server total is %d bytes off after every window ended", got)
	}

	// a write after the window left is refused and counts for nothing
	if _, err := good.channel(shellStdout).Write([]byte("late")); err == nil {
		t.Fatal("a write after the window left was taken")
	}
	if got := boundedQueues.total.Load(); got != 0 {
		t.Fatalf("a write after the window left stays in the server total: %d bytes", got)
	}
}

// A frame given back after the window finished (the warning goroutine of a shell can write while the window ends)
// leaves the queue at 0, not below it, and the server's total as it was.
func TestAFinishedWindowsReleaseNeverMakesItsQueueNegative(t *testing.T) {
	w := queueWindow(t)
	before := boundedQueues.total.Load()
	if _, ok, _ := w.charge(100); !ok {
		t.Fatal("the window refused a frame")
	}
	w.unregister()
	w.release(100)
	if got := w.q.queued.Load(); got != 0 {
		t.Fatalf("the queue of a finished window holds %d bytes after a frame was given back, want 0", got)
	}
	if got := boundedQueues.total.Load(); got != before {
		t.Fatalf("the server total moved by %d for a window that was already out of it", got-before)
	}
}
