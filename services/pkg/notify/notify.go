// Package notify sends one batch to a webhook or by mail. The caller makes the
// words of a batch and says where it goes; retries, backoff and order are the
// caller's too.
package notify

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// Item is one thing a batch tells of.
type Item struct {
	Line   string // one line, made with OneLine
	Record any    // the NDJSON line of the mail; nil in every item = no records part
}

// Page is one PagerDuty event.
type Page struct {
	DedupKey, Summary, Component, Group, Class string
	At                                         time.Time
	Severity                                   string     // info, warning, error or critical; anything else = the destination's
	AtLeastError                               bool       // info and warning become error
	Resolve                                    bool       // event_action resolve, else trigger
	Details                                    any        // custom_details
	CutDetails                                 func() any // the smaller form, for an event over PagerDutyMaxEventBytes
}

// Batch is what one Send carries. A batch with none of Items, Title, JSONBody
// and Pages sends nothing; one without what its destination sends is an error:
// Items and Title for mail and the chat formats, JSONBody for json, Pages for
// pagerduty.
type Batch struct {
	Items []Item
	// Title is the title of Items[from:to]. Discord and Teams read it as markup,
	// so it holds the program's own words; what a person wrote goes into a Line.
	Title     func(from, to int) string
	JSONBody  func() ([]byte, error) // the json format's body
	Pages     []Page                 // the pagerduty format's events, one request each, in this order
	MessageID string                 // mail Message-ID, with the angle brackets
}

func (b Batch) empty() bool {
	return len(b.Items) == 0 && b.Title == nil && b.JSONBody == nil && len(b.Pages) == 0
}

// lacks names what b has not got of what format sends, "" when nothing.
func (b Batch) lacks(format string) string {
	switch {
	case format == "json":
		if b.JSONBody == nil {
			return "JSONBody"
		}
	case format == "pagerduty":
		if len(b.Pages) == 0 {
			return "Pages"
		}
	case len(b.Items) == 0 || b.Title == nil:
		return "Items or Title"
	}
	return ""
}

// MissingError is a destination without a field its format needs. The caller
// names its own setting for it.
type MissingError struct{ Format, Field string }

func (e MissingError) Error() string { return e.Format + " needs " + e.Field }

// InvalidError is a field of a destination with a value that is not one of Want.
type InvalidError struct{ Field, Value, Want string }

func (e InvalidError) Error() string { return fmt.Sprintf("%s %q: %s", e.Field, e.Value, e.Want) }

// ErrPlainLogin is a mail login over a connection without TLS.
var ErrPlainLogin = errors.New("email login over a connection without TLS is refused")

// RetryAfterError is a refusal that said when to send again.
type RetryAfterError struct {
	Err   error
	After time.Duration
}

func (e *RetryAfterError) Error() string { return e.Err.Error() }
func (e *RetryAfterError) Unwrap() error { return e.Err }

// SentBeforeError is a Send that failed after its first N items went out.
type SentBeforeError struct {
	N   int
	Err error
}

func (e *SentBeforeError) Error() string { return e.Err.Error() }
func (e *SentBeforeError) Unwrap() error { return e.Err }

// SentBefore is err of a Send whose first n items went out before it.
func SentBefore(n int, err error) error {
	if n <= 0 {
		return err
	}
	return &SentBeforeError{N: n, Err: err}
}

// MaxRetryAfter is the longest wait RetryAfter gives.
const MaxRetryAfter = 5 * time.Minute

// RetryAfter reads a Retry-After value, seconds or an HTTP date (RFC 9110
// §10.2.3), as a wait of at most MaxRetryAfter; 0 when there is none to keep.
func RetryAfter(v string, now time.Time) time.Duration {
	v = strings.TrimSpace(v)
	if v == "" {
		return 0
	}
	var d time.Duration
	if s, err := strconv.ParseInt(v, 10, 64); err == nil {
		if s > int64(MaxRetryAfter/time.Second) {
			return MaxRetryAfter
		}
		d = time.Duration(s) * time.Second
	} else if at, err := http.ParseTime(v); err == nil {
		d = at.Sub(now)
	}
	if d <= 0 {
		return 0
	}
	return min(d, MaxRetryAfter)
}

// Truncate cuts s to n characters, the last of them an ellipsis.
func Truncate(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n-1]) + "…"
}

// OneLine turns every control character, line separator and bidirectional
// control into a space, so a field cannot show a line nobody wrote.
func OneLine(s string) string { return strings.Map(controlToSpace, s) }

func controlToSpace(r rune) rune {
	if unicode.IsControl(r) || unicode.In(r, unicode.Zl, unicode.Zp, unicode.Bidi_Control) {
		return ' '
	}
	return r
}

func sleepCtx(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}

// redacted stands for a value that is printed or marshalled.
func redacted(f fmt.State) { _, _ = io.WriteString(f, "[redacted]") }
