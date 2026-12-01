package sharedwatch

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/pkg/redisacl"
)

// chartHelpers holds the chart's Redis users (kubeast.redisUsersAcl).
const chartHelpers = "../../../../helm/kubeast/templates/_helpers.tpl"

// redisRecorder is a Redis stand-in for the notices: it refuses HELLO, so the client signs in with AUTH, records every
// command and the channel each SUBSCRIBE and PUBLISH names, and after SUBSCRIBE sends the messages it was given.
type redisRecorder struct {
	ln       net.Listener
	messages []string

	mu       sync.Mutex
	commands []string
	auths    []string
	channels map[string][]string
	payloads []string
}

func newRedisRecorder(t *testing.T, messages []string) *redisRecorder {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s := &redisRecorder{ln: ln, messages: messages, channels: map[string][]string{}}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go s.serve(conn)
		}
	}()
	return s
}

func (s *redisRecorder) serve(conn net.Conn) {
	defer conn.Close()
	r := bufio.NewReader(conn)
	subscribed := false
	for {
		args, err := readCommand(r)
		if err != nil {
			return
		}
		name := strings.ToUpper(args[0])
		s.mu.Lock()
		s.commands = append(s.commands, name)
		switch {
		case name == "AUTH":
			s.auths = append(s.auths, strings.Join(args[1:], " "))
		case (name == "SUBSCRIBE" || name == "PUBLISH") && len(args) > 1:
			s.channels[name] = append(s.channels[name], args[1])
			if name == "PUBLISH" && len(args) > 2 {
				s.payloads = append(s.payloads, args[2])
			}
		}
		s.mu.Unlock()
		reply := "+OK\r\n"
		switch name {
		case "HELLO":
			reply = "-ERR unknown command 'HELLO'\r\n"
		case "PING":
			reply = "+PONG\r\n"
			if subscribed {
				reply = "*2\r\n" + bulk("pong") + bulk("")
			}
		case "PUBLISH":
			reply = ":0\r\n"
		case "SUBSCRIBE":
			subscribed = true
			reply = "*3\r\n" + bulk("subscribe") + bulk(args[1]) + ":1\r\n"
			for _, m := range s.messages {
				reply += "*3\r\n" + bulk("message") + bulk(args[1]) + bulk(m)
			}
		case "UNSUBSCRIBE":
			ch := ""
			if len(args) > 1 {
				ch = args[1]
			}
			reply = "*3\r\n" + bulk("unsubscribe") + bulk(ch) + ":0\r\n"
		}
		if _, err := io.WriteString(conn, reply); err != nil {
			return
		}
	}
}

func (s *redisRecorder) port() int { return s.ln.Addr().(*net.TCPAddr).Port }

func bulk(s string) string { return "$" + strconv.Itoa(len(s)) + "\r\n" + s + "\r\n" }

func readCommand(r *bufio.Reader) ([]string, error) {
	line, err := r.ReadString('\n')
	if err != nil {
		return nil, err
	}
	n, err := strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(line, "*")))
	if err != nil || n < 1 {
		return nil, fmt.Errorf("not a command: %q", line)
	}
	args := make([]string, 0, n)
	for range n {
		head, err := r.ReadString('\n')
		if err != nil {
			return nil, err
		}
		size, err := strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(head, "$")))
		if err != nil {
			return nil, err
		}
		buf := make([]byte, size+2)
		if _, err := io.ReadFull(r, buf); err != nil {
			return nil, err
		}
		args = append(args, string(buf[:size]))
	}
	return args, nil
}

// What the off list's notices send to Redis is what the chart's Redis user k8s-service may run, on a channel under
// kubeast: — an install with redis.acl refuses anything else and a replica would hear no change but on its clock. A
// notice of another process asks for a reading, its own and one past the payload limit do not, and subscribing asks
// for one, since the notices sent before it are gone.
func TestTheOffListNoticesSendWhatTheChartsRedisUserMayRun(t *testing.T) {
	long := `{"version":9,"from":"` + strings.Repeat("x", noticeMaxPayload) + `"}`
	s := newRedisRecorder(t, []string{`{"version":5,"from":"another-replica"}`, long, `{"version":7,"from":"this-replica"}`})
	rdb := redis.NewClient(cache.Options("127.0.0.1", s.port(), 3, "k8s-service", "pw-k8s"))
	t.Cleanup(func() { _ = rdb.Close() })
	n := NewNotices(rdb)
	n.self = "this-replica"
	reads := make(chan struct{}, 8)
	got := 0
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	// a channel of room 8 here, so every request shows; Sync's own has room for one
	go func() { n.Listen(ctx, reads); close(done) }()
	deadline := time.After(5 * time.Second)
	for got < 2 {
		select {
		case <-reads:
			got++
		case <-deadline:
			t.Fatalf("readings asked %d, want 2 (subscribed, another replica's notice)", got)
		}
	}
	n.Publish(context.Background(), 6)
	time.Sleep(50 * time.Millisecond)
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Listen did not return after its context ended")
	}
	if extra := len(reads); extra != 0 {
		t.Fatalf("%d more readings asked (its own notice or the long one)", extra)
	}

	channel := NoticeChannelFor(3)
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.auths) == 0 || s.auths[0] != "k8s-service pw-k8s" {
		t.Fatalf("AUTH %q", s.auths)
	}
	for _, cmd := range []string{"SUBSCRIBE", "PUBLISH"} {
		if got := s.channels[cmd]; len(got) != 1 || got[0] != channel || !strings.HasPrefix(got[0], "kubeast:") {
			t.Fatalf("%s on %q, want once on %s", cmd, got, channel)
		}
	}
	if len(s.payloads) != 1 || !strings.Contains(s.payloads[0], `"version":6`) || !strings.Contains(s.payloads[0], `"from":"`+n.self+`"`) {
		t.Fatalf("published %q", s.payloads)
	}
	allowed, err := redisacl.Commands(chartHelpers, "k8s-service")
	if err != nil {
		t.Fatal(err)
	}
	if refused := redisacl.Refused(s.commands, allowed); len(refused) > 0 {
		t.Fatalf("the off list's notices send %s, which the chart's Redis user k8s-service does not allow: add it to that user's line in helm/kubeast/templates/_helpers.tpl (kubeast.redisUsersAcl) with a case in tests/redis_test.yaml (sent: %v)",
			strings.Join(refused, ", "), s.commands)
	}
}

func TestWithoutRedisTheNoticesDoNothing(t *testing.T) {
	var n *Notices = NewNotices(nil)
	n.Publish(context.Background(), 1)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	n.Listen(ctx, make(chan struct{}, 1))
}
