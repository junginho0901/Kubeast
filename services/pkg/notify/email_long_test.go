package notify

import (
	"bytes"
	"io"
	"mime/quotedprintable"
	"net/mail"
	"strings"
	"testing"
	"time"
)

// RFC 5321 4.5.3.1.6: a line of a mail holds at most 998 bytes before its CRLF.
func TestMailLinesStayWithinSMTPLimit(t *testing.T) {
	to := make([]string, 60)
	for i := range to {
		to[i] = "audit-reader@example.com"
	}
	e, err := NewEmail(EmailConfig{From: "a@example.com", To: to}, mailTo(&EmailValues{Host: "h"}), installer)
	if err != nil {
		t.Fatal(err)
	}
	long := strings.Repeat("v=1 ", 400)
	raw := e.Message(Batch{
		Title: func(int, int) string { return "t" },
		Items: []Item{{Line: long, Record: map[string]string{"k": long}}},
	}, time.Now())
	for _, line := range bytes.Split(raw, []byte("\r\n")) {
		if len(line) > 998 {
			t.Errorf("a line of %d bytes", len(line))
		}
	}
	m, err := mail.ReadMessage(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	if got, err := m.Header.AddressList("To"); err != nil || len(got) != len(to) {
		t.Errorf("to: %d, %v", len(got), err)
	}
	if enc := m.Header.Get("Content-Transfer-Encoding"); enc != "quoted-printable" {
		t.Fatalf("encoding %q", enc)
	}
	body, err := io.ReadAll(quotedprintable.NewReader(m.Body))
	if err != nil {
		t.Fatal(err)
	}
	want := "- " + long + "\r\n\r\n-- records (NDJSON) --\r\n{\"k\":\"" + long + "\"}\r\n"
	if string(body) != want {
		t.Errorf("body %q", body)
	}
}
