package notify

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

// What a webhook sends at most, and how fast.
const (
	LinesPerMessage = 20
	// TeamsMaxBytes keeps a card under the 28 KB Teams takes in one message.
	TeamsMaxBytes = 24 << 10
	// TeamsCardGap keeps the cards 300 ms apart, across batches too: Teams
	// throttles a webhook that gets more than four requests in a second, and five
	// requests started 300 ms apart reach it more than a second apart however it
	// counts the second.
	TeamsCardGap = 300 * time.Millisecond
	// PagerDutyMaxEventBytes is the largest event the Events API v2 takes.
	PagerDutyMaxEventBytes = 512000
)

// WebhookValues is where one Send goes and what it signs in with. An empty URL
// means the public API of telegram and pagerduty. It marshals as "[redacted]",
// and prints so where fmt can call its methods, which it cannot for a value in
// an unexported field: keep the read function, not the values.
type WebhookValues struct{ URL, HMACSecret, BotToken, RoutingKey string }

// Format writes "[redacted]" for every verb.
func (WebhookValues) Format(f fmt.State, _ rune) { redacted(f) }

// MarshalJSON keeps the values out of JSON.
func (WebhookValues) MarshalJSON() ([]byte, error) { return []byte(`"[redacted]"`), nil }

// WebhookConfig is the part of a destination that is not an address or a
// secret. Format is json (the default), slack, teams, discord, telegram or
// pagerduty.
type WebhookConfig struct {
	Format   string `json:"-"`
	ChatID   string `json:"chatId,omitempty"`
	Severity string `json:"severity,omitempty"`
	// RetryAfterAll takes a Retry-After of any format's 429 or 503 as a RetryAfterError; without it Teams' 429 alone.
	RetryAfterAll bool `json:"-"`
}

// Webhook posts batches to one destination. It keeps the Teams card gap, so one
// destination has one Webhook and one loop that sends through it.
type Webhook struct {
	// Client's Transport holds the address rule; only a test replaces it.
	Client *http.Client
	Now    func() time.Time
	Wait   func(context.Context, time.Duration) bool

	cfg       WebhookConfig
	read      func() (WebhookValues, error)
	userAgent string
	nextCard  time.Time // teams: when the next card may go out
}

// newWebhookClient follows no redirect: a 301, 302 or 303 is followed as a GET
// without the body, whose 200 would count it as sent, and a 307 or 308 takes
// it to an address nobody configured.
func newWebhookClient(rule storeurl.Rule) *http.Client {
	return &http.Client{
		Transport:     noLocation{rule.Transport()},
		Timeout:       15 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

// noLocation takes the Location off a redirect: the client parses it even when
// it follows none, and its error repeats what it could not read.
type noLocation struct{ next http.RoundTripper }

func (t noLocation) RoundTrip(req *http.Request) (*http.Response, error) {
	resp, err := t.next.RoundTrip(req)
	if err == nil && resp.StatusCode >= 300 && resp.StatusCode <= 399 {
		resp.Header.Del("Location")
	}
	return resp, err
}

// NewWebhook refuses a destination that lacks what its format needs. read is
// asked once at the start of every Send; rule says which addresses may be
// posted to.
func NewWebhook(c WebhookConfig, read func() (WebhookValues, error), userAgent string, rule storeurl.Rule) (*Webhook, error) {
	if c.Format == "" {
		c.Format = "json"
	}
	v, err := read()
	if err != nil {
		return nil, err
	}
	if _, err := c.destination(v); err != nil {
		return nil, err
	}
	return &Webhook{Client: newWebhookClient(rule), Now: time.Now, Wait: sleepCtx, cfg: c, read: read, userAgent: userAgent}, nil
}

// SigningKeyBytes is the length of the key a json batch is signed with, 0 when
// it is not signed.
func (w *Webhook) SigningKeyBytes() int {
	if w.cfg.Format != "json" {
		return 0
	}
	v, err := w.read()
	if err != nil {
		return 0
	}
	return len(v.HMACSecret)
}

// destination is what one Send uses of the values: only what its format reads.
type destination struct {
	url, hmac, token, key string
}

func (c WebhookConfig) destination(v WebhookValues) (destination, error) {
	d := destination{url: v.URL}
	switch c.Format {
	case "json", "slack", "teams", "discord":
		if d.url == "" {
			return d, MissingError{Format: c.Format, Field: "url"}
		}
		if c.Format == "json" {
			d.hmac = v.HMACSecret
		}
	case "telegram":
		d.token = v.BotToken
		if d.token == "" {
			return d, MissingError{Format: c.Format, Field: "botToken"}
		}
		if c.ChatID == "" {
			return d, MissingError{Format: c.Format, Field: "chatId"}
		}
		if d.url == "" {
			d.url = "https://api.telegram.org"
		}
	case "pagerduty":
		d.key = v.RoutingKey
		if d.key == "" {
			return d, MissingError{Format: c.Format, Field: "routingKey"}
		}
		if d.url == "" {
			d.url = "https://events.pagerduty.com/v2/enqueue"
		}
		switch c.Severity {
		case "", "info", "warning", "error", "critical":
		default:
			return d, InvalidError{Field: "severity", Value: c.Severity, Want: "info, warning, error or critical"}
		}
	default:
		return d, InvalidError{Field: "format", Value: c.Format, Want: "json, slack, teams, discord, telegram or pagerduty"}
	}
	return d, nil
}

// Send posts the batch. A chat format that fails after some items went out
// returns a SentBeforeError.
func (w *Webhook) Send(ctx context.Context, b Batch) error {
	if b.empty() {
		return nil
	}
	if field := b.lacks(w.cfg.Format); field != "" {
		return fmt.Errorf("webhook %s: the batch has no %s", w.cfg.Format, field)
	}
	v, err := w.read()
	if err != nil {
		return fmt.Errorf("webhook %s: %w", w.cfg.Format, err)
	}
	d, err := w.cfg.destination(v)
	if err != nil {
		return err
	}
	switch w.cfg.Format {
	case "json":
		body, err := b.JSONBody()
		if err != nil {
			return err
		}
		headers := map[string]string{}
		if d.hmac != "" {
			m := hmac.New(sha256.New, []byte(d.hmac))
			m.Write(body)
			headers["X-Kubeast-Signature"] = "sha256=" + hex.EncodeToString(m.Sum(nil))
		}
		return w.post(ctx, d, d.url, body, headers)
	case "pagerduty":
		for _, p := range b.Pages {
			if err := w.post(ctx, d, d.url, pagerDutyBody(d.key, w.cfg.Severity, p), nil); err != nil {
				return err
			}
		}
		return nil
	}
	// chat formats: chunks of lines
	for start := 0; start < len(b.Items); start += LinesPerMessage {
		end := min(start+LinesPerMessage, len(b.Items))
		var body []byte
		target := d.url
		switch w.cfg.Format {
		case "slack":
			body = mustJSON(slackMessage(b, start, end))
		case "teams":
			for _, card := range teamsBodies(b, start, end) {
				if err := w.postCard(ctx, d, card.body); err != nil {
					return SentBefore(card.start, err)
				}
			}
			continue
		case "discord":
			body = mustJSON(discordMessage(b, start, end))
		case "telegram":
			body = mustJSON(map[string]any{"chat_id": w.cfg.ChatID, "text": Truncate(chatText(b, start, end, nil), 4000), "disable_web_page_preview": true})
			target = strings.TrimRight(d.url, "/") + "/bot" + d.token + "/sendMessage"
		}
		if err := w.post(ctx, d, target, body, nil); err != nil {
			return SentBefore(start, err)
		}
	}
	return nil
}

// chatText is a batch as lines; escape makes a line plain words for a channel that reads markup.
func chatText(b Batch, start, end int, escape *strings.Replacer) string {
	var s strings.Builder
	s.WriteString(b.Title(start, end))
	for _, it := range b.Items[start:end] {
		s.WriteString("\n• ")
		if escape != nil {
			s.WriteString(escape.Replace(OneLine(it.Line)))
		} else {
			s.WriteString(OneLine(it.Line))
		}
	}
	return s.String()
}

func slackMessage(b Batch, start, end int) map[string]any {
	var lines []string
	for _, it := range b.Items[start:end] {
		lines = append(lines, "• "+slackEscape(OneLine(it.Line)))
	}
	title := slackEscape(b.Title(start, end))
	// verbatim: Slack makes no link, channel name or mention such as @here out of the words, which others wrote
	section := func(text string) map[string]any {
		return map[string]any{"type": "section", "text": map[string]any{"type": "mrkdwn", "text": text, "verbatim": true}}
	}
	return map[string]any{
		"text":         title,
		"unfurl_links": false,
		"unfurl_media": false,
		"blocks":       []map[string]any{section("*" + title + "*"), section(Truncate(strings.Join(lines, "\n"), 2900))},
	}
}

// slackEscape: &, < and > are control characters in Slack mrkdwn.
func slackEscape(s string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;").Replace(s)
}

// teamsCard is one card and the index of the first item it holds.
type teamsCard struct {
	start int
	body  []byte
}

// teamsBodies is the card for items [start:end], split in halves while a card
// is over TeamsMaxBytes; a card of one line still over it has the line cut to
// 1000 characters.
func teamsBodies(b Batch, start, end int) []teamsCard {
	if body := mustJSON(teamsMessage(b, start, end, 0)); len(body) <= TeamsMaxBytes {
		return []teamsCard{{start, body}}
	}
	if end-start == 1 {
		return []teamsCard{{start, mustJSON(teamsMessage(b, start, end, 1000))}}
	}
	mid := start + (end-start)/2
	return append(teamsBodies(b, start, mid), teamsBodies(b, mid, end)...)
}

// postCard sends one Teams card no sooner than TeamsCardGap after the one
// before started. The request is made before the wait, and the gap counts from
// when the transport takes the request (from its answer with a transport that
// does not say), so whatever runs between the wait and the send only adds to it.
func (w *Webhook) postCard(ctx context.Context, d destination, card []byte) error {
	started := false
	ctx = httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{GetConn: func(string) {
		w.nextCard, started = w.Now().Add(TeamsCardGap), true
	}})
	req, err := w.request(ctx, d, d.url, card, nil)
	if err != nil {
		return err
	}
	if wait := w.nextCard.Sub(w.Now()); wait > 0 && !w.Wait(ctx, wait) {
		return ctx.Err()
	}
	err = w.do(d, req)
	if !started {
		w.nextCard = w.Now().Add(TeamsCardGap)
	}
	return err
}

// teamsMessage: lineMax > 0 cuts each line to that many characters.
func teamsMessage(b Batch, start, end, lineMax int) map[string]any {
	body := []map[string]any{{"type": "TextBlock", "text": b.Title(start, end), "weight": "Bolder", "wrap": true}}
	for _, it := range b.Items[start:end] {
		line := OneLine(it.Line)
		if lineMax > 0 {
			line = Truncate(line, lineMax)
		}
		// A TextBlock reads Markdown and a line holds what a request wrote; a TextRun reads none.
		body = append(body, map[string]any{"type": "RichTextBlock", "spacing": "Small", "inlines": []map[string]any{{"type": "TextRun", "text": line}}})
	}
	return map[string]any{
		"type": "message",
		"attachments": []map[string]any{{
			"contentType": "application/vnd.microsoft.card.adaptive",
			"contentUrl":  nil,
			"content": map[string]any{
				"$schema": "http://adaptivecards.io/schemas/adaptive-card.json",
				"type":    "AdaptiveCard",
				"version": "1.4",
				"body":    body,
			},
		}},
	}
}

// discordMarkup are the characters Discord reads as formatting, links and mentions.
var discordMarkup = strings.NewReplacer(`\`, `\\`, `*`, `\*`, `_`, `\_`, `~`, `\~`, "`", "\\`", `|`, `\|`, `>`, `\>`, `<`, `\<`, `[`, `\[`, `]`, `\]`, `#`, `\#`)

// discordMessage: a line holds what a request wrote, so it stays words, calls nobody and pulls in no preview of an address.
func discordMessage(b Batch, start, end int) map[string]any {
	const suppressEmbeds = 1 << 2
	return map[string]any{
		"username":         "Kubeast",
		"content":          Truncate(chatText(b, start, end, discordMarkup), 1990),
		"allowed_mentions": map[string]any{"parse": []string{}},
		"flags":            suppressEmbeds,
	}
}

func pagerDutyEvent(routingKey, severity string, p Page) map[string]any {
	switch p.Severity {
	case "info", "warning", "error", "critical":
		severity = p.Severity
	}
	if severity == "" {
		severity = "warning"
	}
	if p.AtLeastError && (severity == "info" || severity == "warning") {
		severity = "error"
	}
	action := "trigger"
	if p.Resolve {
		action = "resolve"
	}
	return map[string]any{
		"routing_key":  routingKey,
		"event_action": action,
		"dedup_key":    p.DedupKey,
		"payload": map[string]any{
			"summary":        Truncate(p.Summary, 1000),
			"source":         "kubeast",
			"severity":       severity,
			"timestamp":      p.At.UTC().Format(time.RFC3339),
			"component":      p.Component,
			"group":          p.Group,
			"class":          p.Class,
			"custom_details": p.Details,
		},
	}
}

// pagerDutyBody is the event as JSON. Over PagerDutyMaxEventBytes, which
// PagerDuty refuses with a 400 on every retry, custom_details takes the page's
// smaller form, and then only a note, as Alertmanager and Grafana drop custom
// details past that size.
func pagerDutyBody(routingKey, severity string, p Page) []byte {
	ev := pagerDutyEvent(routingKey, severity, p)
	body := mustJSON(ev)
	if len(body) <= PagerDutyMaxEventBytes {
		return body
	}
	payload := ev["payload"].(map[string]any)
	if p.CutDetails != nil {
		payload["custom_details"] = p.CutDetails()
		if body = mustJSON(ev); len(body) <= PagerDutyMaxEventBytes {
			return body
		}
	}
	payload["custom_details"] = map[string]string{"note": "custom details removed: the event was over the 512000 bytes PagerDuty takes"}
	return mustJSON(ev)
}

func mustJSON(v any) []byte {
	b, _ := json.Marshal(v)
	return b
}

func (w *Webhook) post(ctx context.Context, d destination, target string, body []byte, headers map[string]string) error {
	req, err := w.request(ctx, d, target, body, headers)
	if err != nil {
		return err
	}
	return w.do(d, req)
}

func (w *Webhook) request(ctx context.Context, d destination, target string, body []byte, headers map[string]string) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target, bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("webhook %s: %w", w.cfg.Format, d.scrub(err))
	}
	if scheme := req.URL.Scheme; (scheme != "http" && scheme != "https") || req.URL.Hostname() == "" {
		return nil, fmt.Errorf("webhook %s: the address is not an http or https URL", w.cfg.Format)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", w.userAgent)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	return req, nil
}

func (w *Webhook) do(d destination, req *http.Request) error {
	resp, err := w.Client.Do(req)
	if err != nil {
		var refused storeurl.Refusal
		if errors.As(err, &refused) {
			return fmt.Errorf("webhook %s: %w", w.cfg.Format, refused)
		}
		return fmt.Errorf("webhook %s: %w", w.cfg.Format, d.ownWords(err))
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 && resp.StatusCode <= 399 {
		return fmt.Errorf("webhook %s: HTTP %d: the address answered with a redirect, which is not followed; set the address it redirects to", w.cfg.Format, resp.StatusCode)
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		// The status alone: a receiver's words can repeat what was sent to it.
		err := fmt.Errorf("webhook %s: HTTP %d", w.cfg.Format, resp.StatusCode)
		if status := resp.StatusCode; w.cfg.Format == "teams" && status == http.StatusTooManyRequests ||
			w.cfg.RetryAfterAll && (status == http.StatusTooManyRequests || status == http.StatusServiceUnavailable) {
			if after := RetryAfter(resp.Header.Get("Retry-After"), w.Now()); after > 0 {
				return &RetryAfterError{Err: err, After: after}
			}
		}
		return err
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
	return nil
}

// ownWords is a failed request in words written on this side. A receiver can put
// what was sent to it in a header, a status line or its certificate, so only the
// kinds of error known to hold none of that keep their text.
func (d destination) ownWords(err error) error {
	var proxy storeurl.ProxyAnswer
	if errors.As(err, &proxy) {
		return proxy
	}
	if words := certWords(err); words != nil {
		return words
	}
	var dial *net.OpError
	var name *net.DNSError
	var record tls.RecordHeaderError
	var ue *url.Error
	switch {
	case errors.Is(err, io.EOF), errors.Is(err, io.ErrUnexpectedEOF):
		return errors.New("the connection closed before an answer")
	case errors.As(err, &dial), errors.As(err, &name), errors.As(err, &record), errors.Is(err, http.ErrSchemeMismatch),
		errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded), errors.As(err, &ue) && ue.Timeout():
		return d.scrub(err)
	}
	return errors.New("not an HTTP answer")
}

// certWords is a refused certificate without the names in it, nil for another error.
func certWords(err error) error {
	var cert *tls.CertificateVerificationError
	var host x509.HostnameError
	var invalid x509.CertificateInvalidError
	switch {
	case !errors.As(err, &cert):
		return nil
	case errors.As(err, &host):
		return errors.New("the certificate is for another host")
	case errors.As(err, &invalid) && invalid.Reason == x509.Expired:
		return errors.New("the certificate has expired or is not valid yet")
	}
	return errors.New("the certificate is not trusted")
}

// scrub keeps the webhook address (the secret itself for Slack, Discord, Teams
// and json) and a Telegram bot token out of error text, which ends up in logs
// and in what the caller stores.
func (d destination) scrub(err error) error {
	var ue *url.Error
	msg := err.Error()
	if errors.As(err, &ue) {
		msg = strings.ReplaceAll(msg, ue.URL, "<webhook url>")
		if ue.Err != nil {
			msg = ue.Op + " <webhook url>: " + ue.Err.Error()
		}
	}
	return errors.New(d.scrubText(msg))
}

// minSecretBytes is the shortest path segment or query value replaced on its
// own; shorter ones are no secret and would garble the text.
const minSecretBytes = 8

// scrubText does the same for the words of a connection error, which may hold
// the address whole or in part, escaped or encoded.
func (d destination) scrubText(msg string) string {
	for _, n := range d.needles() {
		msg = strings.ReplaceAll(msg, n.text, n.mark)
	}
	return msg
}

type needle struct{ text, mark string }

var percentEscape = regexp.MustCompile(`%[0-9A-F]{2}`)

// needles lists what scrubText replaces, longest first so that a whole address
// goes before its parts: the address and the token, and the path, query, path
// segments and query values of the address, each also URL encoded and decoded.
func (d destination) needles() []needle {
	var out []needle
	seen := map[string]bool{}
	add := func(mark string, minLen int, s string) {
		forms := []string{s, url.QueryEscape(s), url.PathEscape(s)}
		if u, err := url.QueryUnescape(s); err == nil {
			forms = append(forms, u)
		}
		if u, err := url.PathUnescape(s); err == nil {
			forms = append(forms, u)
		}
		for _, f := range forms {
			for _, f := range []string{f, percentEscape.ReplaceAllStringFunc(f, strings.ToLower)} {
				if len(f) >= minLen && !seen[f] {
					seen[f] = true
					out = append(out, needle{f, mark})
				}
			}
		}
	}
	if d.token != "" {
		add("<token>", 1, d.token)
	}
	if d.url != "" {
		const mark = "<webhook url>"
		add(mark, 1, d.url)
		if u, err := url.Parse(d.url); err == nil {
			add(mark, 1, u.String())
			parts := []string{u.EscapedPath(), u.Path, u.RawQuery}
			parts = append(parts, strings.Split(u.EscapedPath(), "/")...)
			for _, pair := range strings.Split(u.RawQuery, "&") {
				_, v, _ := strings.Cut(pair, "=")
				parts = append(parts, v)
			}
			for _, p := range parts {
				add(mark, minSecretBytes, p)
			}
		}
	}
	slices.SortStableFunc(out, func(a, b needle) int { return len(b.text) - len(a.text) })
	return out
}
