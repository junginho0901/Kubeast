package notify

import (
	"bytes"
	"io"
	"mime"
	"net/mail"
	"slices"
	"testing"
	"time"
)

// A batch's words come from alert rules and audit events: a line break in them
// adds no header to the mail and no line of its own to the body.
func TestMailWordsAddNoHeaderAndNoLine(t *testing.T) {
	const hostile = "a\r\nBcc: x@example.com\r\n\r\n.\r\nMAIL FROM:<y@example.com>\u2028z"
	e, err := NewEmail(EmailConfig{From: "a@example.com", To: []string{"b@example.com"}}, mailTo(&EmailValues{Host: "h"}), installer)
	if err != nil {
		t.Fatal(err)
	}
	raw := e.Message(Batch{
		Title:     func(int, int) string { return hostile },
		Items:     []Item{{Line: hostile, Record: map[string]string{"k": hostile}}},
		MessageID: "<1@kubeast>",
	}, time.Now())
	m, err := mail.ReadMessage(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for k := range m.Header {
		names = append(names, k)
	}
	slices.Sort(names)
	want := []string{"Content-Transfer-Encoding", "Content-Type", "Date", "From", "Message-Id", "Mime-Version", "Subject", "To"}
	if !slices.Equal(names, want) {
		t.Fatalf("headers %q", names)
	}
	if got, err := new(mime.WordDecoder).DecodeHeader(m.Header.Get("Subject")); err != nil || got != hostile {
		t.Errorf("subject %q, %v", got, err)
	}
	body, err := io.ReadAll(m.Body)
	if err != nil {
		t.Fatal(err)
	}
	// the item's line, an empty line, the records' heading, one record, the last break
	lines := bytes.Split(body, []byte("\r\n"))
	if len(lines) != 5 || !bytes.HasPrefix(lines[0], []byte("- a  Bcc:")) || !bytes.HasPrefix(lines[3], []byte(`{"k":"a\r\nBcc:`)) {
		t.Errorf("body %q", lines)
	}
}
