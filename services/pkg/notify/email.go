package notify

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/smtp"
	"net/textproto"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

// EmailValues is the SMTP server one Send goes to and what it signs in with.
// TLS is starttls (default, port 587), tls (implicit, 465) or none (a local
// relay). A login is refused without TLS. It marshals as "[redacted]", and
// prints so where fmt can call its methods, which it cannot for a value in an
// unexported field.
type EmailValues struct {
	Host               string
	Port               int
	TLS                string
	Username, Password string
}

// Format writes "[redacted]" for every verb.
func (EmailValues) Format(f fmt.State, _ rune) { redacted(f) }

// MarshalJSON keeps the values out of JSON.
func (EmailValues) MarshalJSON() ([]byte, error) { return []byte(`"[redacted]"`), nil }

// EmailConfig is who a mail is from and to.
type EmailConfig struct {
	From string   `json:"from,omitempty"`
	To   []string `json:"to,omitempty"`
}

// Email sends one mail for each batch.
type Email struct {
	cfg     EmailConfig
	read    func() (EmailValues, error)
	rule    storeurl.Rule
	timeout time.Duration
}

// NewEmail refuses a destination that lacks what a mail needs. read is asked
// once at the start of every Send; rule says which servers may be connected to.
func NewEmail(c EmailConfig, read func() (EmailValues, error), rule storeurl.Rule) (*Email, error) {
	v, err := read()
	if err != nil {
		return nil, err
	}
	if _, err := c.server(v); err != nil {
		return nil, err
	}
	return &Email{cfg: c, read: read, rule: rule, timeout: 20 * time.Second}, nil
}

// server is v with its defaults, checked.
func (c EmailConfig) server(v EmailValues) (EmailValues, error) {
	switch {
	case v.Host == "":
		return v, MissingError{Format: "email", Field: "host"}
	case c.From == "":
		return v, MissingError{Format: "email", Field: "from"}
	case len(c.To) == 0:
		return v, MissingError{Format: "email", Field: "to"}
	}
	if v.TLS == "" {
		v.TLS = "starttls"
	}
	if v.TLS != "starttls" && v.TLS != "tls" && v.TLS != "none" {
		return v, InvalidError{Field: "tls", Value: v.TLS, Want: "starttls, tls or none"}
	}
	if v.Port == 0 {
		v.Port = map[string]int{"starttls": 587, "tls": 465, "none": 25}[v.TLS]
	}
	if v.Username != "" && v.TLS == "none" {
		return v, ErrPlainLogin
	}
	return v, nil
}

// maxLine is the longest line of a mail before its CRLF (RFC 5321 4.5.3.1.6).
const maxLine = 998

// Message is the mail of a batch that has Items, dated now. A body with a line
// over maxLine goes quoted-printable, which the reader's client undoes.
func (e *Email) Message(b Batch, now time.Time) []byte {
	body := mailBody(b)
	encoding := "8bit"
	if slices.ContainsFunc(bytes.Split(body, []byte("\r\n")), func(l []byte) bool { return len(l) > maxLine }) {
		var q bytes.Buffer
		w := quotedprintable.NewWriter(&q)
		_, _ = w.Write(body) // a bytes.Buffer takes every write
		_ = w.Close()
		body, encoding = q.Bytes(), "quoted-printable"
	}
	var m bytes.Buffer
	header := func(k, v string) { fmt.Fprintf(&m, "%s: %s\r\n", k, v) }
	header("From", e.cfg.From)
	to := strings.Join(e.cfg.To, ", ")
	if len("To: ")+len(to) > maxLine {
		to = strings.Join(e.cfg.To, ",\r\n ")
	}
	header("To", to)
	header("Subject", mime.QEncoding.Encode("utf-8", b.Title(0, len(b.Items))))
	header("Date", now.UTC().Format(time.RFC1123Z))
	if b.MessageID != "" {
		header("Message-ID", b.MessageID)
	}
	header("MIME-Version", "1.0")
	header("Content-Type", `text/plain; charset="utf-8"`)
	header("Content-Transfer-Encoding", encoding)
	m.WriteString("\r\n")
	m.Write(body)
	return m.Bytes()
}

// mailBody is a line for each item and then each record as one line of JSON.
func mailBody(b Batch) []byte {
	var m bytes.Buffer
	for _, it := range b.Items {
		m.WriteString("- " + OneLine(it.Line) + "\r\n")
	}
	if !slices.ContainsFunc(b.Items, func(it Item) bool { return it.Record != nil }) {
		return m.Bytes()
	}
	m.WriteString("\r\n-- records (NDJSON) --\r\n")
	for _, it := range b.Items {
		if it.Record == nil {
			continue
		}
		line, _ := json.Marshal(it.Record)
		m.Write(line)
		m.WriteString("\r\n")
	}
	return m.Bytes()
}

// quitWait is how long the goodbye may take once the mail is taken.
const quitWait = 2 * time.Second

// Send mails the batch. Its errors give the step that failed and the server's
// reply code, none of the server's words.
func (e *Email) Send(ctx context.Context, b Batch) error {
	if b.empty() {
		return nil
	}
	if field := b.lacks("email"); field != "" {
		return fmt.Errorf("email: the batch has no %s", field)
	}
	got, err := e.read()
	if err != nil {
		return fmt.Errorf("email: %w", err)
	}
	v, err := e.cfg.server(got)
	if err != nil {
		return err
	}
	conn, err := e.connect(ctx, v)
	if err != nil {
		return err
	}
	_ = conn.SetDeadline(time.Now().Add(e.timeout))
	// Registered after the deadline above, so that a caller that has left ends the session at once.
	stop := context.AfterFunc(ctx, func() { _ = conn.SetDeadline(time.Now()) })
	defer stop()
	c, err := smtp.NewClient(conn, v.Host)
	if err != nil {
		conn.Close()
		return smtpError("smtp", err)
	}
	defer c.Close()
	if v.TLS == "starttls" {
		if err := c.StartTLS(tlsFor(v.Host)); err != nil {
			return smtpError("smtp starttls", err)
		}
	}
	if v.Username != "" {
		if err := c.Auth(smtp.PlainAuth("", v.Username, v.Password, v.Host)); err != nil {
			return smtpError("smtp auth", err)
		}
	}
	if err := c.Mail(e.cfg.From); err != nil {
		return smtpError("smtp mail from", err)
	}
	for _, to := range e.cfg.To {
		if err := c.Rcpt(to); err != nil {
			return smtpError("smtp rcpt "+to, err)
		}
	}
	wc, err := c.Data()
	if err != nil {
		return smtpError("smtp data", err)
	}
	if _, err := wc.Write(e.Message(b, time.Now())); err != nil {
		wc.Close()
		return smtpError("smtp write", err)
	}
	if err := wc.Close(); err != nil {
		return smtpError("smtp data end", err)
	}
	// The server has taken the mail: how the session ends cannot take it back,
	// and counting a failure here would send it again (RFC 5321 4.2.5).
	_ = conn.SetDeadline(time.Now().Add(quitWait))
	_ = c.Quit()
	return nil
}

func tlsFor(host string) *tls.Config {
	return &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}
}

// connect dials under the rule and, for the tls mode, makes the handshake,
// both within the time limit.
func (e *Email) connect(ctx context.Context, v EmailValues) (net.Conn, error) {
	if err := e.rule.CheckHost(v.Host); err != nil {
		return nil, fmt.Errorf("smtp: %w", err)
	}
	ctx, cancel := context.WithTimeout(ctx, e.timeout)
	defer cancel()
	addr := net.JoinHostPort(v.Host, strconv.Itoa(v.Port))
	conn, err := e.rule.Dial(ctx, "tcp", addr)
	if err == nil && v.TLS == "tls" {
		secure := tls.Client(conn, tlsFor(v.Host))
		if err = secure.HandshakeContext(ctx); err != nil {
			conn.Close()
		}
		conn = secure
	}
	var refused storeurl.Refusal
	switch {
	case errors.As(err, &refused):
		return nil, fmt.Errorf("smtp: %w", refused)
	case err != nil:
		if words := certWords(err); words != nil {
			err = words
		}
		return nil, fmt.Errorf("smtp dial %s: %w", addr, err)
	}
	return conn, nil
}

// smtpError is a failed step with the code of the server's answer in place of its words.
func smtpError(step string, err error) error {
	var answered *textproto.Error
	var garbled textproto.ProtocolError
	switch {
	case errors.As(err, &answered):
		return fmt.Errorf("%s: %d", step, answered.Code)
	case errors.As(err, &garbled):
		return fmt.Errorf("%s: not an SMTP answer", step)
	}
	if words := certWords(err); words != nil {
		err = words
	}
	return fmt.Errorf("%s: %w", step, err)
}
