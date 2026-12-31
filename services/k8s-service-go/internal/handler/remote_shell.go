package handler

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/drain"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/nodeshells"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/recording"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/probe"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/util/httpstream"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/remotecommand"
	utilexec "k8s.io/client-go/util/exec"
)

// Frames to the browser follow the API server's channel protocol the terminal
// already speaks: byte 0 is the channel, the rest is data.
const (
	shellStdout byte = 1
	shellStderr byte = 2
	shellError  byte = 3
)

// newShellExecutor builds the stream executor for u with cfg's transport and
// identity. WebSocket first, SPDY when the server or a proxy cannot upgrade —
// the order kubectl uses. Swapped in tests.
var newShellExecutor = func(cfg *rest.Config, u *url.URL) (remotecommand.Executor, error) {
	ws, err := remotecommand.NewWebSocketExecutor(cfg, "GET", u.String())
	if err != nil {
		return nil, err
	}
	spdy, err := remotecommand.NewSPDYExecutor(cfg, "POST", u)
	if err != nil {
		return nil, err
	}
	return remotecommand.NewFallbackExecutor(ws, spdy, func(err error) bool {
		return httpstream.IsUpgradeFailure(err) || httpstream.IsHTTPSProxyError(err)
	})
}

// execURL is the exec subresource URL of the pod on cs's cluster.
func execURL(cs kubernetes.Interface, namespace, pod, container, command string) *url.URL {
	return cs.CoreV1().RESTClient().Post().
		Resource("pods").Namespace(namespace).Name(pod).SubResource("exec").
		VersionedParams(&corev1.PodExecOptions{
			Container: container,
			Command:   []string{command},
			Stdin:     true,
			Stdout:    true,
			Stderr:    true,
			TTY:       true,
		}, scheme.ParameterCodec).URL()
}

// commandURL is the exec subresource URL for one fixed command (argv, no
// shell) with stdout and stderr only: no TTY, no stdin.
func commandURL(cs kubernetes.Interface, namespace, pod, container string, argv []string) *url.URL {
	return cs.CoreV1().RESTClient().Post().
		Resource("pods").Namespace(namespace).Name(pod).SubResource("exec").
		VersionedParams(&corev1.PodExecOptions{
			Container: container,
			Command:   argv,
			Stdout:    true,
			Stderr:    true,
		}, scheme.ParameterCodec).URL()
}

// attachURL is the attach subresource URL of the pod on cs's cluster, with the input and the terminal a shell has.
func attachURL(cs kubernetes.Interface, namespace, pod, container string) *url.URL {
	return attachURLFor(cs, namespace, pod, container, true, true)
}

// attachURLFor is attachURL for a program the pod already runs: stdin and tty are what its container opened, as
// kubectl attach asks for them.
func attachURLFor(cs kubernetes.Interface, namespace, pod, container string, stdin, tty bool) *url.URL {
	return cs.CoreV1().RESTClient().Post().
		Resource("pods").Namespace(namespace).Name(pod).SubResource("attach").
		VersionedParams(&corev1.PodAttachOptions{
			Container: container,
			Stdin:     stdin,
			Stdout:    true,
			Stderr:    true,
			TTY:       tty,
		}, scheme.ParameterCodec).URL()
}

// shellFrame is one frame from the browser: keys, or a size (shellSize).
type shellFrame struct {
	data   []byte
	binary bool
}

// readFrames reads the browser's frames from conn (the socket's only reader)
// until it fails — the browser went away — and then closes the channel.
// It pings the browser meanwhile; no key and no pong for terminalPongWait
// is a browser gone without closing.
func readFrames(ctx context.Context, conn *websocket.Conn) <-chan shellFrame {
	// Read once: the reader and the pings can outlive the request that opened them.
	period, pongWait := keepalivePeriod, terminalPongWait
	in := make(chan shellFrame)
	reading := make(chan struct{})
	conn.SetPongHandler(func(string) error {
		return conn.SetReadDeadline(time.Now().Add(pongWait))
	})
	go pingTerminal(ctx, conn, reading, period)
	go func() {
		defer close(in)
		defer close(reading)
		for {
			// Set before each read: time spent handing a frame to a busy shell is not silence.
			_ = conn.SetReadDeadline(time.Now().Add(pongWait))
			kind, data, err := conn.ReadMessage()
			if err != nil {
				return
			}
			select {
			case in <- shellFrame{data: data, binary: kind == websocket.BinaryMessage}:
			case <-ctx.Done():
				return
			}
		}
	}()
	return in
}

// shellHangup is what the bridge types when the browser goes away under a
// shell: Ctrl-C ends the foreground job and clears the line, then Ctrl-D ends
// the shell (twice, for a shell started from the first one). A process started
// through exec or attach keeps running in the container after the stream
// drops, so this is said before closing. The keys go one at a time: a Ctrl-D
// that arrives with the Ctrl-C is lost while the shell handles the interrupt.
var (
	shellHangup      = [][]byte{{0x03}, {0x04}, {0x04}}
	shellHangupPause = 300 * time.Millisecond
	shellHangupGrace = 2 * time.Second
)

// recordingNotice is the line a recorded terminal starts with, in the screen's
// language ("ko"; English otherwise, also when the page sent none). It is part
// of the recording, so a reviewer replaying it reads the same line.
func recordingNotice(id, lang string) string {
	if strings.HasPrefix(strings.ToLower(lang), "ko") {
		return "\r\n[Kubeast] 이 세션은 녹화됩니다 (" + id + ").\r\n"
	}
	return "\r\n[Kubeast] This session is recorded (" + id + ").\r\n"
}

// sessionEndNotice is the line a terminal ends with when its session stopped standing, in the screen's language.
func sessionEndNotice(code, lang string) string {
	ko := strings.HasPrefix(strings.ToLower(lang), "ko")
	switch {
	case code == auth.SessionExpired && ko:
		return "\r\n[Kubeast] 세션 최대 시간이 지나 이 터미널을 닫았습니다. 다시 로그인하세요.\r\n"
	case code == auth.SessionExpired:
		return "\r\n[Kubeast] This terminal was closed: the session reached its maximum lifetime. Sign in again.\r\n"
	case code == auth.SessionSignedOut && ko:
		return "\r\n[Kubeast] 이 로그인이 로그아웃되어 이 터미널을 닫았습니다. 다시 로그인하세요.\r\n"
	case code == auth.SessionSignedOut:
		return "\r\n[Kubeast] This terminal was closed: this sign-in was signed out. Sign in again.\r\n"
	case code == auth.SessionUnverified && ko:
		return "\r\n[Kubeast] 세션을 한동안 확인할 수 없어 이 터미널을 닫았습니다. 터미널을 다시 여세요.\r\n"
	case code == auth.SessionUnverified:
		return "\r\n[Kubeast] This terminal was closed: the session could not be verified for a while. Open the terminal again.\r\n"
	case ko:
		return "\r\n[Kubeast] 계정이나 권한이 바뀌어 이 터미널을 닫았습니다. 다시 로그인하세요.\r\n"
	default:
		return "\r\n[Kubeast] This terminal was closed: your account or access changed. Sign in again.\r\n"
	}
}

// serverLeavingNotice is the line a terminal gets when its server starts leaving: in how long it closes, in the
// screen's language. Part of the recording, as the other notices.
func serverLeavingNotice(in time.Duration, lang string) string {
	secs := max(0, int((in+time.Second/2)/time.Second))
	if strings.HasPrefix(strings.ToLower(lang), "ko") {
		return fmt.Sprintf("\r\n[Kubeast] 서버를 교체하고 있습니다. 이 터미널은 %d초 뒤 닫힙니다. 하던 일을 마치고 새 터미널을 여세요.\r\n", secs)
	}
	return fmt.Sprintf("\r\n[Kubeast] This server is being replaced: this terminal closes in %d s. Finish what you are doing, then open a new terminal.\r\n", secs)
}

// serverLeftNotice is the line a terminal ends with when its server was replaced.
func serverLeftNotice(lang string) string {
	if strings.HasPrefix(strings.ToLower(lang), "ko") {
		return "\r\n[Kubeast] 서버가 교체되어 이 터미널을 닫았습니다. 계속하려면 새 터미널을 여세요.\r\n"
	}
	return "\r\n[Kubeast] This terminal was closed: the server was replaced. Open a new terminal to continue.\r\n"
}

// serverEnded says why a held terminal ended when the server ended it — its session stopped standing
// (auth.LiveSessions) or the server is being replaced (drain) or is leaving without a drain (probe.ErrLeaving) — with
// the line, close code and reason it gets. ok is
// false for any other end: the browser went away, the shell exited.
func serverEnded(ctx context.Context, lang string) (notice string, closeCode int, reason string, ok bool) {
	if code := auth.SessionEndCode(ctx); code != "" {
		return sessionEndNotice(code, lang), auth.SessionEndCloseCode(code), code, true
	}
	if drain.Ended(ctx) {
		return serverLeftNotice(lang), drain.CloseCode, drain.Code, true
	}
	if probe.IsLeaving(ctx) {
		return serverRestartNotice(lang), probe.ShutdownCloseCode, probe.ShutdownReason, true
	}
	if errors.Is(context.Cause(ctx), nodeshells.ErrHeartbeatLost) {
		return heartbeatLostNotice(lang), probe.ShutdownCloseCode, nodeshells.ReasonHeartbeatLost, true
	}
	return "", 0, "", false
}

// heartbeatLostNotice is the line a node shell ends with when its server could not save its row's heartbeat
// (internal/nodeshells): the server closes it before another server would delete its pod.
func heartbeatLostNotice(lang string) string {
	if strings.HasPrefix(strings.ToLower(lang), "ko") {
		return "\r\n[Kubeast] 이 서버가 45초 동안 데이터베이스에 노드 셸을 적지 못해 노드 셸을 닫았습니다. 노드 셸을 다시 여세요.\r\n"
	}
	return "\r\n[Kubeast] This node shell was closed: its server could not write it to the database for 45 s. Open the node shell again.\r\n"
}

// serverRestartNotice is the line a terminal ends with when its server stops (an upgrade or a node change) with no
// drain to warn it first (probe.Leave), in the screen's language. The shell is hung up; a new one opens on a server
// that stays.
func serverRestartNotice(lang string) string {
	if strings.HasPrefix(strings.ToLower(lang), "ko") {
		return "\r\n[Kubeast] 서버가 다시 시작되어 이 터미널을 닫았습니다. 터미널을 다시 여세요.\r\n"
	}
	return "\r\n[Kubeast] This terminal was closed: the server is restarting. Open the terminal again.\r\n"
}

// shellOptions is what the bridge does beyond carrying the browser's keys. Each caller writes every field: a shell
// the bridge started may be told to draw its prompt and to end, a program that was already running must not be typed
// to by the bridge at all.
type shellOptions struct {
	// firstEnter types one Enter when the stream opens, so a shell draws its prompt.
	firstEnter bool
	// hangup types Ctrl-C, Ctrl-D, Ctrl-D when the browser goes away, so a shell the bridge started ends. Off, the
	// stream is only closed and nothing is sent.
	hangup bool
	// stdin passes the browser's keys on. Off, the keys are read and dropped.
	stdin bool
	// tty asks the stream for a terminal.
	tty bool
	// bounded keeps the program from waiting on the browser. Output goes through a queue of at most
	// boundedQueueBytes that a writer of its own sends with a short deadline each (boundedWriteWait); a browser
	// that cannot keep up gets its window closed (close code tooSlowCloseCode, reason tooSlowReason) and the pod's
	// stream is let go, so the program's output is read at the program's pace. Off, a slow browser holds the
	// stream's read until the socket's pong wait ends (60 s): fine for a shell the bridge started, not for a
	// program that was running before.
	bounded bool
	// ended, when set, is raised when the program (not the browser, the server or a slow reader) ended the stream.
	ended *atomic.Bool
	// unsent, when set, is raised when output was left in the queue that the window did not take.
	unsent *atomic.Bool
}

const (
	tooSlowCloseCode = 4430
	tooSlowReason    = "reader_too_slow"
	programEndReason = "program_ended"
	outputCutReason  = "output_cut"
)

// Memory of the bounded queues (attach windows only; the other terminals write straight to the socket).
//   - boundedQueueBytes: one window, the most a browser may be behind by. A window that reads, however slowly, is cut
//     only past it or when one write is not taken for boundedWriteWait, not for one big output. 16 MiB takes the 8 MiB of a
//     `cat` of a large file with room.
//   - boundedServerBytes: all windows of one server together. k8s-service runs with a 512 MiB limit when the terminals have
//     a server of their own (768 MiB otherwise), a Go limit of 85 % of it (435 MiB), of which the terminals at their cap of
//     443 already take about 165 MiB (0.37 MiB each) and the watches and lists the rest. 64 MiB is a seventh of that limit
//     and a quarter of what is left after the terminals: four windows can be full at once, no more. Past it the window that is
//     furthest behind is cut (the one asking for more when it is that one), so a hog goes before a window that keeps up.
//     The total counts the windows that are not cut: a cut window's share leaves it at once, and its frames still in memory
//     are thrown away by its drain, within about a second (the close frame's write wait), outside the total.
//   - boundedFlushMax: how long the output left in a window's queue when the program ended is sent to a window that takes it.
var (
	boundedQueueBytes  int64 = 16 << 20
	boundedServerBytes int64 = 64 << 20
	boundedFlushMax          = 60 * time.Second
)

// boundedWriteWait is how long one write may wait for a browser; a variable so a test can shorten it.
var boundedWriteWait = 5 * time.Second

var errReaderTooSlow = errors.New("the browser could not keep up with the program's output")

func hangUp(w io.Writer, pause time.Duration) {
	for i, key := range shellHangup {
		if i > 0 {
			time.Sleep(pause)
		}
		if _, err := w.Write(key); err != nil {
			return
		}
	}
}

// streamShell bridges the browser terminal to the pod stream at u, run on
// that cluster with cfg's identity. Browser frames arrive on in (readFrames)
// as raw keystrokes, or as the terminal's size (shellSize) for a stream with a tty; pod output goes back on conn as
// channel frames. It
// returns when the process ends, the browser goes away, or ctx ends; a
// non-zero exit status is reported on the error channel and is not an error
// here. When the browser goes away first, the shell is hung up and given
// shellHangupGrace to end before the stream is cut.
//
// With rec set, the terminal output (what the user sees, not keystrokes) is
// also written to the recording, after a one-line notice that it is — in
// lang, the screen's language the page sent.
//
// A ctx ended by the session (auth.LiveSessions) or by the server leaving
// (drain, or probe.ErrLeaving where no drain holds the terminals; close code
// 1001) says why on the terminal and closes the socket, which from here on is a
// browser going away: the shell is hung up, not left running in the container.
// A server that starts leaving with a drain first says, on the terminal, when it
// will close (drain.Warning).
func streamShell(ctx context.Context, conn *websocket.Conn, in <-chan shellFrame, cfg *rest.Config, u *url.URL, rec *recording.Session, lang string, opts shellOptions) error {
	exec, err := newShellExecutor(cfg, u)
	if err != nil {
		return err
	}
	// Read once: the hang-up below can outlive this call.
	grace, pause := shellHangupGrace, shellHangupPause
	held := ctx
	ctx, cancel := context.WithCancel(context.WithoutCancel(held))
	defer cancel()

	out := &shellWriter{conn: conn, rec: rec}
	if opts.bounded {
		out.q = newOutQueue()
		out.register()
		go out.drain()
		defer out.finish(opts.unsent)
	}
	go func() {
		warned, closeAt := drain.Warning(held)
		for {
			select {
			case <-ctx.Done():
				return
			case <-warned:
				warned = nil
				_, _ = out.channel(shellStderr).Write([]byte(serverLeavingNotice(time.Until(closeAt()), lang)))
			case <-held.Done():
				notice, closeCode, reason, ended := serverEnded(held, lang)
				if !ended {
					cancel()
					return
				}
				_, _ = out.channel(shellStderr).Write([]byte(notice))
				out.flush(2 * time.Second) // the line goes out before the socket closes
				_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(closeCode, reason), time.Now().Add(time.Second))
				_ = conn.Close()
				return
			}
		}
	}()
	if rec != nil {
		if _, err := out.channel(shellStdout).Write([]byte(recordingNotice(rec.ID, lang))); err != nil {
			return err
		}
	}
	var left atomic.Bool // the browser went away (its frames ended), as against the program or the server ending
	var stdin io.Reader  // nil, not a typed nil, where the stream takes no input
	var stdinR *io.PipeReader
	var stdinW *io.PipeWriter
	if opts.stdin {
		stdinR, stdinW = io.Pipe()
		stdin = stdinR
	}
	var sizes *sizeQueue
	if opts.tty {
		sizes = newSizeQueue(ctx, out.channel(shellSizes), rec)
	}
	streamDone := make(chan struct{})
	go func() {
		defer cancel()
		if stdinW != nil {
			defer stdinW.Close()
		}
		// A first Enter draws the prompt.
		if opts.firstEnter && stdinW != nil {
			if _, err := stdinW.Write([]byte("\r")); err != nil {
				return
			}
		}
		for f := range in {
			// a size is never typed to the program
			if size, ok := shellSize(f); ok {
				if sizes != nil {
					sizes.put(size)
				}
				continue
			}
			if len(f.data) == 0 || stdinW == nil {
				continue
			}
			if _, err := stdinW.Write(f.data); err != nil {
				return
			}
		}
		left.Store(true)
		if !opts.hangup || stdinW == nil {
			return // the browser went away: the stream is closed and the program is sent nothing
		}
		go hangUp(stdinW, pause)
		select {
		case <-streamDone:
		case <-time.After(grace):
		}
	}()

	stream := remotecommand.StreamOptions{
		Stdin:  stdin,
		Stdout: out.channel(shellStdout),
		Stderr: out.channel(shellStderr),
		Tty:    opts.tty,
	}
	if sizes != nil { // a nil *sizeQueue in the interface would be asked
		stream.TerminalSizeQueue = sizes
	}
	err = exec.StreamWithContext(ctx, stream)
	close(streamDone)
	if stdinR != nil {
		_ = stdinR.Close()
	}
	if out.q != nil && out.q.cut.Load() {
		if out.q.why.Load() != cutGone { // a browser that left is no cut and no news
			slog.Warn("terminal closed: the browser could not keep up with the output", "after_bytes", out.q.sent.Load(), "stalled", out.q.why.Load() == cutStalled)
		}
		return nil // the window was closed with tooSlowCloseCode; the program was left as it was
	}
	var exit utilexec.CodeExitError
	if errors.As(err, &exit) {
		_, _ = out.channel(shellError).Write([]byte(exit.Error()))
		if opts.ended != nil && !left.Load() {
			opts.ended.Store(true)
		}
		return nil
	}
	if _, _, _, ended := serverEnded(held, ""); ended {
		return nil
	}
	if left.Load() && (err == nil || ctx.Err() != nil || errors.Is(err, context.Canceled)) {
		return nil // the window closed and the stream was let go: not a failure
	}
	if err == nil && opts.ended != nil {
		opts.ended.Store(true)
	}
	return err
}

// shellWriter serialises writes to one WebSocket (gorilla allows a single
// concurrent writer) and hands out per-channel writers. With q set (shellOptions.bounded) a write never waits for the
// browser: it joins a queue that drain sends.
type shellWriter struct {
	mu   sync.Mutex
	conn *websocket.Conn
	rec  *recording.Session // nil: not recorded
	q    *outQueue
}

// outQueue holds frames not yet sent to the browser, as a list that takes memory only for what is in it (an idle window
// holds none), and counts them against its window and its server.
type outQueue struct {
	mu     sync.Mutex
	frames [][]byte
	head   int
	signal chan struct{}
	queued atomic.Int64
	sent   atomic.Int64
	cut    atomic.Bool
	// charged and closed are kept under mu (and nothing else is locked or written to a socket while mu is held):
	// charged is this window's share of boundedQueues.total; closed is set once, when the window is cut or leaves,
	// and takes the share out of the total at that moment, so a cut window's frames no longer count against the server.
	charged int64
	closed  bool
	// why: cutOverflow, cutStalled (the browser did not take a write in time) or cutGone (it went away: not a cut at all)
	why  atomic.Int32
	done chan struct{}
	stop chan struct{}
	once sync.Once
}

const (
	cutOverflow int32 = iota + 1
	cutStalled
	cutGone
)

func newOutQueue() *outQueue {
	return &outQueue{signal: make(chan struct{}, 1), done: make(chan struct{}), stop: make(chan struct{})}
}

func (q *outQueue) push(frame []byte) {
	q.mu.Lock()
	q.frames = append(q.frames, frame)
	q.mu.Unlock()
	select {
	case q.signal <- struct{}{}:
	default:
	}
}

func (q *outQueue) pop() ([]byte, bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.head >= len(q.frames) {
		q.frames, q.head = nil, 0
		return nil, false
	}
	f := q.frames[q.head]
	q.frames[q.head] = nil
	q.head++
	if q.head >= 1024 && q.head*2 >= len(q.frames) {
		q.frames = append([][]byte(nil), q.frames[q.head:]...)
		q.head = 0
	}
	return f, true
}

// boundedQueues is every window's queue of this server: the total they hold and who holds how much.
var boundedQueues = struct {
	mu    sync.Mutex
	all   map[*shellWriter]struct{}
	total atomic.Int64
}{all: map[*shellWriter]struct{}{}}

func (w *shellWriter) register() {
	boundedQueues.mu.Lock()
	boundedQueues.all[w] = struct{}{}
	boundedQueues.mu.Unlock()
}

// unregister takes the window out and gives back what its queue still holds in the server's total.
func (w *shellWriter) unregister() {
	boundedQueues.mu.Lock()
	delete(boundedQueues.all, w)
	boundedQueues.mu.Unlock()
	w.q.mu.Lock()
	w.q.uncountLocked()
	w.q.queued.Store(0)
	w.q.mu.Unlock()
}

// uncountLocked takes what the window still holds out of the server's total, once. Called with q.mu held.
func (q *outQueue) uncountLocked() {
	if !q.closed {
		q.closed = true
		boundedQueues.total.Add(-q.charged)
		q.charged = 0
	}
}

// charge adds n to the window and to the server's total. A window that is cut or gone takes nothing (ok false); one
// over its own limit takes nothing and is reported over.
func (w *shellWriter) charge(n int64) (total int64, ok, over bool) {
	q := w.q
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.closed {
		return 0, false, false
	}
	if q.queued.Load()+n > boundedQueueBytes {
		return 0, false, true
	}
	q.queued.Add(n)
	q.charged += n
	return boundedQueues.total.Add(n), true, false
}

// shedOverBudget, when the windows of this server together hold more than its budget, marks the one that holds the
// most (not a cut one) cut, which takes its share out of the total. The check of the total and the mark are made
// under boundedQueues.mu, so two writers that saw the same total do not both cut: the second sees what the first took
// out. Its socket is closed by the caller, outside the lock. victim is nil when nothing was cut by this call.
func shedOverBudget() (victim *shellWriter) {
	boundedQueues.mu.Lock()
	defer boundedQueues.mu.Unlock()
	if boundedQueues.total.Load() <= boundedServerBytes {
		return nil
	}
	var worst *shellWriter
	var most int64
	for w := range boundedQueues.all {
		if n := w.q.queued.Load(); n > most && !w.q.cut.Load() {
			worst, most = w, n
		}
	}
	if worst != nil && worst.markCut(cutOverflow) {
		return worst
	}
	return nil
}

// release is n frames' bytes sent or dropped: always out of the window, and out of the server's total only while the
// window still counts there (a cut or gone window's share left the total already).
func (w *shellWriter) release(n int64) {
	q := w.q
	q.mu.Lock()
	// a window that finished while this frame was being given back already holds nothing (unregister set it to 0)
	if q.queued.Add(-n) < 0 {
		q.queued.Store(0)
	}
	if !q.closed {
		q.charged -= n
		boundedQueues.total.Add(-n)
	}
	q.mu.Unlock()
}

// cutNow closes the window with the too-slow reason, once. The pod's stream is let go by the write that finds it cut.
func (w *shellWriter) cutNow(why int32) {
	if w.markCut(why) {
		w.closeOut(why)
	}
}

// markCut marks the window cut, once, and takes its share out of the server's total at that moment. It reports
// whether this call did it; that caller closes the socket (closeOut), which may wait on the window's own write.
func (w *shellWriter) markCut(why int32) (did bool) {
	w.q.once.Do(func() {
		w.q.why.Store(why)
		w.q.mu.Lock()
		w.q.cut.Store(true)
		w.q.uncountLocked()
		w.q.mu.Unlock()
		did = true
	})
	return did
}

func (w *shellWriter) closeOut(why int32) {
	if why != cutGone {
		_ = w.conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(tooSlowCloseCode, tooSlowReason), time.Now().Add(time.Second))
	}
	_ = w.conn.Close()
}

// drain sends the queued frames, each within boundedWriteWait; a frame the browser does not take in that time cuts the window.
func (w *shellWriter) drain() {
	defer close(w.q.done)
	for {
		frame, ok := w.q.pop()
		if !ok {
			select {
			case <-w.q.signal:
				continue
			case <-w.q.stop:
				return
			}
		}
		if w.q.cut.Load() {
			w.release(int64(len(frame)))
			continue
		}
		_ = w.conn.SetWriteDeadline(time.Now().Add(boundedWriteWait))
		w.mu.Lock()
		err := w.conn.WriteMessage(websocket.BinaryMessage, frame)
		w.mu.Unlock()
		w.release(int64(len(frame)))
		if err != nil {
			// a write the browser did not take in time is a stalled window; any other error is a browser that left
			var ne net.Error
			if errors.As(err, &ne) && ne.Timeout() {
				w.cutNow(cutStalled)
			} else {
				w.cutNow(cutGone)
			}
			continue
		}
		w.q.sent.Add(int64(len(frame)))
	}
}

// flush waits, up to wait, for the queued frames to be sent. A window that takes nothing is cut by drain's own write
// limit long before; one that takes them, however slowly, is let finish.
func (w *shellWriter) flush(wait time.Duration) {
	if w.q == nil {
		return
	}
	for end := time.Now().Add(wait); w.q.queued.Load() > 0 && !w.q.cut.Load() && time.Now().Before(end); {
		time.Sleep(5 * time.Millisecond)
	}
}

// finish sends what the program left in the queue (to a window that takes it), ends the queue and gives its memory back.
// unsent is raised when output was left unsent.
func (w *shellWriter) finish(unsent *atomic.Bool) {
	w.flush(boundedFlushMax)
	if w.q.queued.Load() > 0 && unsent != nil {
		unsent.Store(true)
	}
	close(w.q.stop)
	select {
	case <-w.q.done:
	case <-time.After(boundedWriteWait):
		w.cutNow(cutStalled)
	}
	// the writer's per-frame deadline must not outlive it: a later write (an error line) gets its own
	_ = w.conn.SetWriteDeadline(time.Time{})
	w.unregister()
}

func (w *shellWriter) channel(ch byte) io.Writer { return &channelWriter{w: w, ch: ch} }

type channelWriter struct {
	w  *shellWriter
	ch byte
}

func (c *channelWriter) Write(p []byte) (int, error) {
	frame := make([]byte, len(p)+1)
	frame[0] = c.ch
	copy(frame[1:], p)
	if q := c.w.q; q != nil {
		if q.cut.Load() {
			return 0, errReaderTooSlow
		}
		// what the person sees is recorded whether or not the browser takes it
		if c.ch == shellStdout || c.ch == shellStderr {
			c.w.rec.Output(p)
		}
		total, ok, over := c.w.charge(int64(len(frame)))
		if !ok {
			if over {
				c.w.cutNow(cutOverflow)
			}
			return 0, errReaderTooSlow
		}
		if total > boundedServerBytes {
			// all the windows of this server hold too much: the one furthest behind goes, which may be this one
			if victim := shedOverBudget(); victim != nil {
				if victim == c.w {
					victim.closeOut(cutOverflow)
					c.w.release(int64(len(frame)))
					return 0, errReaderTooSlow
				}
				// another window's close frame can wait up to a second for a write of its own drain: not here
				go victim.closeOut(cutOverflow)
			}
			if q.cut.Load() {
				c.w.release(int64(len(frame)))
				return 0, errReaderTooSlow
			}
		}
		q.push(frame)
		return len(p), nil
	}
	c.w.mu.Lock()
	defer c.w.mu.Unlock()
	if err := c.w.conn.WriteMessage(websocket.BinaryMessage, frame); err != nil {
		// the terminal was closed: no one is left to take the output, and the stream's copy would log it as a failure
		if errors.Is(err, websocket.ErrCloseSent) {
			return len(p), nil
		}
		return 0, err
	}
	if c.ch == shellStdout || c.ch == shellStderr {
		c.w.rec.Output(p)
	}
	return len(p), nil
}
