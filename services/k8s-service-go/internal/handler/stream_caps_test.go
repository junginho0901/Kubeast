package handler

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/drain"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/streamcap"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/probe"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/remotecommand"
)

// asAccount is withLogFileContext for the account the test names in ?as= (u1 when none).
func asAccount(r *http.Request, namespace string, perms ...string) *http.Request {
	r = withLogFileContext(r, namespace, perms...)
	if as := r.URL.Query().Get("as"); as != "" {
		payload, _ := auth.FromContext(r.Context())
		payload.UserID = as
		r = r.WithContext(auth.WithPayload(r.Context(), payload))
	}
	return r
}

// streamServer serves one stream handler and waits, on cleanup, for every connection it took to be let go.
func streamServer(t *testing.T, serve http.HandlerFunc) *httptest.Server {
	t.Helper()
	var served sync.WaitGroup
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		served.Add(1)
		defer served.Done()
		serve(w, r)
	}))
	t.Cleanup(func() { srv.CloseClientConnections(); served.Wait(); srv.Close() })
	return srv
}

func dialTerminal(t *testing.T, srv *httptest.Server, query string) *websocket.Conn {
	t.Helper()
	c, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"?"+query, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	return c
}

// wantCapClose reads the socket's next frame as the close a terminal refused at its account's cap gets.
func wantCapClose(t *testing.T, c *websocket.Conn) {
	t.Helper()
	_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
	_, data, err := c.ReadMessage()
	var closed *websocket.CloseError
	if !errors.As(err, &closed) || closed.Code != streamcap.CloseCode || closed.Text != streamcap.TerminalReason {
		t.Fatalf("got frame %q, err %v; want close %d %q", data, err, streamcap.CloseCode, streamcap.TerminalReason)
	}
}

func waitOpen(t *testing.T, caps *streamcap.Caps, account string, kind streamcap.Kind, want int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for caps.Open(account, kind) != want {
		if time.Now().After(deadline) {
			t.Fatalf("%s holds %d, want %d", account, caps.Open(account, kind), want)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// failedRows are the rows of action that say it failed, with what they say.
func (a *lockedAudit) failedRows(action string) []audit.Record {
	a.mu.Lock()
	defer a.mu.Unlock()
	var out []audit.Record
	for _, r := range a.rows {
		if r.Action == action && r.Result == audit.ResultFailure {
			out = append(out, r)
		}
	}
	return out
}

func execCapsHandler(t *testing.T, terminals int) (*Handler, *lockedAudit, *httptest.Server) {
	t.Helper()
	var version atomic.Int32
	h, store := liveHandler(t, func(http.ResponseWriter, *http.Request) {}, &version)
	h.streamCaps = streamcap.New(terminals, 0)
	fake := &fakeExecutor{endOnEOT: true}
	orig := newShellExecutor
	newShellExecutor = func(*rest.Config, *url.URL) (remotecommand.Executor, error) { return fake, nil }
	t.Cleanup(func() { newShellExecutor = orig })
	srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) {
		h.PodExecWS(w, asAccount(r, "apps", "resource.pod.exec"))
	})
	return h, store, srv
}

func openShell(t *testing.T, srv *httptest.Server, as string) *websocket.Conn {
	t.Helper()
	c := dialTerminal(t, srv, "container=app&as="+as)
	readFrame(t, c) // ready
	readFrame(t, c) // prompt
	return c
}

// One account past its cap gets no shell, with the close the screen reads and a failed row; another account is counted
// apart; a terminal that ends — its shell exits, or its browser goes — gives its place back.
func TestAnExecTerminalPastItsAccountsCapIsRefusedAndAPlaceComesBackWhenOneEnds(t *testing.T) {
	h, store, srv := execCapsHandler(t, 2)
	first := openShell(t, srv, "u1")
	second := openShell(t, srv, "u1")
	waitOpen(t, h.streamCaps, "u1", streamcap.Terminal, 2)

	wantCapClose(t, dialTerminal(t, srv, "container=app&as=u1"))
	rows := store.failedRows("k8s.pod.exec")
	if len(rows) != 1 || !strings.Contains(rows[0].Error, "terminals: this account has 2 open on this server") || rows[0].ActorUserID != "u1" {
		t.Fatalf("failed rows = %+v, want one saying the cap", rows)
	}
	if got := h.streamCaps.Open("u1", streamcap.Terminal); got != 2 {
		t.Fatalf("u1 holds %d after the refusal, want 2", got)
	}

	openShell(t, srv, "u2") // another account is counted apart

	// The first shell exits on its own.
	if err := first.WriteMessage(websocket.TextMessage, []byte{0x04}); err != nil {
		t.Fatal(err)
	}
	waitOpen(t, h.streamCaps, "u1", streamcap.Terminal, 1)
	// The second one's browser goes without a close.
	_ = second.UnderlyingConn().Close()
	waitOpen(t, h.streamCaps, "u1", streamcap.Terminal, 0)

	openShell(t, srv, "u1")
	if rows := store.failedRows("k8s.pod.exec"); len(rows) != 1 {
		t.Fatalf("failed rows = %d after the places came back, want still 1", len(rows))
	}
}

// A terminal the server's leaving closed gives its place back too.
func TestAnExecTerminalTheServerLeavingClosedGivesItsPlaceBack(t *testing.T) {
	h, _, srv := execCapsHandler(t, 1)
	p := probe.New()
	h.SetLeaving(p)
	c := openShell(t, srv, "u1")
	waitOpen(t, h.streamCaps, "u1", streamcap.Terminal, 1)
	p.Leave()
	_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
	for {
		if _, _, err := c.ReadMessage(); err != nil {
			break
		}
	}
	waitOpen(t, h.streamCaps, "u1", streamcap.Terminal, 0)
}

func TestNoTerminalCapWithZero(t *testing.T) {
	h, store, srv := execCapsHandler(t, 0)
	for i := 0; i < 5; i++ {
		openShell(t, srv, "u1")
	}
	waitOpen(t, h.streamCaps, "u1", streamcap.Terminal, 5)
	if rows := store.failedRows("k8s.pod.exec"); len(rows) != 0 {
		t.Fatalf("failed rows = %+v with no cap", rows)
	}
}

// A node shell past its account's cap makes no debug pod.
func TestANodeShellPastItsAccountsCapMakesNoPod(t *testing.T) {
	var version, deleted, made atomic.Int32
	api := nodeShellAPI("Pending", &deleted)
	h, store := liveHandler(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			made.Add(1)
		}
		api(w, r)
	}, &version)
	h.cfg = config.Config{NodeShellEnabled: true, NodeShellNamespace: nodeShellTestNamespace, NodeShellImages: []string{"example.test/shell:1"}, NodeShellTimeoutSec: 60}
	h.streamCaps = streamcap.New(1, 0)
	interval := nodeShellPollInterval
	nodeShellPollInterval = 5 * time.Millisecond
	t.Cleanup(func() { nodeShellPollInterval = interval })
	srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) {
		h.NodeDebugShellWS(w, asAccount(r, "apps", "resource.node.shell"))
	})

	first := dialTerminal(t, srv, "as=u1")
	if s := readShellStatus(t, first); s.Status != shellWaiting {
		t.Fatalf("first status = %+v", s)
	}
	wantCapClose(t, dialTerminal(t, srv, "as=u1"))
	if got := h.streamCaps.Open("u1", streamcap.Terminal); got != 1 {
		t.Fatalf("u1 holds %d after the refusal, want 1", got)
	}
	if got := made.Load(); got != 1 {
		t.Fatalf("debug pods made = %d, want 1", got)
	}
	rows := store.failedRows("k8s.node.shell")
	if len(rows) != 1 || !strings.Contains(rows[0].Error, "multicluster.maxTerminalsPerAccount") {
		t.Fatalf("failed rows = %+v", rows)
	}

	_ = first.Close()
	waitOpen(t, h.streamCaps, "u1", streamcap.Terminal, 0)
	wantDebugPodDeleted(t, &deleted)
}

// openFollow starts an event stream and returns its first event and a cancel that drops the connection.
func openFollow(t *testing.T, srv *httptest.Server, target string) (sseEvent, context.CancelFunc) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+target, nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { resp.Body.Close() })
	buf := make([]byte, 4096)
	var got string
	deadline := time.Now().Add(5 * time.Second)
	for !strings.Contains(got, "data: ") && time.Now().Before(deadline) {
		n, err := resp.Body.Read(buf)
		got += string(buf[:n])
		if err != nil {
			break
		}
	}
	var ev sseEvent
	for _, line := range strings.Split(got, "\n") {
		if strings.HasPrefix(line, "event: ") {
			ev.name = strings.TrimPrefix(line, "event: ")
		}
		if strings.HasPrefix(line, "data: ") {
			ev.data = strings.TrimPrefix(line, "data: ")
			break
		}
	}
	return ev, cancel
}

// refusedFollow reads a whole answer that should be the refusal at the account's cap.
func refusedFollow(t *testing.T, srv *httptest.Server, target string) {
	t.Helper()
	// the refusal ends at once; a stream that stays open is no refusal
	resp, err := (&http.Client{Timeout: 5 * time.Second}).Get(srv.URL + target)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("the answer did not end: %v, began %q", err, body[:min(len(body), 120)])
	}
	want := "retry: 30000\nevent: " + streamcap.Event + "\ndata: " + streamcap.FollowedLogReason + "\n\n"
	if resp.StatusCode != http.StatusOK || resp.Header.Get("Content-Type") != eventStreamType || !slices.Equal(resp.Header.Values("Cache-Control"), []string{"no-store"}) || string(body) != want {
		t.Fatalf("status %d %q body %q, want the event alone", resp.StatusCode, resp.Header.Get("Content-Type"), body)
	}
}

func TestAFollowedLogPastItsAccountsCapGetsTheEventAndAPlaceComesBackWhenOneEnds(t *testing.T) {
	var ended atomic.Bool
	var version atomic.Int32
	var reads atomic.Int32
	logs := logAPI(&ended)
	h, store := liveHandler(t, func(w http.ResponseWriter, r *http.Request) {
		reads.Add(1)
		logs(w, r)
	}, &version)
	h.streamCaps = streamcap.New(0, 2)
	srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) {
		h.PodLogsSSE(w, asAccount(r, "apps", "resource.pod.read"))
	})
	first, dropFirst := openFollow(t, srv, "/x?container=app&as=u1")
	second, _ := openFollow(t, srv, "/x?container=app&as=u1")
	if first.data != "line 0" || second.data != "line 0" {
		t.Fatalf("first events %+v %+v", first, second)
	}
	readsBefore := reads.Load()

	refusedFollow(t, srv, "/x?container=app&as=u1")
	if got := reads.Load(); got != readsBefore {
		t.Fatalf("the refused stream read the log (%d reads, want %d)", got, readsBefore)
	}
	rows := store.failedRows("k8s.pod.logs.read")
	if len(rows) != 1 || !strings.Contains(rows[0].Error, "followed logs: this account has 2 open on this server") {
		t.Fatalf("failed rows = %+v", rows)
	}
	if ev, _ := openFollow(t, srv, "/x?container=app&as=u2"); ev.data != "line 0" {
		t.Fatalf("another account's stream: %+v", ev)
	}

	dropFirst()
	waitOpen(t, h.streamCaps, "u1", streamcap.FollowedLog, 1)
	if ev, _ := openFollow(t, srv, "/x?container=app&as=u1"); ev.data != "line 0" {
		t.Fatalf("after a place came back: %+v", ev)
	}
}

func TestAFollowedLogFilePastItsAccountsCapGetsTheEvent(t *testing.T) {
	orig := logFilePollInterval
	logFilePollInterval = 5 * time.Millisecond
	t.Cleanup(func() { logFilePollInterval = orig })
	file := &fakeFile{inode: "11", data: "l1\n"}
	var commands atomic.Int32
	h, _, _ := logFileHandler(t, true, func(argv []string) fakeCommand {
		commands.Add(1)
		return file.run(argv)
	})
	store := &lockedAudit{}
	h.auditStore = store
	var version atomic.Int32
	h.SetLiveSessions(sessionsAt(&version))
	h.streamCaps = streamcap.New(0, 1)
	srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) {
		h.LogFileStream(w, asAccount(r, "apps", "resource.pod.logfile"))
	})
	const target = "/x?container=app&path=/var/log/app/app.log&lines=2&as=u1"
	// The account's one place is held, as by a stream open on another tab.
	held, ok := h.streamCaps.Take("u1", streamcap.FollowedLog)
	if !ok {
		t.Fatal("the first place was refused")
	}
	refusedFollow(t, srv, target)
	if got := commands.Load(); got != 0 {
		t.Fatalf("%d commands ran in the container for the refused stream, want 0", got)
	}
	if rows := store.failedRows(auditLogFileRead); len(rows) != 1 || !strings.Contains(rows[0].Error, "multicluster.maxFollowedLogsPerAccount") {
		t.Fatalf("failed rows = %+v", rows)
	}
	held()
	first, dropFirst := openFollow(t, srv, target)
	if first.data != "l1" {
		t.Fatalf("first event after the place came back %+v", first)
	}
	dropFirst()
	waitOpen(t, h.streamCaps, "u1", streamcap.FollowedLog, 0)
}

// A node shell that ended gives its place back before its pod's delete answers: a delete that waits on the API server
// does not hold one of the account's terminals.
func TestAnEndedNodeShellGivesItsPlaceBackBeforeThePodDeleteAnswers(t *testing.T) {
	var version, deleted atomic.Int32
	fake := &fakeExecutor{endOnEOT: true}
	orig := newShellExecutor
	newShellExecutor = func(*rest.Config, *url.URL) (remotecommand.Executor, error) { return fake, nil }
	t.Cleanup(func() { newShellExecutor = orig })
	unblock := make(chan struct{})
	var unblockOnce sync.Once
	api := nodeShellAPI("Running", &deleted)
	h, _ := liveHandler(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodDelete {
			<-unblock // the API server does not answer the delete yet
		}
		api(w, r)
	}, &version)
	h.cfg = config.Config{NodeShellEnabled: true, NodeShellNamespace: nodeShellTestNamespace, NodeShellImages: []string{"example.test/shell:1"}, NodeShellTimeoutSec: 60}
	h.streamCaps = streamcap.New(1, 0)
	interval := nodeShellPollInterval
	nodeShellPollInterval = 5 * time.Millisecond
	t.Cleanup(func() { nodeShellPollInterval = interval })
	srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) {
		h.NodeDebugShellWS(w, asAccount(r, "apps", "resource.node.shell"))
	})
	// after the server's cleanup is registered, so it runs first: the handler's delete answers before the server waits
	t.Cleanup(func() { unblockOnce.Do(func() { close(unblock) }) })
	c := dialTerminal(t, srv, "as=u1")
	readShellStatus(t, c) // waiting
	readShellStatus(t, c) // starting
	readFrame(t, c)       // ready
	readFrame(t, c)       // prompt
	waitOpen(t, h.streamCaps, "u1", streamcap.Terminal, 1)

	if err := c.WriteMessage(websocket.TextMessage, []byte{0x04}); err != nil { // the shell exits
		t.Fatal(err)
	}
	waitOpen(t, h.streamCaps, "u1", streamcap.Terminal, 0)
	if got := deleted.Load(); got != 0 {
		t.Fatalf("debug pod deletes answered = %d, want 0 while the API server holds the delete", got)
	}
	unblockOnce.Do(func() { close(unblock) })
	wantDebugPodDeleted(t, &deleted)
}

// followToEnd starts an event stream, waits for its first line and returns what reads the whole answer once it ends.
func followToEnd(t *testing.T, srv *httptest.Server, target, first string) (whole func() string) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+target, nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { resp.Body.Close() })
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status %d", resp.StatusCode)
	}
	firstCame := make(chan struct{})
	body := make(chan string, 1)
	go func() {
		var all strings.Builder
		buf := make([]byte, 4096)
		for seen := false; ; {
			n, err := resp.Body.Read(buf)
			all.Write(buf[:n])
			if !seen && strings.Contains(all.String(), "data: "+first+"\n") {
				seen = true
				close(firstCame)
			}
			if err != nil {
				body <- all.String()
				return
			}
		}
	}()
	select {
	case <-firstCame:
	case <-time.After(5 * time.Second):
		t.Fatalf("no line %q", first)
	}
	return func() string {
		t.Helper()
		select {
		case s := <-body:
			return s
		case <-time.After(5 * time.Second):
			t.Fatal("the stream did not end")
			return ""
		}
	}
}

// What ends a followed log on the server's side, and what the stream says last.
var serverEnds = []struct {
	name string
	set  func(h *Handler, version *atomic.Int32) (end func())
	last string
}{
	{"server leaving", func(h *Handler, _ *atomic.Int32) func() {
		p := probe.New()
		h.SetLeaving(p)
		return p.Leave
	}, fmt.Sprintf("retry: %d\n\n", leavingRetryMillis)},
	{"server replaced", func(h *Handler, _ *atomic.Int32) func() {
		d := drain.New()
		h.SetDrain(d)
		return func() { go d.Run(time.Hour, 5*time.Second) }
	}, fmt.Sprintf("retry: %d\nevent: %s\ndata: %s\n\n", serverLeavingRetryMs, serverLeavingEvent, drain.Code)},
	{"session ended", func(_ *Handler, version *atomic.Int32) func() {
		return func() { version.Store(1) }
	}, fmt.Sprintf("event: %s\ndata: %s\n\n", streamEndedEvent, auth.SessionRevoked)},
}

// A followed log the server ends — its server leaving (SIGTERM), its server replaced (the drain), its session's end —
// gives its account's place back, as one whose browser went does, while the browser is still there.
func TestAFollowedLogTheServerEndsGivesItsPlaceBack(t *testing.T) {
	wantEnd := func(t *testing.T, got, want string) {
		t.Helper()
		if !strings.HasSuffix(got, want) {
			t.Fatalf("the stream ended with %q, want %q", got[max(0, len(got)-120):], want)
		}
	}
	for _, end := range serverEnds {
		t.Run("pod logs, "+end.name, func(t *testing.T) {
			var ended atomic.Bool
			var version atomic.Int32
			h, _ := liveHandler(t, logAPI(&ended), &version)
			h.streamCaps = streamcap.New(0, 1)
			stop := end.set(h, &version)
			srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) {
				h.PodLogsSSE(w, asAccount(r, "apps", "resource.pod.read"))
			})
			whole := followToEnd(t, srv, "/x?container=app&as=u1", "line 0")
			waitOpen(t, h.streamCaps, "u1", streamcap.FollowedLog, 1)
			stop()
			wantEnd(t, whole(), end.last)
			waitOpen(t, h.streamCaps, "u1", streamcap.FollowedLog, 0)
		})
		t.Run("log file, "+end.name, func(t *testing.T) {
			orig := logFilePollInterval
			logFilePollInterval = 5 * time.Millisecond
			t.Cleanup(func() { logFilePollInterval = orig })
			file := &fakeFile{inode: "11", data: "l1\n"}
			h, _, _ := logFileHandler(t, true, file.run)
			h.auditStore = &lockedAudit{}
			var version atomic.Int32
			h.SetLiveSessions(sessionsAt(&version))
			h.streamCaps = streamcap.New(0, 1)
			stop := end.set(h, &version)
			srv := streamServer(t, func(w http.ResponseWriter, r *http.Request) {
				h.LogFileStream(w, asAccount(r, "apps", "resource.pod.logfile"))
			})
			whole := followToEnd(t, srv, "/x?container=app&path=/var/log/app/app.log&lines=2&as=u1", "l1")
			waitOpen(t, h.streamCaps, "u1", streamcap.FollowedLog, 1)
			stop()
			wantEnd(t, whole(), end.last)
			waitOpen(t, h.streamCaps, "u1", streamcap.FollowedLog, 0)
		})
	}
}

// A terminal past its account's cap asked from another site gets the 403 any terminal from another site gets, not a
// socket closed with the cap's code. Its failed row is written before the Origin is read, as a terminal let in has its
// row before the upgrade; no place, shell or debug pod is taken.
func TestATerminalPastItsAccountsCapFromAnotherSiteGets403AndAFailedRow(t *testing.T) {
	var version, deleted, made, shells atomic.Int32
	api := nodeShellAPI("Running", &deleted)
	h, store := liveHandler(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			made.Add(1)
		}
		api(w, r)
	}, &version)
	h.cfg = config.Config{NodeShellEnabled: true, NodeShellNamespace: nodeShellTestNamespace, NodeShellImages: []string{"example.test/shell:1"}, NodeShellTimeoutSec: 60}
	orig := newShellExecutor
	newShellExecutor = func(*rest.Config, *url.URL) (remotecommand.Executor, error) {
		shells.Add(1)
		return &fakeExecutor{endOnEOT: true}, nil
	}
	t.Cleanup(func() { newShellExecutor = orig })
	h.streamCaps = streamcap.New(1, 0)
	// The account's one terminal, open on another tab.
	held, ok := h.streamCaps.Take("u1", streamcap.Terminal)
	if !ok {
		t.Fatal("the first place was refused")
	}
	defer held()
	otherSite := http.Header{"Origin": {"https://other.example"}}
	for _, tc := range []struct {
		name, action, query string
		serve               http.HandlerFunc
	}{
		{"exec", "k8s.pod.exec", "container=app", func(w http.ResponseWriter, r *http.Request) {
			h.PodExecWS(w, asAccount(r, "apps", "resource.pod.exec"))
		}},
		{"node shell", "k8s.node.shell", "", func(w http.ResponseWriter, r *http.Request) {
			h.NodeDebugShellWS(w, asAccount(r, "apps", "resource.node.shell"))
		}},
	} {
		srv := streamServer(t, tc.serve)
		c, resp, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"?"+tc.query, otherSite)
		if err == nil {
			c.Close()
			t.Fatalf("%s: a socket opened for another site", tc.name)
		}
		if resp == nil || resp.StatusCode != http.StatusForbidden {
			t.Fatalf("%s: %v, answer %v, want 403", tc.name, err, resp)
		}
		rows := store.failedRows(tc.action)
		if len(rows) != 1 || !strings.Contains(rows[0].Error, "multicluster.maxTerminalsPerAccount") || rows[0].ActorUserID != "u1" {
			t.Fatalf("%s: failed rows = %+v, want one saying the cap", tc.name, rows)
		}
		// The console's own site is refused with the cap's close: the 403 was the Origin's.
		wantCapClose(t, dialTerminal(t, srv, tc.query))
		if rows := store.failedRows(tc.action); len(rows) != 2 {
			t.Fatalf("%s: failed rows = %d, want 2", tc.name, len(rows))
		}
	}
	if got := h.streamCaps.Open("u1", streamcap.Terminal); got != 1 {
		t.Fatalf("u1 holds %d, want the 1 held before", got)
	}
	if made.Load() != 0 || shells.Load() != 0 {
		t.Fatalf("debug pods made %d, shells %d, want none", made.Load(), shells.Load())
	}
}
