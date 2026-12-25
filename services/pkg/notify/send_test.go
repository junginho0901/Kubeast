package notify

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"errors"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

// noDNS keeps a name the rule did not stop from being asked of a server outside.
func noDNS(t *testing.T) {
	t.Helper()
	before := net.DefaultResolver
	net.DefaultResolver = &net.Resolver{PreferGo: true, Dial: func(context.Context, string, string) (net.Conn, error) {
		return nil, errors.New("no DNS in this test")
	}}
	t.Cleanup(func() { net.DefaultResolver = before })
}

// says reads the first request of each connection, writes answer and closes.
func says(t *testing.T, cfg *tls.Config, answer string) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				if cfg != nil {
					c = tls.Server(c, cfg)
				}
				defer c.Close()
				_ = c.SetDeadline(time.Now().Add(5 * time.Second))
				req, err := http.ReadRequest(bufio.NewReader(c))
				if err != nil {
					return
				}
				_, _ = io.Copy(io.Discard, req.Body)
				_, _ = io.WriteString(c, answer)
			}()
		}
	}()
	return ln.Addr().String()
}

// selfSigned is a certificate nobody trusts, for the name alone.
func selfSigned(t *testing.T, name string) *tls.Config {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	cert := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: name}, DNSNames: []string{name},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, cert, cert, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	return &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}}
}

// What the other side sends never reaches the error text.
func TestConnectionErrorHoldsNoWordsOfTheReceiver(t *testing.T) {
	const mark = "MARK-7Q"
	send := func(address string) string {
		err := newWebhook(t, WebhookConfig{}, fixed(WebhookValues{URL: address + "/hook/SECRETPART"})).Send(context.Background(), oneBatch())
		if err == nil {
			return "sent"
		}
		return err.Error()
	}
	const redirect = "webhook json: HTTP 307: the address answered with a redirect, which is not followed; set the address it redirects to"
	const other = "webhook json: not an HTTP answer"
	for name, c := range map[string]struct{ answer, want string }{
		"not http":          {mark + "\r\n\r\n", other},
		"version":           {"HTTP/9." + mark + " 200 OK\r\n\r\n", other},
		"status code":       {"HTTP/1.1 " + mark + " ok\r\n\r\n", other},
		"header line":       {"HTTP/1.1 200 OK\r\n" + mark + "\r\n\r\n", other},
		"content length":    {"HTTP/1.1 200 OK\r\nContent-Length: " + mark + "\r\n\r\n", other},
		"two lengths":       {"HTTP/1.1 200 OK\r\nContent-Length: 1\r\nContent-Length: " + mark + "\r\n\r\n", other},
		"transfer encoding": {"HTTP/1.1 200 OK\r\nTransfer-Encoding: " + mark + "\r\n\r\n", other},
		"bad Location":      {"HTTP/1.1 307 T\r\nLocation: http://" + mark + "%zz/\r\nContent-Length: 0\r\n\r\n", redirect},
		"no answer":         {"", "webhook json: the connection closed before an answer"},
		"cut":               {"HTTP/1.1 200 OK\r\nX: " + mark, "webhook json: the connection closed before an answer"},
	} {
		if got := send("http://" + says(t, nil, c.answer)); got != c.want {
			t.Errorf("%s: %s, want %s", name, got, c.want)
		}
	}
	// Which of the two comes first for a certificate with both faults depends on the system's verifier.
	for _, certName := range []string{"mark-7q.test", "localhost"} {
		_, port, _ := net.SplitHostPort(says(t, selfSigned(t, certName), ""))
		got := send("https://localhost:" + port)
		if got != "webhook json: the certificate is for another host" && got != "webhook json: the certificate is not trusted" {
			t.Errorf("certificate for %s: %s", certName, got)
		}
	}
	for cause, want := range map[error]string{
		x509.HostnameError{Certificate: &x509.Certificate{DNSNames: []string{mark}}, Host: "h"}: "the certificate is for another host",
		x509.UnknownAuthorityError{}: "the certificate is not trusted",
		x509.CertificateInvalidError{Cert: &x509.Certificate{}, Reason: x509.Expired}: "the certificate has expired or is not valid yet",
	} {
		if got := certWords(&tls.CertificateVerificationError{Err: cause}); got == nil || got.Error() != want {
			t.Errorf("%T: %v", cause, got)
		}
	}
	for _, address := range []string{"ftp://127.0.0.1", "http://:80", "mailto:" + mark} {
		if got := send(address); got != "webhook json: the address is not an http or https URL" {
			t.Errorf("%s: %s", address, got)
		}
	}
}

func TestProxyRefusalSaysTheStatusOnly(t *testing.T) {
	proxy := &url.URL{Scheme: "http", Host: says(t, nil, "HTTP/1.1 403 MARK-7Q\r\nContent-Length: 0\r\n\r\n")}
	before := http.DefaultTransport
	through := before.(*http.Transport).Clone()
	through.Proxy = http.ProxyURL(proxy)
	http.DefaultTransport = through
	defer func() { http.DefaultTransport = before }()
	err := newWebhook(t, WebhookConfig{}, fixed(WebhookValues{URL: "https://hooks.test/hook"})).Send(context.Background(), oneBatch())
	if err == nil || err.Error() != "webhook json: the proxy answered HTTP 403" {
		t.Errorf("%v", err)
	}
}

// Mail is held to its rule on the host as written and on the address it connects to.
func TestMailHoldsToItsRule(t *testing.T) {
	noDNS(t)
	port := hangs(t)
	var asked int
	for name, c := range map[string]struct {
		host string
		rule storeurl.Rule
		want string
	}{
		"metadata name": {"metadata.google.internal", installer, "smtp: cloud metadata and link-local addresses are not allowed"},
		"not listed":    {"127.0.0.1", storeurl.Rule{Setting: "a.list", Allowed: func() []string { return []string{"other.test"} }}, "smtp: this host is not in a.list"},
		"left the list": {"127.0.0.1", storeurl.Rule{Setting: "a.list", Allowed: func() []string {
			if asked++; asked == 1 {
				return []string{"127.0.0.1"}
			}
			return nil
		}}, "smtp: this address is the service's own machine"},
	} {
		e, err := NewEmail(EmailConfig{From: "a@example.com", To: []string{"b@example.com"}}, mailTo(&EmailValues{Host: c.host, Port: port, TLS: "none"}), c.rule)
		if err != nil {
			t.Fatal(err)
		}
		e.timeout = 200 * time.Millisecond
		if err := e.Send(context.Background(), oneBatch()); err == nil || !strings.HasPrefix(err.Error(), c.want) {
			t.Errorf("%s: %v, want %s", name, err, c.want)
		}
	}
}

// takesMail is an SMTP server that answers the end of the data with atEnd and
// then closes, or says nothing more while it keeps the connection open. An
// empty atEnd closes without that answer.
func takesMail(t *testing.T, atEnd string, stayOpen bool) int {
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
		t.Cleanup(func() { c.Close() })
		r := bufio.NewReader(c)
		reply := func(s string) { _, _ = io.WriteString(c, s+"\r\n") }
		reply("220 fake")
		for data := false; ; {
			line, err := r.ReadString('\n')
			switch {
			case err != nil:
				return
			case data && line != ".\r\n":
			case data:
				if atEnd != "" {
					reply(atEnd)
				}
				if !stayOpen {
					c.Close()
				}
				return
			case strings.HasPrefix(line, "DATA"):
				data = true
				reply("354 go on")
			default:
				reply("250 ok")
			}
		}
	}()
	_, p, _ := net.SplitHostPort(ln.Addr().String())
	port, _ := strconv.Atoi(p)
	return port
}

// A mail the server has taken is sent, however the session ends; one it has not is an error.
func TestMailTakenIsSentHoweverTheSessionEnds(t *testing.T) {
	send := func(port int) (error, time.Duration) {
		e, err := NewEmail(EmailConfig{From: "a@example.com", To: []string{"b@example.com"}}, mailTo(&EmailValues{Host: "127.0.0.1", Port: port, TLS: "none"}), installer)
		if err != nil {
			t.Fatal(err)
		}
		start := time.Now()
		return e.Send(context.Background(), oneBatch()), time.Since(start)
	}
	if err, _ := send(takesMail(t, "250 taken", false)); err != nil {
		t.Errorf("closed after the mail was taken: %v", err)
	}
	// The session's limit is 20 s.
	if err, took := send(takesMail(t, "250 taken", true)); err != nil || took > 10*time.Second {
		t.Errorf("silent after the mail was taken: %v after %v", err, took)
	}
	if err, _ := send(takesMail(t, "", false)); err == nil || !strings.HasPrefix(err.Error(), "smtp data end: ") {
		t.Errorf("closed before the mail was taken: %v", err)
	}
}

func TestMailCertificateRefusalHoldsNoNames(t *testing.T) {
	ln, err := tls.Listen("tcp", "127.0.0.1:0", selfSigned(t, "mark-7q.test"))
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
		_ = c.(*tls.Conn).Handshake()
	}()
	_, p, _ := net.SplitHostPort(ln.Addr().String())
	port, _ := strconv.Atoi(p)
	e, err := NewEmail(EmailConfig{From: "a@example.com", To: []string{"b@example.com"}}, mailTo(&EmailValues{Host: "localhost", Port: port, TLS: "tls"}), installer)
	if err != nil {
		t.Fatal(err)
	}
	want := "smtp dial localhost:" + p + ": the certificate is "
	if err := e.Send(context.Background(), oneBatch()); err == nil || (err.Error() != want+"for another host" && err.Error() != want+"not trusted") {
		t.Errorf("%v, want %s...", err, want)
	}
}

// hangs accepts and says nothing.
func hangs(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			t.Cleanup(func() { c.Close() })
		}
	}()
	_, p, _ := net.SplitHostPort(ln.Addr().String())
	port, _ := strconv.Atoi(p)
	return port
}

func TestMailHasATimeLimit(t *testing.T) {
	port := hangs(t)
	for _, mode := range []string{"starttls", "tls", "none"} {
		e, err := NewEmail(EmailConfig{From: "a@example.com", To: []string{"b@example.com"}},
			mailTo(&EmailValues{Host: "127.0.0.1", Port: port, TLS: mode}), installer)
		if err != nil {
			t.Fatal(err)
		}
		if e.timeout != 20*time.Second {
			t.Fatalf("timeout %v, want 20s", e.timeout)
		}
		e.timeout = 200 * time.Millisecond
		done := make(chan error, 1)
		go func() { done <- e.Send(context.Background(), oneBatch()) }()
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

// The values are asked for again at every Send, and checked again.
func TestMailChecksTheValuesOfEachSend(t *testing.T) {
	v := EmailValues{Host: "127.0.0.1", Port: 1}
	e, err := NewEmail(EmailConfig{From: "a@example.com", To: []string{"b@example.com"}}, mailTo(&v), installer)
	if err != nil {
		t.Fatal(err)
	}
	v.TLS, v.Username, v.Password = "none", "user", "password"
	err = e.Send(context.Background(), oneBatch())
	if err == nil || !strings.Contains(err.Error(), "without TLS is refused") {
		t.Fatalf("error %v", err)
	}
}
