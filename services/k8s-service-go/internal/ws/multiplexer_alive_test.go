package ws

import (
	"bytes"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// aliveSocketTo opens a socket on m as a global admin, at the address with the query given.
func aliveSocketTo(t *testing.T, m *Multiplexer, query string) *websocket.Conn {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		m.HandleWebSocket(w, r.WithContext(auth.WithPayload(r.Context(), auth.TokenPayload{Perms: everyCluster})))
	}))
	t.Cleanup(server.Close)
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+query, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	return conn
}

func readRaw(t *testing.T, conn *websocket.Conn, within time.Duration) ([]byte, error) {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(within))
	_, p, err := conn.ReadMessage()
	return p, err
}

// A socket that asks for them (alive=1) gets an ALIVE frame before anything else, also before the answer to a REQUEST it
// sent at once, and one every beat after it, pings or not: the page, which does not see a ping, knows from them that
// the connection still carries what the server sends.
func TestASocketThatAsksGetsAnAliveFrameFirstAndEveryBeat(t *testing.T) {
	m := muxOn(t, eventThenHold)
	m.pingEvery = time.Hour
	m.aliveEvery = 50 * time.Millisecond
	conn := aliveSocketTo(t, m, "?cluster=c1&alive=1")
	request(t, conn, "REQUEST", "c1", "/api/v1/pods", "watch=1")

	want := []byte(`{"type":"ALIVE","path":"","query":"","everyMs":50}`)
	first, err := readRaw(t, conn, 5*time.Second)
	if err != nil || !bytes.Equal(first, want) {
		t.Fatalf("first frame = %q (%v), want %q", first, err, want)
	}
	data, alives := 0, 0
	deadline := time.Now().Add(5 * time.Second)
	for (data == 0 || alives < 2) && time.Now().Before(deadline) {
		p, err := readRaw(t, conn, 5*time.Second)
		if err != nil {
			t.Fatalf("read after the first frame: %v", err)
		}
		if bytes.Equal(p, want) {
			alives++
		} else if strings.HasPrefix(string(p), `{"type":"DATA"`) {
			data++
		}
	}
	if data == 0 || alives < 2 {
		t.Fatalf("after the first frame: DATA %d, ALIVE %d; want the watch's DATA and an ALIVE every beat", data, alives)
	}
}

// The frame names its beat, which the page multiplies by its missed beats (watchMultiplexer.ts ALIVE_BEATS, 3): a
// healthy socket's longest wait for one, a beat and a frame's whole write before it, stays under that.
func TestTheAliveFrameNamesItsBeatAndAHealthySocketStaysInsideThePagesWait(t *testing.T) {
	var frame struct {
		Type    string `json:"type"`
		Path    string `json:"path"`
		Query   string `json:"query"`
		EveryMs int64  `json:"everyMs"`
	}
	if err := json.Unmarshal(aliveFrame(aliveBeat), &frame); err != nil {
		t.Fatal(err)
	}
	if frame.Type != "ALIVE" || frame.Path != "" || frame.Query != "" || frame.EveryMs != aliveBeat.Milliseconds() {
		t.Fatalf("frame = %+v, want ALIVE with empty path and query and everyMs %d", frame, aliveBeat.Milliseconds())
	}
	const pageBeats = 3
	if longest := aliveBeat + writeWait; longest >= pageBeats*aliveBeat {
		t.Fatalf("a healthy socket may go %v without a frame, at or past the page's wait of %v", longest, pageBeats*aliveBeat)
	}
	if aliveBeat >= pingPeriod {
		t.Fatalf("the beat %v is not shorter than the ping's %v: the page would wait no less than before", aliveBeat, pingPeriod)
	}
}

// A socket that does not ask gets the frames it got before: the watch's answer and nothing with the pings or beats.
func TestASocketThatDoesNotAskGetsNoAliveFrame(t *testing.T) {
	m := muxOn(t, eventThenHold)
	m.pingEvery = 50 * time.Millisecond
	m.aliveEvery = 50 * time.Millisecond
	conn := aliveSocketTo(t, m, "?cluster=c1")
	request(t, conn, "REQUEST", "c1", "/api/v1/pods", "watch=1")

	first, err := readRaw(t, conn, 5*time.Second)
	if err != nil || !strings.HasPrefix(string(first), `{"type":"DATA"`) {
		t.Fatalf("first frame = %q (%v), want the watch's DATA", first, err)
	}
	// six pings go by; a frame among them would be an ALIVE (the watch holds after its one event)
	p, err := readRaw(t, conn, 300*time.Millisecond)
	var timeout net.Error
	if !errors.As(err, &timeout) || !timeout.Timeout() {
		t.Fatalf("a socket that did not ask got %q (%v) while the pings went by, want no frame", p, err)
	}
}
