package main

import (
	"bufio"
	"errors"
	"io"
	"net"
	"net/http"
	"syscall"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/probe"
)

// keptConn is one connection a gateway keeps to the server for its next requests.
type keptConn struct {
	conn net.Conn
	r    *bufio.Reader
}

func keep(t *testing.T, addr string) *keptConn {
	t.Helper()
	c, err := net.DialTimeout("tcp", addr, 2*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	return &keptConn{conn: c, r: bufio.NewReader(c)}
}

func (k *keptConn) send(t *testing.T, path string) {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, "http://kubeast"+path, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := req.Write(k.conn); err != nil {
		t.Fatal(err)
	}
}

func (k *keptConn) answer(t *testing.T) *http.Response {
	t.Helper()
	_ = k.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	resp, err := http.ReadResponse(k.r, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(io.Discard, resp.Body); err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	return resp
}

// closedByServer reports whether the server ended the connection: a read finds its end, not a deadline.
func (k *keptConn) closedByServer() (bool, error) {
	_ = k.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, err := k.r.ReadByte()
	return errors.Is(err, io.EOF) || errors.Is(err, syscall.ECONNRESET), err
}

// A server that leaves ends the connections a gateway keeps to it, the one idle then and the one whose answer is
// under way, so the gateway's next request opens a new connection through the Service, to a server that stays. On
// the 0.8.3 machine runs a leaving stream server refused a followed log's reconnect once a second for the drain's
// whole wait (60 s), on nginx's kept connections, while the next server had been ready for 12 s.
func TestLeavingEndsTheConnectionsAGatewayKeeps(t *testing.T) {
	underWay, answer := make(chan struct{}), make(chan struct{})
	srv := newHTTPServer("", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/under-way" {
			close(underWay)
			<-answer
		}
		_, _ = io.WriteString(w, "ok")
	}))
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })

	idle := keep(t, ln.Addr().String())
	idle.send(t, "/")
	if resp := idle.answer(t); resp.Close {
		t.Fatal("before the server leaves, its answer closes the connection: there is nothing for a gateway to keep")
	}
	busy := keep(t, ln.Addr().String())
	busy.send(t, "/under-way")
	<-underWay

	ready := probe.New()
	leave(ready, srv)
	if !ready.Leaving() {
		t.Fatal("leave did not mark the server as leaving")
	}

	if closed, err := idle.closedByServer(); !closed {
		t.Fatalf("the connection idle when the server left is still open for the gateway's next request: %v", err)
	}
	close(answer)
	if resp := busy.answer(t); !resp.Close {
		t.Fatal("the answer under way when the server left keeps its connection for the gateway's next request")
	}
	if closed, err := busy.closedByServer(); !closed {
		t.Fatalf("the connection of the answer under way stays open after it: %v", err)
	}
}
