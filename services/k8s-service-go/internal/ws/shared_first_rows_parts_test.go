package ws

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// cutRows is a list body of n items of about size bytes each, as a list route writes it (a JSON array and a newline),
// and its items cut into parts of whole items of at most FirstRowsPart, as internal/handler cuts a body past it.
func cutRows(n, size int) ([]byte, [][2]int) {
	var b bytes.Buffer
	var parts [][2]int
	b.WriteString("[")
	for i := range n {
		if i > 0 {
			b.WriteString(",")
		}
		start := b.Len()
		fmt.Fprintf(&b, `{"name":"cm-%05d","namespace":"team-a","data":%q}`, i, strings.Repeat("x", size))
		end := b.Len()
		if len(parts) == 0 || end-parts[len(parts)-1][0] > FirstRowsPart {
			parts = append(parts, [2]int{start, end})
		} else {
			parts[len(parts)-1][1] = end
		}
	}
	b.WriteString("]\n")
	if b.Len() <= FirstRowsPart {
		parts = nil
	}
	return b.Bytes(), parts
}

// rowsOf is the items of a ROWS frame's data, and its head up to the data.
func rowsOf(t *testing.T, raw []byte) (string, []json.RawMessage) {
	t.Helper()
	i := bytes.Index(raw, []byte(`,"data":`))
	if i < 0 || !bytes.HasSuffix(raw, []byte("}")) {
		t.Fatalf("not a ROWS frame: %.200s", raw)
	}
	var items []json.RawMessage
	if err := json.Unmarshal(raw[i+len(`,"data":`):len(raw)-1], &items); err != nil {
		t.Fatalf("a ROWS frame's data is no array: %v", err)
	}
	return string(raw[:i]), items
}

// A body cut into parts goes as one ROWS per part, with the same head, each an array of the part's items and none
// past FirstRowsPart with its brackets; between two of them the writer sends what the socket owes; the ROWS together
// are the body's items in order, and ROWS_END counts them. An empty body is one ROWS of it as it is.
func TestALongListsRowsGoAsPartsWithWhatTheSocketOwesBetween(t *testing.T) {
	body, parts := cutRows(1800, 600)
	if len(parts) < 4 {
		t.Fatalf("%d parts of a body of %d bytes", len(parts), len(body))
	}
	cases := []struct {
		name  string
		body  []byte
		parts [][2]int
		count int
	}{
		{"cut", body, parts, 1800},
		{"empty", []byte("[]\n"), nil, 0},
	}
	for _, c := range cases {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			conn, err := upgrader.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer conn.Close()
			msg := RequestMessage{Type: "REQUEST", ClusterID: "c1", Path: "/api/v1/namespaces/team-a/configmaps", Query: "watch=1"}.frame("ROWS")
			msg.N = 3
			msg.rows = &firstRowsOut{body: c.body, count: c.count, parts: c.parts}
			between := func() error { return conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"OWED"}`)) }
			if err := writeFirstRows(context.Background(), conn, &msg, between); err != nil {
				t.Errorf("%s: %v", c.name, err)
			}
			_, _, _ = conn.ReadMessage()
		}))
		conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
		if err != nil {
			t.Fatal(err)
		}
		_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
		wantHead := `{"type":"ROWS","clusterId":"c1","path":"/api/v1/namespaces/team-a/configmaps","query":"watch=1","n":3`
		var got []json.RawMessage
		var kinds []string
		for {
			_, raw, err := conn.ReadMessage()
			if err != nil {
				t.Fatalf("%s: %v", c.name, err)
			}
			switch {
			case bytes.HasPrefix(raw, []byte(`{"type":"ROWS",`)):
				kinds = append(kinds, "ROWS")
				if c.parts == nil && string(raw) != wantHead+`,"data":`+string(c.body)+`}` {
					t.Fatalf("%s: a body of one part is not as it was: %s", c.name, raw)
				}
				h, items := rowsOf(t, raw)
				if h != wantHead {
					t.Fatalf("%s: head %s", c.name, h)
				}
				if n := len(raw) - len(wantHead+`,"data":}`); c.parts != nil && n > FirstRowsPart+2 && len(items) > 1 {
					t.Fatalf("%s: a ROWS of %d items holds %d bytes of rows", c.name, len(items), n)
				}
				got = append(got, items...)
				continue
			case bytes.Equal(raw, []byte(`{"type":"OWED"}`)):
				kinds = append(kinds, "OWED")
				continue
			}
			var end rowsFrame
			if err := json.Unmarshal(raw, &end); err != nil || end.Type != frameRowsEnd || end.N != 3 || end.Data.Count != c.count {
				t.Fatalf("%s: last frame %s", c.name, raw)
			}
			break
		}
		want := []string{"ROWS"}
		for range max(len(c.parts), 1) - 1 {
			want = append(want, "OWED", "ROWS")
		}
		if strings.Join(kinds, " ") != strings.Join(want, " ") {
			t.Errorf("%s: frames %v, want %v", c.name, kinds, want)
		}
		var items []json.RawMessage
		if err := json.Unmarshal(c.body, &items); err != nil {
			t.Fatal(err)
		}
		if len(got) != len(items) {
			t.Fatalf("%s: %d items in the ROWS, %d in the body", c.name, len(got), len(items))
		}
		for i := range items {
			if !bytes.Equal(got[i], items[i]) {
				t.Fatalf("%s: item %d is %s, the body's %s", c.name, i, got[i], items[i])
			}
		}
		_ = conn.Close()
		server.Close()
	}
}

// smallBuffers is a listener whose connections keep little unsent in the kernel, as cmd/server's send buffer cap does.
type smallBuffers struct{ net.Listener }

func (l smallBuffers) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if tc, ok := c.(*net.TCPConn); ok {
		_ = tc.SetWriteBuffer(8 << 10)
	}
	return c, err
}

// slowAliveSocket opens a socket on m that asks for ALIVE frames, served and read with small kernel buffers, so the
// server's writes wait while the test does not read.
func slowAliveSocket(t *testing.T, m *Multiplexer) *websocket.Conn {
	t.Helper()
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		m.HandleWebSocket(w, r.WithContext(auth.WithPayload(r.Context(), auth.TokenPayload{Perms: everyCluster})))
	}))
	server.Listener = smallBuffers{server.Listener}
	server.Start()
	t.Cleanup(server.Close)
	dialer := websocket.Dialer{NetDial: func(network, addr string) (net.Conn, error) {
		c, err := net.Dial(network, addr)
		if tc, ok := c.(*net.TCPConn); ok {
			_ = tc.SetReadBuffer(8 << 10)
		}
		return c, err
	}}
	conn, _, err := dialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"?cluster=c1&alive=1", nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	return conn
}

// While a long list's first rows go to a socket that reads them slowly, the ALIVE frames whose beat came go between two
// of its ROWS, so the page, which lets a socket go after three beats with no frame, keeps it; the ROWS still join into
// the list.
func TestAliveGoesBetweenTheRowsOfALongListOnASlowSocket(t *testing.T) {
	r, rows := newRowsRig(t, firstRowsOn, true)
	r.m.pingEvery = time.Hour
	r.m.aliveEvery = 40 * time.Millisecond
	body, parts := cutRows(2400, 600)
	if len(body) > firstRowsMax || len(parts) < 4 {
		t.Fatalf("a body of %d bytes in %d parts", len(body), len(parts))
	}
	rows.set(func(f *fakeRows) { f.body, f.count, f.parts = body, 2400, parts })
	conn := slowAliveSocket(t, r.m)
	if err := conn.WriteJSON(RequestMessage{Type: "REQUEST", ClusterID: "c1", Path: nsPath("deployments", "team-a"), Query: "watch=1", Rows: true}); err != nil {
		t.Fatal(err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(20 * time.Second))
	alive := []byte(`{"type":"ALIVE","path":"","query":"","everyMs":40}`)
	var got []json.RawMessage
	rowsSeen, alivesBetween, count := 0, 0, -1
	for count < 0 {
		_, raw, err := conn.ReadMessage()
		if err != nil {
			t.Fatalf("after %d ROWS: %v", rowsSeen, err)
		}
		switch {
		case bytes.Equal(raw, alive):
			if rowsSeen > 0 {
				alivesBetween++
			}
		case bytes.HasPrefix(raw, []byte(`{"type":"ROWS",`)):
			_, items := rowsOf(t, raw)
			got = append(got, items...)
			if rowsSeen++; rowsSeen == 1 {
				time.Sleep(10 * r.m.aliveEvery) // a slow reader: the next ROWS waits in the server's write
			}
		default:
			var f rowsFrame
			if err := json.Unmarshal(raw, &f); err != nil {
				t.Fatalf("frame %s: %v", raw, err)
			}
			if f.Type == frameRowsEnd {
				count = f.Data.Count
			}
		}
	}
	if rowsSeen != len(parts) || count != 2400 || len(got) != 2400 {
		t.Fatalf("%d ROWS (want %d), %d items, ROWS_END %d", rowsSeen, len(parts), len(got), count)
	}
	if alivesBetween == 0 {
		t.Fatal("no ALIVE between the first ROWS and ROWS_END")
	}
	if c := firstRowsCounts(t, r.m); c["sent "] != 1 {
		t.Fatalf("counts %v, want one sent", c)
	}
}

// A body past firstRowsMax goes as no rows: the cycle says ROWS_NONE{big}, the screen reads the list itself, and
// compare mode does not read it again as the person.
func TestABodyPastTheCapSaysBig(t *testing.T) {
	check := firstRowsOn
	check.FirstRowsCheck = true
	body, parts := cutRows(3600, 600)
	if len(body) <= firstRowsMax {
		t.Fatalf("a body of %d bytes is within the cap", len(body))
	}
	for _, limits := range []sharedwatch.Limits{firstRowsOn, check} {
		r, rows := newRowsRig(t, limits, true)
		rows.set(func(f *fakeRows) { f.body, f.count, f.parts = body, 3600, parts })
		conn := rowsList(t, r.m, "deployments", "team-a", "watch=1", true)
		if f, raw := nextRaw(t, conn); f.Type != "RESYNC" || f.N != 1 || !f.Data.Rows {
			t.Fatalf("check %v: first frame %s", limits.FirstRowsCheck, raw)
		}
		if _, raw := nextRaw(t, conn); raw != head("ROWS_NONE", "deployments", "team-a", "watch=1")+`,"n":1,"data":{"reason":"big"}}` {
			t.Fatalf("check %v: %.300s", limits.FirstRowsCheck, raw)
		}
		noFrameFor(t, conn, 100*time.Millisecond)
		if c := firstRowsCounts(t, r.m); c["none big"] != 1 || c["sent "] != 0 {
			t.Errorf("check %v: counts %v", limits.FirstRowsCheck, c)
		}
		if n := rows.personReads.Load(); n != 0 {
			t.Errorf("check %v: %d reads as the person", limits.FirstRowsCheck, n)
		}
	}
	// a reason that comes before it in the decision is that reason, so a person refused the list learns nothing of its size
	r, rows := newRowsRig(t, firstRowsOn, true)
	rows.set(func(f *fakeRows) { f.body, f.count, f.parts, f.access = body, 3600, parts, "refused" })
	conn := rowsList(t, r.m, "deployments", "team-a", "watch=1", true)
	nextRaw(t, conn)
	if _, raw := nextRaw(t, conn); !strings.Contains(raw, `"reason":"refused"`) {
		t.Fatalf("refused and big: %s", raw)
	}
}
