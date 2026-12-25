package notify

import (
	"bufio"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

func TestSendDoesNotFollowARedirect(t *testing.T) {
	var elsewhere atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { elsewhere.Add(1) }))
	defer other.Close()
	for _, status := range []int{301, 302, 307, 308} {
		srv := httptest.NewServer(http.RedirectHandler(other.URL, status))
		err := newWebhook(t, WebhookConfig{}, fixed(WebhookValues{URL: srv.URL, HMACSecret: "key"})).Send(context.Background(), oneBatch())
		srv.Close()
		if err == nil || !strings.Contains(err.Error(), "HTTP "+strconv.Itoa(status)) || elsewhere.Load() != 0 {
			t.Errorf("%d: error %v, %d requests elsewhere", status, err, elsewhere.Load())
		}
	}
}

// Neither rule lets a metadata address through, by number or by name.
func TestSendRefusesAMetadataAddress(t *testing.T) {
	const want = "cloud metadata and link-local addresses are not allowed"
	for name, rule := range map[string]storeurl.Rule{"installer": installer, "listed": {Setting: "a.list", Allowed: func() []string {
		return []string{"169.254.169.254", "metadata.google.internal"}
	}}} {
		for _, url := range []string{"http://169.254.169.254/", "http://metadata.google.internal/", "http://[::ffff:169.254.169.254]/"} {
			w, err := NewWebhook(WebhookConfig{Format: "slack"}, fixed(WebhookValues{URL: url}), "test", rule)
			if err != nil {
				t.Fatal(err)
			}
			err = w.Send(context.Background(), oneBatch())
			var refused storeurl.Refusal
			if !errors.As(err, &refused) || err.Error() != "webhook slack: "+want {
				t.Errorf("%s %s: %v", name, url, err)
			}
		}
		e, err := NewEmail(EmailConfig{From: "a@example.com", To: []string{"b@example.com"}}, mailTo(&EmailValues{Host: "169.254.169.254"}), rule)
		if err != nil {
			t.Fatal(err)
		}
		if err := e.Send(context.Background(), oneBatch()); err == nil || err.Error() != "smtp: "+want {
			t.Errorf("%s mail: %v", name, err)
		}
	}
}

// A sender asks the rule it was given, not one of its own.
func TestSendHoldsToItsRule(t *testing.T) {
	recv, url := serve(t, http.StatusOK)
	w, err := NewWebhook(WebhookConfig{Format: "slack"}, fixed(WebhookValues{URL: url}), "test", storeurl.Rule{Setting: "a.list"})
	if err != nil {
		t.Fatal(err)
	}
	if err := w.Send(context.Background(), oneBatch()); err == nil || !strings.HasPrefix(err.Error(), "webhook slack: this address is the service's own machine") || len(recv.paths) != 0 {
		t.Fatalf("error %v, %d requests", err, len(recv.paths))
	}
}

// oneReply answers every connection with greeting, then replies with line to each command.
func oneReply(t *testing.T, greeting, line string) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		_, _ = io.WriteString(c, greeting+"\r\n")
		r := bufio.NewReader(c)
		for {
			cmd, err := r.ReadString('\n')
			if err != nil {
				return
			}
			reply := line
			if strings.HasPrefix(cmd, "EHLO") {
				reply = "250 hello"
			}
			_, _ = io.WriteString(c, reply+"\r\n")
		}
	}()
	_, p, _ := net.SplitHostPort(ln.Addr().String())
	port, _ := strconv.Atoi(p)
	return port
}

func TestRefusalTextIsTheStatusOnly(t *testing.T) {
	const mark = "MARK-7Q"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = io.WriteString(w, mark)
	}))
	defer srv.Close()
	values := WebhookValues{URL: srv.URL, HMACSecret: mark, BotToken: "1:x", RoutingKey: mark}
	for _, format := range []string{"json", "slack", "teams", "discord", "telegram", "pagerduty"} {
		err := newWebhook(t, WebhookConfig{Format: format, ChatID: "1"}, fixed(values)).Send(context.Background(), oneBatch(Page{DedupKey: "k"}))
		if err == nil || err.Error() != "webhook "+format+": HTTP 500" {
			t.Errorf("%s: %v", format, err)
		}
	}
	for name, c := range map[string]struct{ greeting, reply, want string }{
		"refused command":  {"220 fake", "535 " + mark, "smtp mail from: 535"},
		"refused greeting": {"554 " + mark, "250 ok", "smtp: 554"},
		"not smtp":         {mark + " nonsense", "250 ok", "smtp: not an SMTP answer"},
		"not smtp later":   {"220 fake", mark, "smtp mail from: not an SMTP answer"},
	} {
		port := oneReply(t, c.greeting, c.reply)
		e, err := NewEmail(EmailConfig{From: "a@example.com", To: []string{"b@example.com"}}, mailTo(&EmailValues{Host: "127.0.0.1", Port: port, TLS: "none"}), installer)
		if err != nil {
			t.Fatal(err)
		}
		if err := e.Send(context.Background(), oneBatch()); err == nil || err.Error() != c.want {
			t.Errorf("%s: %v, want %s", name, err, c.want)
		}
	}
}

// A caller that leaves ends the session of a server that says nothing, long before the time limit.
func TestMailEndsWithItsCaller(t *testing.T) {
	port := hangs(t)
	for _, mode := range []string{"starttls", "tls"} {
		e, err := NewEmail(EmailConfig{From: "a@example.com", To: []string{"b@example.com"}}, mailTo(&EmailValues{Host: "127.0.0.1", Port: port, TLS: mode}), installer)
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		time.AfterFunc(200*time.Millisecond, cancel)
		done := make(chan error, 1)
		go func() { done <- e.Send(ctx, oneBatch()) }()
		select {
		case err := <-done:
			if err == nil {
				t.Errorf("%s: sent to a server that says nothing", mode)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("%s: still waiting", mode)
		}
	}
}

// A batch without what the destination sends is an error, not a silent success.
func TestSendOfABatchThatLacksItsPart(t *testing.T) {
	recv, url := serve(t, http.StatusOK)
	whole := oneBatch(Page{DedupKey: "k"})
	noItems, noTitle, noBody, noPages := whole, whole, whole, whole
	noItems.Items, noTitle.Title, noBody.JSONBody, noPages.Pages = nil, nil, nil, nil
	values := fixed(WebhookValues{URL: url, BotToken: "t", RoutingKey: "r"})
	for _, c := range []struct {
		format string
		batch  Batch
		want   string
	}{
		{"json", noBody, "webhook json: the batch has no JSONBody"},
		{"pagerduty", noPages, "webhook pagerduty: the batch has no Pages"},
		{"slack", noItems, "webhook slack: the batch has no Items or Title"},
		{"teams", noTitle, "webhook teams: the batch has no Items or Title"},
		{"discord", noItems, "webhook discord: the batch has no Items or Title"},
		{"telegram", noTitle, "webhook telegram: the batch has no Items or Title"},
	} {
		err := newWebhook(t, WebhookConfig{Format: c.format, ChatID: "1"}, values).Send(context.Background(), c.batch)
		if err == nil || err.Error() != c.want || len(recv.paths) != 0 {
			t.Errorf("%s: %v (%d requests)", c.format, err, len(recv.paths))
		}
	}
	e, err := NewEmail(EmailConfig{From: "a@example.com", To: []string{"b@example.com"}}, mailTo(&EmailValues{Host: "127.0.0.1", Port: 1}), installer)
	if err != nil {
		t.Fatal(err)
	}
	if err := e.Send(context.Background(), noItems); err == nil || err.Error() != "email: the batch has no Items or Title" {
		t.Errorf("mail: %v", err)
	}
	if err := e.Send(context.Background(), Batch{}); err != nil {
		t.Errorf("mail, empty batch: %v", err)
	}
	// What a format does not send, it does not ask for.
	for format, b := range map[string]Batch{"json": {JSONBody: whole.JSONBody}, "pagerduty": {Pages: whole.Pages}} {
		if err := newWebhook(t, WebhookConfig{Format: format}, values).Send(context.Background(), b); err != nil {
			t.Errorf("%s: %v", format, err)
		}
	}
	if len(recv.paths) != 2 {
		t.Errorf("%d requests, want 2", len(recv.paths))
	}
}

func TestSendSaysWhatTheReadFailedOn(t *testing.T) {
	gone := errors.New("gone")
	var failing bool
	w, err := NewWebhook(WebhookConfig{}, func() (WebhookValues, error) {
		if failing {
			return WebhookValues{}, gone
		}
		return WebhookValues{URL: "http://127.0.0.1:1", HMACSecret: "key"}, nil
	}, "test", installer)
	if err != nil {
		t.Fatal(err)
	}
	failing = true
	if err := w.Send(context.Background(), oneBatch()); !errors.Is(err, gone) || err.Error() != "webhook json: gone" {
		t.Errorf("%v", err)
	}
	if n := w.SigningKeyBytes(); n != 0 {
		t.Errorf("signing key of %d bytes", n)
	}
}
