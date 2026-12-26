package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/remotecommand"
)

// sizingExecutor is fakeExecutor on a stream that takes sizes: it asks for them as client-go does, once open.
type sizingExecutor struct {
	fakeExecutor
	sizes chan remotecommand.TerminalSize
	over  chan struct{}
}

func (f *sizingExecutor) StreamWithContext(ctx context.Context, o remotecommand.StreamOptions) error {
	if o.TerminalSizeQueue != nil {
		go func() {
			defer close(f.over)
			for {
				size := o.TerminalSizeQueue.Next()
				if size == nil {
					return
				}
				f.sizes <- *size
			}
		}()
	}
	return f.fakeExecutor.StreamWithContext(ctx, o)
}

func sizeFrame(columns, rows int) []byte {
	return []byte{shellSizes, byte(columns >> 8), byte(columns), byte(rows >> 8), byte(rows)}
}

func TestStreamShell_TakesSizesAndTypesNone(t *testing.T) {
	withHangupGrace(t, 100*time.Millisecond)
	orig := shellSizeEvery
	shellSizeEvery = time.Millisecond
	t.Cleanup(func() { shellSizeEvery = orig })
	fake := &sizingExecutor{sizes: make(chan remotecommand.TerminalSize, 8), over: make(chan struct{})}
	useExecutor(t, fake)
	c, done := serveShell(t)

	told := false
	for !told {
		ch, s := readFrame(t, c)
		told = ch == shellSizes && s == ""
	}
	given := func() remotecommand.TerminalSize {
		t.Helper()
		select {
		case size := <-fake.sizes:
			return size
		case <-time.After(5 * time.Second):
			t.Fatal("no size reached the stream")
			return remotecommand.TerminalSize{}
		}
	}
	send := func(kind int, data []byte) {
		t.Helper()
		if err := c.WriteMessage(kind, data); err != nil {
			t.Fatal(err)
		}
	}
	send(websocket.BinaryMessage, sizeFrame(100, 30))
	if got := given(); got != (remotecommand.TerminalSize{Width: 100, Height: 30}) {
		t.Fatalf("size = %+v", got)
	}
	// past the bounds it is cut to them; a zero side is nothing
	send(websocket.BinaryMessage, sizeFrame(0, 30))
	select {
	case size := <-fake.sizes:
		t.Fatalf("a side of zero was given as a size: %+v", size)
	case <-time.After(100 * time.Millisecond):
	}
	send(websocket.BinaryMessage, sizeFrame(65535, 65535))
	if got := given(); got != (remotecommand.TerminalSize{Width: maxShellColumns, Height: maxShellRows}) {
		t.Fatalf("size = %+v", got)
	}
	// the same bytes as text are keys, and so is another binary frame
	send(websocket.TextMessage, sizeFrame(65, 66))
	send(websocket.BinaryMessage, []byte("ls\r"))
	want := "\r" + string(sizeFrame(65, 66)) + "ls\r"
	for end := time.Now().Add(5 * time.Second); string(fake.gotStdin()) != want; time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("stdin = %q, want %q", fake.gotStdin(), want)
		}
	}
	select {
	case size := <-fake.sizes:
		t.Fatalf("keys were read as a size: %+v", size)
	default:
	}
	c.Close()
	waitDone(t, done)
	select {
	case <-fake.over:
	case <-time.After(5 * time.Second):
		t.Fatal("Next did not return nil once the stream was over")
	}
}

func TestSizeQueue_GivesTheNewestAndSpacesThem(t *testing.T) {
	orig := shellSizeEvery
	shellSizeEvery = 80 * time.Millisecond
	t.Cleanup(func() { shellSizeEvery = orig })
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	told := 0
	q := newSizeQueue(ctx, writerFunc(func(p []byte) (int, error) { told++; return 0, nil }), nil)
	for i := 1; i <= 50; i++ {
		q.put(remotecommand.TerminalSize{Width: uint16(i), Height: 10})
	}
	if got := q.Next(); got == nil || got.Width != 50 {
		t.Fatalf("Next = %+v, want the newest", got)
	}
	start := time.Now()
	q.put(remotecommand.TerminalSize{Width: 60, Height: 10})
	if got := q.Next(); got == nil || got.Width != 60 {
		t.Fatalf("Next = %+v", got)
	}
	if since := time.Since(start); since < 60*time.Millisecond {
		t.Fatalf("the second size came after %v", since)
	}
	// the size the program has already is not said again
	q.put(remotecommand.TerminalSize{Width: 60, Height: 10})
	time.AfterFunc(200*time.Millisecond, cancel)
	if got := q.Next(); got != nil {
		t.Fatalf("Next = %+v, want nil", got)
	}
	if told != 1 {
		t.Fatalf("the screen was told %d times", told)
	}
}

type writerFunc func([]byte) (int, error)

func (f writerFunc) Write(p []byte) (int, error) { return f(p) }

func serveShell(t *testing.T) (*websocket.Conn, <-chan error) {
	t.Helper()
	done := make(chan error, 1)
	up := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := up.Upgrade(w, r, nil)
		if err != nil {
			done <- err
			return
		}
		defer conn.Close()
		done <- streamShell(r.Context(), conn, readFrames(r.Context(), conn), &rest.Config{}, &url.URL{Path: "/x"}, nil, "", shellFull)
	}))
	t.Cleanup(srv.Close)
	c, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	return c, done
}
