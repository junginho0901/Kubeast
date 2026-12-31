package handler

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// After the socket has sent its close, what the program still writes has no one to go to: that is no error, so the
// stream's copy does not log one each time a terminal is closed.
func TestShellOutputAfterTheCloseWasSentIsNotAnError(t *testing.T) {
	got := make(chan error, 1)
	up := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := up.Upgrade(w, r, nil)
		if err != nil {
			got <- err
			return
		}
		defer conn.Close()
		_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""), time.Now().Add(time.Second))
		_, err = (&shellWriter{conn: conn}).channel(shellStdout).Write([]byte("late"))
		got <- err
	}))
	t.Cleanup(srv.Close)
	c, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	select {
	case err := <-got:
		if err != nil {
			t.Errorf("write after close: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no answer")
	}
}
