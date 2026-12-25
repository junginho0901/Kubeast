package auditsink

// The bytes each sink puts on the wire, held in testdata/wire. They use only
// SinkConfig.build and Sink.Send, so a change of what is behind them leaves this
// file as it is. UPDATE_SINK_WIRE=1 writes the files again.

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// wireInline is the largest body a golden file holds as it is.
const wireInline = 4 << 10

func wireBody(b []byte) string {
	if len(b) <= wireInline {
		return string(b)
	}
	sum := sha256.Sum256(b)
	return fmt.Sprintf("len=%d sha256=%s", len(b), hex.EncodeToString(sum[:]))
}

func wireRequest(method, target string, header http.Header, body []byte) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s %s\n", method, target)
	names := make([]string, 0, len(header))
	for k := range header {
		names = append(names, k)
	}
	slices.Sort(names)
	for _, k := range names {
		for _, v := range header[k] {
			fmt.Fprintf(&b, "%s: %s\n", k, v)
		}
	}
	fmt.Fprintf(&b, "\n%s\n", wireBody(body))
	return b.String()
}

func wireGolden(t *testing.T, name, got string) {
	t.Helper()
	path := filepath.Join("testdata", "wire", name+".txt")
	if os.Getenv("UPDATE_SINK_WIRE") == "1" {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(got), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%v (UPDATE_SINK_WIRE=1 writes it)", err)
	}
	if got != string(want) {
		t.Errorf("%s differs\ngot:\n%s\nwant:\n%s", path, got, want)
	}
}

type wireReceiver struct {
	mu     sync.Mutex
	status int
	answer string
	header map[string]string
	got    []string
}

func (w *wireReceiver) ServeHTTP(rw http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	w.mu.Lock()
	defer w.mu.Unlock()
	w.got = append(w.got, wireRequest(r.Method, r.RequestURI, r.Header, body))
	for k, v := range w.header {
		rw.Header().Set(k, v)
	}
	rw.WriteHeader(w.status)
	_, _ = io.WriteString(rw, strings.ReplaceAll(w.answer, "{host}", r.Host))
}

func (w *wireReceiver) requests() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return fmt.Sprintf("requests: %d\n", len(w.got)) + strings.Join(w.got, "---\n")
}

type wireCase struct {
	format  string
	path    string
	secrets map[string]string
	webhook WebhookConfig
}

func (c wireCase) sink(t *testing.T, base string) Sink {
	t.Helper()
	return webhook(t, c.format, base+c.path, c.secrets, func(sc *SinkConfig) {
		sc.Webhook.ChatID, sc.Webhook.Severity = c.webhook.ChatID, c.webhook.Severity
	})
}

func (c wireCase) sent(t *testing.T, events []Event) string {
	t.Helper()
	recv := &wireReceiver{status: http.StatusOK}
	srv := httptest.NewServer(recv)
	defer srv.Close()
	if err := c.sink(t, srv.URL).Send(context.Background(), events); err != nil {
		t.Fatal(err)
	}
	return recv.requests()
}

var (
	wireJSON      = wireCase{format: "json", path: "/hook?key=v", secrets: map[string]string{"hmacSecret": "s3cret"}}
	wireSlack     = wireCase{format: "slack", path: "/services/T0/B0/x"}
	wireTeams     = wireCase{format: "teams", path: "/workflows/0/invoke?api-version=1&sig=x"}
	wireDiscord   = wireCase{format: "discord", path: "/api/webhooks/0/x"}
	wireTelegram  = wireCase{format: "telegram", path: "/", secrets: map[string]string{"botToken": "123:abc"}, webhook: WebhookConfig{ChatID: "-1001"}}
	wirePagerDuty = wireCase{format: "pagerduty", path: "/v2/enqueue", secrets: map[string]string{"routingKey": "R1"}}
)

// markedEvents hold what formatting could change: control characters, markup,
// a long error, more than three actions and fields that are left out.
func markedEvents() []Event {
	t := time.Date(2026, 10, 5, 7, 1, 2, 0, time.UTC)
	return []Event{
		{ID: 1, Time: t, Action: "k8s.pod.delete", Result: "failure", ActorEmail: "a_b@example.com", TargetType: "pod",
			TargetID: "[click](https://example.test/) **bold** @everyone <@&1> `code` & #1 |x| ~y~ \\z", Error: "first\r\nsecond\t" + strings.Repeat("e", 300)},
		{ID: 2, Time: t, Action: "k8s.node.drain", Result: "unknown", ActorUserID: "u-1", Cluster: "prod"},
		{ID: 3, Time: t, Action: "admin.cluster.register", Result: "success", Before: []byte(`{"a":1}`), After: []byte(`{"a":"<2>"}`)},
		{ID: 4, Time: t, Action: "access.request.create", Result: "success", Namespace: "team", Error: "접근 거부 ✓"},
	}
}

func TestWireJSON(t *testing.T) {
	unsigned := wireJSON
	unsigned.secrets = nil
	wireGolden(t, "json", wireJSON.sent(t, sampleEvents())+"===\n"+unsigned.sent(t, markedEvents())+"===\n"+wireJSON.sent(t, nil))
}

func TestWireSlack(t *testing.T) {
	wireGolden(t, "slack", wireSlack.sent(t, sampleEvents())+"===\n"+wireSlack.sent(t, markedEvents()))
}

func TestWireDiscord(t *testing.T) {
	wireGolden(t, "discord", wireDiscord.sent(t, sampleEvents())+"===\n"+wireDiscord.sent(t, markedEvents())+"===\n"+wireDiscord.sent(t, longTargetEvents(20, 300)))
}

func TestWireTelegram(t *testing.T) {
	wireGolden(t, "telegram", wireTelegram.sent(t, sampleEvents())+"===\n"+wireTelegram.sent(t, markedEvents())+"===\n"+wireTelegram.sent(t, longTargetEvents(20, 300)))
}

func TestWireTeams(t *testing.T) {
	wireGolden(t, "teams", wireTeams.sent(t, sampleEvents())+"===\n"+wireTeams.sent(t, markedEvents()))
}

func TestWireTeamsSplit(t *testing.T) {
	oneLine := longTargetEvents(1, 0)
	oneLine[0].TargetType = strings.Repeat("t", 40<<10)
	wireGolden(t, "teams-split", wireTeams.sent(t, longTargetEvents(45, 2000))+"===\n"+wireTeams.sent(t, oneLine))
}

func TestWireChatChunks(t *testing.T) {
	wireGolden(t, "chat-chunks", wireSlack.sent(t, longTargetEvents(45, 200)))
}

func TestWirePagerDuty(t *testing.T) {
	info, critical := wirePagerDuty, wirePagerDuty
	info.webhook.Severity, critical.webhook.Severity = "info", "critical"
	wireGolden(t, "pagerduty", wirePagerDuty.sent(t, sampleEvents())+"===\n"+info.sent(t, markedEvents())+"===\n"+critical.sent(t, sampleEvents()))
}

func TestWirePagerDutyOversize(t *testing.T) {
	cut := sampleEvents()[0]
	cut.Before, cut.After = bigJSON(300000), bigJSON(300000)
	note := sampleEvents()[1]
	note.UserAgent = strings.Repeat("u", 600000)
	wireGolden(t, "pagerduty-oversize", wirePagerDuty.sent(t, []Event{cut, note}))
}

type wireTransport struct{ got []string }

func (w *wireTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	body, _ := io.ReadAll(r.Body)
	w.got = append(w.got, wireRequest(r.Method, r.URL.String(), r.Header, body))
	return &http.Response{StatusCode: http.StatusAccepted, Body: io.NopCloser(strings.NewReader("")), Request: r}, nil
}

// Without a url, telegram and pagerduty go to their public API.
func TestWirePublicAddresses(t *testing.T) {
	transport := &wireTransport{}
	before := http.DefaultTransport
	http.DefaultTransport = transport
	defer func() { http.DefaultTransport = before }()
	for _, c := range []wireCase{wireTelegram, wirePagerDuty} {
		c.path = ""
		if err := c.sink(t, "").Send(context.Background(), sampleEvents()[:1]); err != nil {
			t.Fatal(err)
		}
	}
	wireGolden(t, "public-addresses", strings.Join(transport.got, "---\n"))
}

func TestWireErrorTexts(t *testing.T) {
	var out strings.Builder
	record := func(name string, err error) {
		if err == nil {
			t.Fatalf("%s: want an error", name)
		}
		fmt.Fprintf(&out, "%s | %s\n", name, err)
	}
	refused := func(name string, c wireCase, recv *wireReceiver) {
		srv := httptest.NewServer(recv)
		defer srv.Close()
		record(name, c.sink(t, srv.URL).Send(context.Background(), sampleEvents()))
	}
	refused("json 500", wireJSON, &wireReceiver{status: 500, answer: "nope"})
	refused("teams 429", wireTeams, &wireReceiver{status: 429})
	refused("teams 429 retry-after", wireTeams, &wireReceiver{status: 429, header: map[string]string{"Retry-After": "7"}})
	refused("slack 404 echo", wireSlack, &wireReceiver{status: 404, answer: " no hook at http://{host}/services/T0/B0/x here "})
	refused("discord 400 long", wireDiscord, &wireReceiver{status: 400, answer: strings.Repeat("z", 9000)})
	refused("telegram 401 echo", wireTelegram, &wireReceiver{status: 401, answer: "bad token 123:abc"})
	refused("pagerduty 400", wirePagerDuty, &wireReceiver{status: 400, answer: `{"status":"invalid event"}`})
	refused("json 307", wireJSON, &wireReceiver{status: 307, header: map[string]string{"Location": "/elsewhere"}})

	// nothing listens on port 1
	for _, c := range []wireCase{wireJSON, wireSlack, wireTeams, wireDiscord, wireTelegram, wirePagerDuty} {
		record(c.format+" no answer", c.sink(t, "http://127.0.0.1:1").Send(context.Background(), sampleEvents()))
	}
	record("slack bad address", webhook(t, "slack", "http://127.0.0.1:1/services/x\x7f", nil, nil).Send(context.Background(), sampleEvents()))

	for _, sc := range []SinkConfig{
		{Type: "webhook"},
		{Type: "webhook", Webhook: WebhookConfig{Format: "slack"}},
		{Type: "webhook", Webhook: WebhookConfig{Format: "teams"}},
		{Type: "webhook", Webhook: WebhookConfig{Format: "discord"}},
		{Type: "webhook", Webhook: WebhookConfig{Format: "telegram"}, secrets: map[string]string{"botToken": "x"}},
		{Type: "webhook", Webhook: WebhookConfig{Format: "telegram", ChatID: "1"}},
		{Type: "webhook", Webhook: WebhookConfig{Format: "pagerduty"}},
		{Type: "webhook", Webhook: WebhookConfig{Format: "pagerduty", Severity: "page"}, secrets: map[string]string{"routingKey": "R1"}},
		{Type: "webhook", Webhook: WebhookConfig{Format: "irc", URL: "http://x"}},
		{Type: "email"},
		{Type: "email", Email: EmailConfig{Host: "h", From: "f"}},
		{Type: "email", Email: EmailConfig{Host: "h", From: "f", To: []string{"t"}, TLS: "ssl"}},
		{Type: "email", Email: EmailConfig{Host: "h", From: "f", To: []string{"t"}, TLS: "none"}, secrets: map[string]string{"username": "u"}},
	} {
		_, err := sc.build()
		record(fmt.Sprintf("build %s %s", sc.Type, sc.Webhook.Format+sc.Email.TLS), err)
	}
	wireGolden(t, "error-texts", out.String())
}

// wireSMTP answers each command with the reply for its verb (250 ok when there
// is none) and keeps every line the client sent.
func wireSMTP(t *testing.T, replies map[string]string) (host string, port int, sent func() string) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	var mu sync.Mutex
	var lines strings.Builder
	done := make(chan struct{})
	go func() {
		defer close(done)
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		r := bufio.NewReader(conn)
		say := func(s string) { _, _ = conn.Write([]byte(s + "\r\n")) }
		say("220 fake")
		inData := false
		for {
			line, err := r.ReadString('\n')
			if err != nil {
				return
			}
			mu.Lock()
			lines.WriteString(line)
			mu.Unlock()
			if inData {
				if line == ".\r\n" {
					inData = false
					say("250 queued")
				}
				continue
			}
			verb, _, _ := strings.Cut(strings.ToUpper(strings.TrimSpace(line)), " ")
			switch {
			case replies[verb] != "":
				say(replies[verb])
			case verb == "DATA":
				inData = true
				say("354 go")
			case verb == "QUIT":
				say("221 bye")
				return
			default:
				say("250 ok")
			}
		}
	}()
	h, p, _ := net.SplitHostPort(ln.Addr().String())
	port, _ = strconv.Atoi(p)
	return h, port, func() string {
		<-done
		mu.Lock()
		defer mu.Unlock()
		return lines.String()
	}
}

func wireMail(t *testing.T, c EmailConfig, secrets map[string]string) Sink {
	t.Helper()
	c.From, c.To = "kubeast@example.com", []string{"sre@example.com", "ops@example.com"}
	s, err := (SinkConfig{Name: "m", Type: "email", Email: c, secrets: secrets}).build()
	if err != nil {
		t.Fatal(err)
	}
	return s
}

var wireDate = regexp.MustCompile(`(?m)^Date: [A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} \+0000\r$`)

func TestWireEmail(t *testing.T) {
	var out strings.Builder
	for _, events := range [][]Event{sampleEvents(), markedEvents()} {
		host, port, sent := wireSMTP(t, nil)
		if err := wireMail(t, EmailConfig{Host: host, Port: port, TLS: "none"}, nil).Send(context.Background(), events); err != nil {
			t.Fatal(err)
		}
		got := sent()
		if n := len(wireDate.FindAllString(got, -1)); n != 1 {
			t.Fatalf("%d Date lines of the expected form:\n%s", n, got)
		}
		out.WriteString(wireDate.ReplaceAllString(got, "Date: <date>\r") + "===\n")
	}
	if err := wireMail(t, EmailConfig{Host: "127.0.0.1", Port: 1, TLS: "none"}, nil).Send(context.Background(), nil); err != nil {
		t.Fatal(err)
	}
	wireGolden(t, "email", out.String())
}

func TestWireEmailErrorTexts(t *testing.T) {
	var out strings.Builder
	record := func(name string, port int, err error) {
		if err == nil {
			t.Fatalf("%s: want an error", name)
		}
		fmt.Fprintf(&out, "%s | %s\n", name, strings.ReplaceAll(err.Error(), "127.0.0.1:"+strconv.Itoa(port), "127.0.0.1:<port>"))
	}
	refused := func(name, mode string, replies map[string]string, secrets map[string]string) {
		host, port, sent := wireSMTP(t, replies)
		record(name, port, wireMail(t, EmailConfig{Host: host, Port: port, TLS: mode}, secrets).Send(context.Background(), sampleEvents()))
		for _, line := range strings.SplitAfter(sent(), "\n") {
			if mode != "tls" && line != "" {
				out.WriteString("  > " + line)
			}
		}
	}
	refused("starttls refused", "starttls", map[string]string{"STARTTLS": "502 no starttls"}, nil)
	refused("mail from refused", "none", map[string]string{"MAIL": "550 no sender"}, nil)
	refused("rcpt refused", "none", map[string]string{"RCPT": "550 no such user"}, nil)
	refused("data refused", "none", map[string]string{"DATA": "554 no data"}, nil)
	refused("tls against a plain server", "tls", nil, nil)

	record("no answer", 1, wireMail(t, EmailConfig{Host: "127.0.0.1", Port: 1, TLS: "none"}, nil).Send(context.Background(), sampleEvents()))
	// a cancelled send dials nothing and names the default port
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	for _, mode := range []string{"", "starttls", "none"} {
		record("default port "+mode, 0, wireMail(t, EmailConfig{Host: "127.0.0.1", TLS: mode}, nil).Send(cancelled, sampleEvents()))
	}
	wireGolden(t, "email-error-texts", out.String())
}
