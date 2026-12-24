package auditsink

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptrace"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/internalauth"
)

// WebhookConfig: an outbound HTTP POST per batch in one of these formats.
//
//	json       {"source":"kubeast","events":[…]}; optional X-Kubeast-Signature: sha256=<hmac> (Secret key hmacSecret)
//	slack      Slack incoming webhook (Secret key url)
//	teams      Teams Workflows "post to a channel when a webhook request is received" — an Adaptive Card (Secret key url)
//	discord    Discord channel webhook (Secret key url)
//	telegram   Bot API sendMessage to chatId (Secret key botToken)
//	pagerduty  Events API v2, one trigger per event, dedup key kubeast-audit-<id> (Secret key routingKey)
//
// URL may also sit in the config when it is not a secret (an in-cluster
// receiver); for telegram and pagerduty it overrides the public API address.
type WebhookConfig struct {
	Format   string `yaml:"format"`
	URL      string `yaml:"url"`
	ChatID   string `yaml:"chatId"`
	Severity string `yaml:"severity"` // pagerduty: info | warning (default) | error | critical; failures are sent as error at least
}

const chatLinesPerMessage = 20

type webhookSink struct {
	cfg    WebhookConfig
	url    string
	hmac   string
	token  string
	key    string
	client *http.Client

	// teams: when the next card may go out. One dispatcher loop sends
	// through a sink, so it needs no lock.
	nextCard time.Time
	now      func() time.Time
	wait     func(ctx context.Context, d time.Duration) bool
}

// newWebhookClient follows no redirect: a 301, 302 or 303 is followed as a GET
// without the rows, whose 200 would count them as sent, and a 307 or 308 takes
// them to an address nobody configured.
func newWebhookClient() *http.Client {
	return &http.Client{
		Timeout:       15 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

func newWebhookSink(s SinkConfig) (Sink, error) {
	c := s.Webhook
	if c.Format == "" {
		c.Format = "json"
	}
	w := &webhookSink{cfg: c, hmac: s.secret("hmacSecret"), client: newWebhookClient(), now: time.Now, wait: sleepCtx}
	w.url = s.secret("url")
	if w.url == "" {
		w.url = c.URL
	}
	switch c.Format {
	case "json", "slack", "teams", "discord":
		if w.url == "" {
			return nil, fmt.Errorf("webhook %s needs a url (the sink Secret's url key, or webhook.url)", c.Format)
		}
	case "telegram":
		w.token = s.secret("botToken")
		if w.token == "" || c.ChatID == "" {
			return nil, errors.New("telegram needs the sink Secret's botToken and webhook.chatId")
		}
		if w.url == "" {
			w.url = "https://api.telegram.org"
		}
	case "pagerduty":
		w.key = s.secret("routingKey")
		if w.key == "" {
			return nil, errors.New("pagerduty needs the sink Secret's routingKey")
		}
		if w.url == "" {
			w.url = "https://events.pagerduty.com/v2/enqueue"
		}
		switch c.Severity {
		case "", "info", "warning", "error", "critical":
		default:
			return nil, fmt.Errorf("webhook.severity %q: info, warning, error or critical", c.Severity)
		}
	default:
		return nil, fmt.Errorf("webhook.format %q: json, slack, teams, discord, telegram or pagerduty", c.Format)
	}
	return w, nil
}

// warnShortSecret logs a json signing key under internalauth.MinSecretBytes; it still signs with it.
func (w *webhookSink) warnShortSecret(sink string) {
	if n := len(w.hmac); w.cfg.Format == "json" && n > 0 && n < internalauth.MinSecretBytes {
		slog.Warn("audit sinks: the webhook hmacSecret is under 32 bytes and still signs the batches; use 32 bytes or more (openssl rand -hex 32) in the sink Secret and on the receiver",
			"sink", sink, "bytes", n)
	}
}

func (w *webhookSink) Send(ctx context.Context, events []Event) error {
	if len(events) == 0 {
		return nil
	}
	switch w.cfg.Format {
	case "json":
		body, err := json.Marshal(map[string]any{"source": "kubeast", "events": events})
		if err != nil {
			return err
		}
		headers := map[string]string{}
		if w.hmac != "" {
			m := hmac.New(sha256.New, []byte(w.hmac))
			m.Write(body)
			headers["X-Kubeast-Signature"] = "sha256=" + hex.EncodeToString(m.Sum(nil))
		}
		return w.post(ctx, w.url, body, headers)
	case "pagerduty":
		for _, e := range events {
			if err := w.post(ctx, w.url, pagerDutyBody(w.key, w.cfg.Severity, e), nil); err != nil {
				return err
			}
		}
		return nil
	}
	// chat formats: chunks of lines
	for start := 0; start < len(events); start += chatLinesPerMessage {
		end := start + chatLinesPerMessage
		if end > len(events) {
			end = len(events)
		}
		var body []byte
		target := w.url
		switch w.cfg.Format {
		case "slack":
			body = mustJSON(slackMessage(events, start, end))
		case "teams":
			for _, card := range teamsBodies(events, start, end) {
				if err := w.postCard(ctx, card.body); err != nil {
					return sentBefore(card.start, err)
				}
			}
			continue
		case "discord":
			body = mustJSON(discordMessage(events, start, end))
		case "telegram":
			body = mustJSON(map[string]any{"chat_id": w.cfg.ChatID, "text": truncate(chatText(events, start, end, nil), 4000), "disable_web_page_preview": true})
			target = strings.TrimRight(w.url, "/") + "/bot" + w.token + "/sendMessage"
		}
		if err := w.post(ctx, target, body, nil); err != nil {
			return sentBefore(start, err)
		}
	}
	return nil
}

// chatText is a batch as lines; escape makes a line plain words for a channel that reads markup.
func chatText(events []Event, start, end int, escape *strings.Replacer) string {
	var b strings.Builder
	b.WriteString(Summary(events[start:end]))
	for _, e := range events[start:end] {
		b.WriteString("\n• ")
		if escape != nil {
			b.WriteString(escape.Replace(e.Line()))
		} else {
			b.WriteString(e.Line())
		}
	}
	return b.String()
}

func slackMessage(events []Event, start, end int) map[string]any {
	var lines []string
	for _, e := range events[start:end] {
		lines = append(lines, "• "+slackEscape(e.Line()))
	}
	title := slackEscape(Summary(events[start:end]))
	return map[string]any{
		"text": title,
		"blocks": []map[string]any{
			{"type": "section", "text": map[string]string{"type": "mrkdwn", "text": "*" + title + "*"}},
			{"type": "section", "text": map[string]string{"type": "mrkdwn", "text": truncate(strings.Join(lines, "\n"), 2900)}},
		},
	}
}

// slackEscape: &, < and > are control characters in Slack mrkdwn.
func slackEscape(s string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;").Replace(s)
}

// teamsMaxBytes keeps a card under the 28 KB Teams takes in one message.
const teamsMaxBytes = 24 << 10

// teamsCardGap keeps the cards 300 ms apart, across batches too: Teams
// throttles a webhook that gets more than four requests in a second, and five
// requests started 300 ms apart reach it more than a second apart however it
// counts the second.
const teamsCardGap = 300 * time.Millisecond

// teamsCard is one card and the index of the first event it holds.
type teamsCard struct {
	start int
	body  []byte
}

// teamsBodies is the card for events[start:end], split in halves while a card
// is over teamsMaxBytes; a card of one line still over it has the line cut to
// 1000 characters.
func teamsBodies(events []Event, start, end int) []teamsCard {
	if body := mustJSON(teamsMessage(events, start, end, 0)); len(body) <= teamsMaxBytes {
		return []teamsCard{{start, body}}
	}
	if end-start == 1 {
		return []teamsCard{{start, mustJSON(teamsMessage(events, start, end, 1000))}}
	}
	mid := start + (end-start)/2
	return append(teamsBodies(events, start, mid), teamsBodies(events, mid, end)...)
}

// postCard sends one Teams card no sooner than teamsCardGap after the one
// before started. The request is made before the wait, and the gap counts from
// when the transport takes the request (from its answer with a transport that
// does not say), so whatever runs between the wait and the send only adds to it.
func (w *webhookSink) postCard(ctx context.Context, card []byte) error {
	started := false
	ctx = httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{GetConn: func(string) {
		w.nextCard, started = w.now().Add(teamsCardGap), true
	}})
	req, err := w.request(ctx, w.url, card, nil)
	if err != nil {
		return err
	}
	if d := w.nextCard.Sub(w.now()); d > 0 && !w.wait(ctx, d) {
		return ctx.Err()
	}
	err = w.do(req)
	if !started {
		w.nextCard = w.now().Add(teamsCardGap)
	}
	return err
}

// teamsMessage: lineMax > 0 cuts each line to that many characters.
func teamsMessage(events []Event, start, end, lineMax int) map[string]any {
	body := []map[string]any{{"type": "TextBlock", "text": Summary(events[start:end]), "weight": "Bolder", "wrap": true}}
	for _, e := range events[start:end] {
		line := e.Line()
		if lineMax > 0 {
			line = truncate(line, lineMax)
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
func discordMessage(events []Event, start, end int) map[string]any {
	const suppressEmbeds = 1 << 2
	return map[string]any{
		"username":         "Kubeast",
		"content":          truncate(chatText(events, start, end, discordMarkup), 1990),
		"allowed_mentions": map[string]any{"parse": []string{}},
		"flags":            suppressEmbeds,
	}
}

func pagerDutyEvent(routingKey, severity string, e Event) map[string]any {
	if severity == "" {
		severity = "warning"
	}
	if e.Result != "success" && (severity == "info" || severity == "warning") {
		severity = "error"
	}
	return map[string]any{
		"routing_key":  routingKey,
		"event_action": "trigger",
		"dedup_key":    fmt.Sprintf("kubeast-audit-%d", e.ID),
		"payload": map[string]any{
			"summary":        truncate(e.Line(), 1000),
			"source":         "kubeast",
			"severity":       severity,
			"timestamp":      e.Time.UTC().Format(time.RFC3339),
			"component":      e.Service,
			"group":          e.Cluster,
			"class":          e.Action,
			"custom_details": e,
		},
	}
}

// pagerDutyMaxEventBytes is the largest event the Events API v2 takes.
const pagerDutyMaxEventBytes = 512000

// pagerDutyCutDetails is custom_details without the row's before and after.
type pagerDutyCutDetails struct {
	Event
	Note string `json:"note"`
}

// pagerDutyBody is the event as JSON. Over pagerDutyMaxEventBytes, which
// PagerDuty refuses with a 400 on every retry, custom_details drops the row's
// before and after, and then every field but a note, as Alertmanager and
// Grafana drop custom details past that size.
func pagerDutyBody(routingKey, severity string, e Event) []byte {
	ev := pagerDutyEvent(routingKey, severity, e)
	body := mustJSON(ev)
	if len(body) <= pagerDutyMaxEventBytes {
		return body
	}
	payload := ev["payload"].(map[string]any)
	cut := e
	cut.Before, cut.After = nil, nil
	payload["custom_details"] = pagerDutyCutDetails{Event: cut, Note: "before and after removed: the event was over the 512000 bytes PagerDuty takes"}
	if body = mustJSON(ev); len(body) <= pagerDutyMaxEventBytes {
		return body
	}
	payload["custom_details"] = map[string]string{"note": "custom details removed: the event was over the 512000 bytes PagerDuty takes"}
	return mustJSON(ev)
}

func mustJSON(v any) []byte {
	b, _ := json.Marshal(v)
	return b
}

func (w *webhookSink) post(ctx context.Context, url string, body []byte, headers map[string]string) error {
	req, err := w.request(ctx, url, body, headers)
	if err != nil {
		return err
	}
	return w.do(req)
}

func (w *webhookSink) request(ctx context.Context, url string, body []byte, headers map[string]string) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("webhook %s: %w", w.cfg.Format, w.scrub(err))
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "kubeast-audit-sink")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	return req, nil
}

func (w *webhookSink) do(req *http.Request) error {
	resp, err := w.client.Do(req)
	if err != nil {
		return fmt.Errorf("webhook %s: %w", w.cfg.Format, w.scrub(err))
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 && resp.StatusCode <= 399 {
		return fmt.Errorf("webhook %s: HTTP %d: the address answered with a redirect, which is not followed; set the address it redirects to", w.cfg.Format, resp.StatusCode)
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		err := fmt.Errorf("webhook %s: HTTP %d: %s", w.cfg.Format, resp.StatusCode, w.refusalText(resp.Body))
		if w.cfg.Format == "teams" && resp.StatusCode == http.StatusTooManyRequests {
			if d := retryAfter(resp.Header.Get("Retry-After"), w.now()); d > 0 {
				return &retryAfterError{err: err, after: d}
			}
		}
		return err
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
	return nil
}

// retryAfterError is a refusal that said when to send again; the dispatcher
// waits at least that long before it does.
type retryAfterError struct {
	err   error
	after time.Duration
}

func (e *retryAfterError) Error() string { return e.err.Error() }
func (e *retryAfterError) Unwrap() error { return e.err }

// retryAfter reads a Retry-After value, seconds or an HTTP date (RFC 9110
// §10.2.3), as a wait of at most maxBackoff; 0 when there is none to keep.
func retryAfter(v string, now time.Time) time.Duration {
	v = strings.TrimSpace(v)
	if v == "" {
		return 0
	}
	var d time.Duration
	if s, err := strconv.ParseInt(v, 10, 64); err == nil {
		if s > int64(maxBackoff/time.Second) {
			return maxBackoff
		}
		d = time.Duration(s) * time.Second
	} else if at, err := http.ParseTime(v); err == nil {
		d = at.Sub(now)
	}
	if d <= 0 {
		return 0
	}
	return min(d, maxBackoff)
}

// scrub keeps the webhook address (the secret itself for Slack, Discord, Teams
// and json) and a Telegram bot token out of error text, which ends up in logs
// and the cursor table.
func (w *webhookSink) scrub(err error) error {
	var ue *url.Error
	msg := err.Error()
	if errors.As(err, &ue) {
		msg = strings.ReplaceAll(msg, ue.URL, "<webhook url>")
		if ue.Err != nil {
			msg = ue.Op + " <webhook url>: " + ue.Err.Error()
		}
	}
	return errors.New(w.scrubText(msg))
}

// A refusal is read to refusalReadBytes and scrubbed before it is cut to
// refusalTextBytes: cutting first leaves the front of a secret in the text.
const (
	refusalReadBytes = 4 << 10
	refusalTextBytes = 300
	// minSecretBytes is the shortest path segment or query value replaced on
	// its own; shorter ones are no secret and would garble the text.
	minSecretBytes = 8
)

// halfEscape is an escape that a cut text stops in the middle of.
var halfEscape = regexp.MustCompile(`(\\(u[0-9a-fA-F]{0,3})?|&[#0-9a-zA-Z]{0,5}|%[0-9a-fA-F]?)$`)

func (w *webhookSink) refusalText(body io.Reader) string {
	b, err := io.ReadAll(io.LimitReader(body, refusalReadBytes+1))
	cut := err != nil || len(b) > refusalReadBytes
	text := string(b[:min(len(b), refusalReadBytes)])
	if cut {
		text = halfEscape.ReplaceAllString(text, "")
	}
	text = w.scrubText(text)
	if cut {
		// The read may have stopped inside a secret: drop the longest tail
		// that is the start of one.
		drop := 0
		for _, n := range w.needles() {
			for k := min(len(n.text)-1, len(text)); k > drop; k-- {
				if strings.HasSuffix(text, n.text[:k]) {
					drop = k
					break
				}
			}
		}
		text = text[:len(text)-drop]
	}
	text = strings.TrimSpace(text)
	return strings.ToValidUTF8(text[:min(len(text), refusalTextBytes)], "")
}

// jsonEscapes undoes the escapes a JSON answer may put inside an address.
var jsonEscapes = strings.NewReplacer(`\u0026`, "&", `\u003d`, "=", `\u003D`, "=", `\/`, "/")

// scrubText does the same for text a receiver sent back, which may repeat the
// address it was posted to, whole or in part, escaped or encoded.
func (w *webhookSink) scrubText(msg string) string {
	msg = html.UnescapeString(jsonEscapes.Replace(msg))
	for _, n := range w.needles() {
		msg = strings.ReplaceAll(msg, n.text, n.mark)
	}
	return msg
}

type needle struct{ text, mark string }

var percentEscape = regexp.MustCompile(`%[0-9A-F]{2}`)

// needles lists what scrubText replaces, longest first so that a whole address
// goes before its parts: the address and the token, and the path, query, path
// segments and query values of the address, each also URL encoded and decoded.
func (w *webhookSink) needles() []needle {
	var out []needle
	seen := map[string]bool{}
	add := func(mark string, minLen int, s string) {
		forms := []string{s, url.QueryEscape(s), url.PathEscape(s)}
		if d, err := url.QueryUnescape(s); err == nil {
			forms = append(forms, d)
		}
		if d, err := url.PathUnescape(s); err == nil {
			forms = append(forms, d)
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
	if w.token != "" {
		add("<token>", 1, w.token)
	}
	if w.url != "" {
		const mark = "<webhook url>"
		add(mark, 1, w.url)
		if u, err := url.Parse(w.url); err == nil {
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
