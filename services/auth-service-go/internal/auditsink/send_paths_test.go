//go:debug x509usefallbackroots=1

package auditsink

// What the mail and webhook sinks do on a connection: certificates, login, a
// refusal late in the session and which address and row count are used.

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"errors"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// trusted is a certificate for 127.0.0.1 this test binary trusts; stranger is one it does not.
var trusted, stranger = selfSigned(), selfSigned()

func init() {
	pool := x509.NewCertPool()
	pool.AddCert(trusted.Leaf)
	x509.SetFallbackRoots(pool)
}

func selfSigned() tls.Certificate {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		panic(err)
	}
	tpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "mail"}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		IsCA: true, BasicConstraintsValid: true, IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		panic(err)
	}
	leaf, err := x509.ParseCertificate(der)
	if err != nil {
		panic(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key, Leaf: leaf}
}

// tlsSMTP speaks STARTTLS, or TLS from the first byte when implicit. replies
// answers a verb ("END" is the end of the message) in place of the usual line.
type tlsSMTP struct {
	cfg      *tls.Config
	implicit bool
	replies  map[string]string
}

func (s tlsSMTP) start(t *testing.T) (port int, sent func() string) {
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
		defer func() { conn.Close() }()
		_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
		if s.implicit {
			conn = tls.Server(conn, s.cfg)
		}
		r := bufio.NewReader(conn)
		say := func(l string) { _, _ = io.WriteString(conn, l+"\r\n") }
		answer := func(verb, usual string) {
			if a := s.replies[verb]; a != "" {
				say(a)
				return
			}
			say(usual)
		}
		say("220 fake")
		secure, data := s.implicit, false
		for {
			line, err := r.ReadString('\n')
			if err != nil {
				return
			}
			mu.Lock()
			lines.WriteString(line)
			mu.Unlock()
			if data {
				if line == ".\r\n" {
					data = false
					answer("END", "250 queued")
				}
				continue
			}
			verb, _, _ := strings.Cut(strings.ToUpper(strings.TrimSpace(line)), " ")
			switch verb {
			case "EHLO":
				if secure {
					say("250-fake\r\n250 AUTH PLAIN")
				} else {
					say("250-fake\r\n250 STARTTLS")
				}
			case "STARTTLS":
				say("220 go")
				conn, secure = tls.Server(conn, s.cfg), true
				r = bufio.NewReader(conn)
			case "AUTH":
				answer(verb, "235 ok")
			case "DATA":
				data = true
				say("354 go")
			case "QUIT":
				answer(verb, "221 bye")
				return
			default:
				answer(verb, "250 ok")
			}
		}
	}()
	_, p, _ := net.SplitHostPort(ln.Addr().String())
	port, _ = strconv.Atoi(p)
	return port, func() string {
		<-done
		mu.Lock()
		defer mu.Unlock()
		return lines.String()
	}
}

func (s tlsSMTP) send(t *testing.T) (error, string) {
	t.Helper()
	port, sent := s.start(t)
	mode := "starttls"
	if s.implicit {
		mode = "tls"
	}
	sink, err := (SinkConfig{Name: "m", Type: "email", Email: EmailConfig{Host: "127.0.0.1", Port: port, TLS: mode, From: "a@example.com", To: []string{"b@example.com"}},
		secrets: map[string]string{"username": "the-user", "password": "the-password"}}).build()
	if err != nil {
		t.Fatal(err)
	}
	err = sink.Send(context.Background(), sampleEvents())
	return err, sent()
}

func TestEmailLogsInOverTLS(t *testing.T) {
	for name, implicit := range map[string]bool{"starttls": false, "tls": true} {
		t.Run(name, func(t *testing.T) {
			err, got := tlsSMTP{cfg: &tls.Config{Certificates: []tls.Certificate{trusted}}, implicit: implicit}.send(t)
			if err != nil {
				t.Fatal(err)
			}
			auth := "AUTH PLAIN " + base64.StdEncoding.EncodeToString([]byte("\x00the-user\x00the-password"))
			if !strings.Contains(got, auth) || !strings.Contains(got, "- k8s.pod.delete success") {
				t.Fatalf("session:\n%s", got)
			}
		})
	}
}

// A certificate the program does not trust, or a protocol under TLS 1.2, ends
// the session before the login.
func TestEmailRefusesAWeakConnection(t *testing.T) {
	cases := map[string]*tls.Config{
		"unknown certificate": {Certificates: []tls.Certificate{stranger}},
		"TLS 1.1":             {Certificates: []tls.Certificate{trusted}, MinVersion: tls.VersionTLS10, MaxVersion: tls.VersionTLS11},
	}
	for name, cfg := range cases {
		for mode, implicit := range map[string]bool{"starttls": false, "tls": true} {
			t.Run(name+" "+mode, func(t *testing.T) {
				err, got := tlsSMTP{cfg: cfg, implicit: implicit}.send(t)
				if err == nil {
					t.Fatal("the mail was sent")
				}
				want := "certificate"
				if name == "TLS 1.1" {
					want = "protocol version"
				}
				if !strings.Contains(err.Error(), want) {
					t.Errorf("error %q, want one about the %s", err, want)
				}
				if strings.Contains(got, "AUTH") || strings.Contains(got, "MAIL FROM") {
					t.Errorf("session went on:\n%s", got)
				}
			})
		}
	}
}

func TestEmailRefusalLateInTheSessionIsAnError(t *testing.T) {
	for verb, c := range map[string]struct{ reply, stage string }{
		"AUTH": {"535 bad login", "smtp auth: "},
		"END":  {"554 rejected", "smtp data end: "},
	} {
		t.Run(verb, func(t *testing.T) {
			err, _ := tlsSMTP{cfg: &tls.Config{Certificates: []tls.Certificate{trusted}}, replies: map[string]string{verb: c.reply}}.send(t)
			if err == nil || !strings.Contains(err.Error(), c.stage) || !strings.Contains(err.Error(), c.reply[:3]) {
				t.Fatalf("error %v", err)
			}
		})
	}
}

// The server has the mail by the time it answers QUIT, so the rows are sent.
func TestEmailRefusedQuitIsStillSent(t *testing.T) {
	err, _ := tlsSMTP{cfg: &tls.Config{Certificates: []tls.Certificate{trusted}}, replies: map[string]string{"QUIT": "421 closing"}}.send(t)
	if err != nil {
		t.Fatalf("error %v", err)
	}
}

func TestWebhookSecretURLComesBeforeTheChartURL(t *testing.T) {
	var chart, secret captured
	chartSrv, secretSrv := chart.server(t, 200), secret.server(t, 200)
	s := webhook(t, "json", chartSrv.URL, map[string]string{"url": secretSrv.URL}, nil)
	if err := s.Send(context.Background(), sampleEvents()); err != nil {
		t.Fatal(err)
	}
	if len(chart.body) != 0 || len(secret.body) != 1 {
		t.Fatalf("chart url got %d requests, Secret url %d", len(chart.body), len(secret.body))
	}
}

func TestWebhookRequestsHaveATimeLimit(t *testing.T) {
	w := webhook(t, "slack", "http://127.0.0.1:1", nil, nil).(*webhookSink)
	if got := w.n.Client.Timeout; got != 15*time.Second {
		t.Fatalf("timeout %v, want 15s", got)
	}
}

// A card refused in the middle of the second message counts the rows of the
// cards before it, not those of the messages alone.
func TestTeamsRefusedCardCountsTheRowsBeforeIt(t *testing.T) {
	recv := &scriptedReceiver{script: []int{http.StatusAccepted, http.StatusAccepted, http.StatusAccepted, http.StatusInternalServerError}}
	srv := httptest.NewServer(recv)
	defer srv.Close()
	w := teamsSink(t, srv.URL, &fakeClock{})
	err := w.Send(context.Background(), longTargetEvents(45, 2000))
	var sb *sentBeforeError
	if !errors.As(err, &sb) || sb.N != 30 {
		t.Fatalf("error %v, sent before %+v, want 30 rows", err, sb)
	}
}

// Discord reads the title as markup and it goes as written, underscores included.
func TestWireDiscordTitle(t *testing.T) {
	events := sampleEvents()[:1]
	events[0].Action = "ai.model_config.update"
	wireGolden(t, "discord-title", wireDiscord.sent(t, events))
}
