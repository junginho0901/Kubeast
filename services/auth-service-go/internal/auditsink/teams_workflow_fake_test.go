package auditsink

// A fake Teams Workflows webhook ("post to a channel when a webhook request is received"), offline, on the real clock,
// with the rules Microsoft Learn "Create an Incoming Webhook" (updated 2026-10-28) gives: a JSON POST of a message
// whose one attachment is an Adaptive Card, a message size limit of 28 KB, and a client that makes more than four
// requests in a second throttled with a 429. The fake answers 202 Accepted to a card it takes, as Workflows is known
// to (the page gives no number), and a 429 with Retry-After.
//
// What these tests cannot show, and a real channel must: how Teams counts "four requests in a second" (a rolling
// second, a second of the clock, per flow or per tenant), whether it sends Retry-After and in which form, that a 1.4
// card draws on desktop and phone, and how long a flow takes to post a card it accepted.

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"testing"
	"time"
)

const (
	workflowMaxBytes  = 28 << 10 // "The message size limit is 28 KB"
	workflowPerSecond = 4        // "more than four requests ... in a second"
)

type workflowRequest struct {
	at     time.Duration // since the fake started, on its own clock
	status int
	lines  int
}

// fakeTeamsWorkflow counts every request in the second before it (a rolling second, the strictest reading of the
// rule), so a fifth within one second is answered 429 with a Retry-After of retryAfter seconds; forced lists request
// numbers (from 1) answered so whatever the count, as when another sender of the same flow used the second up.
type fakeTeamsWorkflow struct {
	srv        *httptest.Server
	start      time.Time
	retryAfter int
	forced     map[int]bool

	mu       sync.Mutex
	requests []workflowRequest
	posted   []string // the lines in the channel, in the order they were posted
	problems []string // a request that broke a documented rule other than the rate
}

// startFakeTeamsWorkflow serves the fake over plain HTTP, or over TLS as Teams does, so the first request carries the
// handshake.
func startFakeTeamsWorkflow(t *testing.T, retryAfter int, overTLS bool, forced ...int) *fakeTeamsWorkflow {
	t.Helper()
	f := &fakeTeamsWorkflow{start: time.Now(), retryAfter: retryAfter, forced: map[int]bool{}}
	for _, n := range forced {
		f.forced[n] = true
	}
	if overTLS {
		f.srv = httptest.NewTLSServer(http.HandlerFunc(f.serve))
	} else {
		f.srv = httptest.NewServer(http.HandlerFunc(f.serve))
	}
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeTeamsWorkflow) serve(w http.ResponseWriter, r *http.Request) {
	at := time.Since(f.start)
	body, _ := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	f.mu.Lock()
	defer f.mu.Unlock()
	n := len(f.requests) + 1
	inSecond := 1
	for _, q := range f.requests {
		if at-q.at < time.Second {
			inSecond++
		}
	}
	status := http.StatusAccepted
	var lines []string
	switch {
	case r.Method != http.MethodPost || r.Header.Get("Content-Type") != "application/json":
		f.problems = append(f.problems, "request "+strconv.Itoa(n)+": "+r.Method+" "+r.Header.Get("Content-Type"))
		status = http.StatusBadRequest
	case len(body) > workflowMaxBytes:
		f.problems = append(f.problems, "request "+strconv.Itoa(n)+": "+strconv.Itoa(len(body))+" bytes, over 28 KB")
		status = http.StatusRequestEntityTooLarge
	case inSecond > workflowPerSecond || f.forced[n]:
		status = http.StatusTooManyRequests
		w.Header().Set("Retry-After", strconv.Itoa(f.retryAfter))
	default:
		var err error
		if lines, err = workflowCardLines(body); err != nil {
			f.problems = append(f.problems, "request "+strconv.Itoa(n)+": "+err.Error())
			status = http.StatusBadRequest
		}
	}
	f.requests = append(f.requests, workflowRequest{at: at, status: status, lines: len(lines)})
	if status == http.StatusAccepted {
		f.posted = append(f.posted, lines...)
	}
	w.WriteHeader(status)
}

type workflowShapeError string

func (e workflowShapeError) Error() string { return string(e) }

// workflowCardLines reads a message as the flow's "post card" step would: type message, one attachment of the
// Adaptive Card content type with a card in it; the lines are the card's RichTextBlocks.
func workflowCardLines(body []byte) ([]string, error) {
	var msg struct {
		Type        string `json:"type"`
		Attachments []struct {
			ContentType string `json:"contentType"`
			Content     struct {
				Type    string `json:"type"`
				Version string `json:"version"`
				Body    []struct {
					Type    string `json:"type"`
					Inlines []struct {
						Text string `json:"text"`
					} `json:"inlines"`
				} `json:"body"`
			} `json:"content"`
		} `json:"attachments"`
	}
	if err := json.Unmarshal(body, &msg); err != nil {
		return nil, err
	}
	if msg.Type != "message" || len(msg.Attachments) != 1 || msg.Attachments[0].ContentType != "application/vnd.microsoft.card.adaptive" ||
		msg.Attachments[0].Content.Type != "AdaptiveCard" || msg.Attachments[0].Content.Version == "" {
		return nil, workflowShapeError("not a message with one Adaptive Card attachment")
	}
	var lines []string
	for _, b := range msg.Attachments[0].Content.Body {
		if b.Type == "RichTextBlock" && len(b.Inlines) == 1 {
			lines = append(lines, b.Inlines[0].Text)
		}
	}
	return lines, nil
}

func (f *fakeTeamsWorkflow) seen() ([]workflowRequest, []string, []string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]workflowRequest(nil), f.requests...), append([]string(nil), f.posted...), append([]string(nil), f.problems...)
}

// startedAt records when the sink's client starts each request, on the client's clock.
type startedAt struct {
	base http.RoundTripper
	mu   sync.Mutex
	at   []time.Time
}

func (s *startedAt) RoundTrip(r *http.Request) (*http.Response, error) {
	s.mu.Lock()
	s.at = append(s.at, time.Now())
	s.mu.Unlock()
	return s.base.RoundTrip(r)
}

func (s *startedAt) starts() []time.Time {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]time.Time(nil), s.at...)
}

// runTeamsAgainst runs the real dispatcher loop (its own sleeps, the sink's own clock) over events with a Teams sink
// at the fake, until the cursor is past the last event (every Send answered) or the time is up.
func runTeamsAgainst(t *testing.T, f *fakeTeamsWorkflow, events []Event, maxEvents, maxWaitSeconds int, within time.Duration) (*sinkRun, *memStore, *startedAt) {
	t.Helper()
	sc := SinkConfig{Name: "teams", Type: "webhook", StartFrom: "beginning", Webhook: WebhookConfig{Format: "teams"}, secrets: map[string]string{"url": f.srv.URL}}
	sc.Batch.MaxEvents, sc.Batch.MaxWaitSeconds = maxEvents, maxWaitSeconds
	sink, err := sc.build()
	if err != nil {
		t.Fatal(err)
	}
	// a transport of its own (the TLS fake's trusts its certificate), so no connection of another test is reused
	starts := &startedAt{base: f.srv.Client().Transport}
	sink.(*webhookSink).client.Transport = starts
	store := &memStore{rows: events, cursors: map[string]int64{}, fails: map[string]int{}}
	s := run(sc, sink)
	d := &Dispatcher{store: store, sleep: sleepCtx}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		d.runSink(ctx, s)
	}()
	deadline := time.Now().Add(within)
	last := events[len(events)-1].ID
	for time.Now().Before(deadline) {
		store.mu.Lock()
		cursor := store.cursors["teams"]
		store.mu.Unlock()
		if cursor >= last {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	cancel()
	<-done
	return s, store, starts
}

// eachLineOnce fails the test unless the channel holds the events' lines, each once, in order.
func eachLineOnce(t *testing.T, posted []string, events []Event) {
	t.Helper()
	if len(posted) != len(events) {
		t.Fatalf("%d lines in the channel, want %d, each once", len(posted), len(events))
	}
	for i, e := range events {
		if posted[i] != e.Line() {
			t.Fatalf("line %d is not event %d: a card went twice or out of order", i, e.ID)
		}
	}
}

// 100 events of long lines (cards split under 24 KiB, ten of them) through the real dispatcher and the sink's real
// clock: every card is under the 28 KB limit, the client starts each request at least 250 ms after the one before,
// and the channel holds each line once, in order. The fake reads "four in a second" as a rolling second: a 429 it
// gave (when the fifth request reached it a hair under a second after the first) must be waited out, Retry-After or
// longer, and the refused card sent then, the cards before it not again. The log says how close the pace came.
// Proves: the pace, the size limit and recovery from the documented throttle, on the real clock. Only a real channel:
// whether Teams counts a rolling second, so whether this pace is ever throttled there. Over TLS the first request
// also carries the handshake, which brings the fifth closer to the first at the receiver.
func TestTeamsCardsKeepTheWorkflowsPaceOnTheRealClock(t *testing.T) {
	t.Run("http", func(t *testing.T) { teamsPaceOnTheRealClock(t, false) })
	t.Run("https", func(t *testing.T) { teamsPaceOnTheRealClock(t, true) })
}

func teamsPaceOnTheRealClock(t *testing.T, overTLS bool) {
	f := startFakeTeamsWorkflow(t, 1, overTLS)
	events := longTargetEvents(100, 1500)
	s, _, starts := runTeamsAgainst(t, f, events, 100, 1, 30*time.Second)
	requests, posted, problems := f.seen()
	if len(problems) != 0 {
		t.Fatalf("requests that broke a documented rule: %v", problems)
	}
	eachLineOnce(t, posted, events)
	cards := 0
	for _, q := range requests {
		if q.status == http.StatusAccepted {
			cards++
		}
	}
	if cards < 5 {
		t.Fatalf("%d cards, want the 100 long lines split over more than four", cards)
	}
	at := starts.starts()
	minStart := time.Hour
	for i := 1; i < len(at); i++ {
		if gap := at[i].Sub(at[i-1]); gap < minStart {
			minStart = gap
		}
	}
	if minStart < teamsCardGap-time.Millisecond {
		t.Errorf("the client started two requests %v apart, want at least %v", minStart, teamsCardGap)
	}
	throttled := 0
	tightest := time.Hour
	for i, q := range requests {
		if i >= workflowPerSecond {
			if span := q.at - requests[i-workflowPerSecond].at; span < tightest {
				tightest = span
			}
		}
		if q.status != http.StatusTooManyRequests {
			continue
		}
		throttled++
		if i+1 < len(requests) {
			if waited := requests[i+1].at - q.at; waited < time.Second {
				t.Errorf("request %d came %v after the 429 that asked for 1s", i+2, waited)
			}
		}
	}
	if int(s.failures.Load()) != throttled || s.sent.Load() != int64(len(events)) {
		t.Errorf("failures %d sent %d, want %d and %d", s.failures.Load(), s.sent.Load(), throttled, len(events))
	}
	t.Logf("cards %d · requests %d · 429s %d · tightest five requests at the fake %v · smallest gap between the client's starts %v",
		cards, len(requests), throttled, tightest, minStart)
}

// The second request of three cards is answered 429 with Retry-After: 2, as when another sender of the same flow
// used the second up. The real dispatcher, whose own backoff is 1 s, waits the 2 s Teams asked (not longer than it
// needs), sends the refused card again and then the third, 250 ms apart, and the first card's lines are not posted a
// second time; one failure is counted and recorded. Proves: the Retry-After wait and no resend on the real clock.
// Only a real channel: that Teams answers a throttled post this way.
func TestTeamsA429WithRetryAfterIsWaitedOutAndNothingIsPostedTwice(t *testing.T) {
	f := startFakeTeamsWorkflow(t, 2, true, 2)
	events := longTargetEvents(60, 0)
	s, store, starts := runTeamsAgainst(t, f, events, 100, 1, 15*time.Second)
	requests, posted, problems := f.seen()
	if len(problems) != 0 {
		t.Fatalf("requests that broke a documented rule: %v", problems)
	}
	eachLineOnce(t, posted, events)
	if len(requests) != 4 || requests[1].status != http.StatusTooManyRequests {
		t.Fatalf("requests %+v, want card 1, card 2 refused, card 2 again, card 3", requests)
	}
	if requests[0].lines != 20 || requests[2].lines != 20 || requests[3].lines != 20 {
		t.Fatalf("requests %+v, want 20 lines a card and the refused card sent whole again", requests)
	}
	waited := requests[2].at - requests[1].at
	if waited < 2*time.Second || waited > 3500*time.Millisecond {
		t.Errorf("card 2 came again %v after the 429, want the 2s it asked for (not the backoff of 1s, not much more)", waited)
	}
	if gap := requests[3].at - requests[2].at; gap < teamsCardGap-5*time.Millisecond {
		t.Errorf("card 3 came %v after card 2, want at least %v", gap, teamsCardGap)
	}
	if at := starts.starts(); len(at) != 4 || at[3].Sub(at[2]) < teamsCardGap-time.Millisecond {
		t.Errorf("the client's starts %v", at)
	}
	if s.failures.Load() != 1 || store.fails["teams"] != 1 || s.sent.Load() != 60 || store.cursors["teams"] != 60 {
		t.Errorf("failures %d/%d sent %d cursor %d, want 1/1 60 60", s.failures.Load(), store.fails["teams"], s.sent.Load(), store.cursors["teams"])
	}
}
