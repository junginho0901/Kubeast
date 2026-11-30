package auditsink

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

// fakeClock stands for time in a webhook sink: a wait moves it on and
// records how long it was.
type fakeClock struct {
	mu    sync.Mutex
	at    time.Time
	waits []time.Duration
}

func (c *fakeClock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.at
}

func (c *fakeClock) wait(_ context.Context, d time.Duration) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.waits = append(c.waits, d)
	c.at = c.at.Add(d)
	return true
}

func teamsSink(t *testing.T, url string, clock *fakeClock) *webhookSink {
	t.Helper()
	w := webhook(t, "teams", "", map[string]string{"url": url}, nil).(*webhookSink)
	w.now, w.wait = clock.now, clock.wait
	return w
}

// scriptedReceiver answers each request with the next status of its script
// (then 202) and keeps the bodies it accepted.
type scriptedReceiver struct {
	mu         sync.Mutex
	script     []int
	retryAfter string
	requests   int
	accepted   [][]byte
}

func (s *scriptedReceiver) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	s.mu.Lock()
	defer s.mu.Unlock()
	status := http.StatusAccepted
	if s.requests < len(s.script) {
		status = s.script[s.requests]
	}
	s.requests++
	if status == http.StatusAccepted {
		s.accepted = append(s.accepted, body)
	} else if s.retryAfter != "" {
		w.Header().Set("Retry-After", s.retryAfter)
	}
	w.WriteHeader(status)
}

// Cards go out 300 ms apart, within a batch and across batches.
func TestTeamsCardsGo300msApart(t *testing.T) {
	if teamsCardGap != 300*time.Millisecond {
		t.Fatalf("teamsCardGap %v, want 300ms: five requests started 250ms apart can reach the receiver within one rolling second", teamsCardGap)
	}
	recv := &scriptedReceiver{}
	srv := httptest.NewServer(recv)
	defer srv.Close()
	clock := &fakeClock{at: time.Unix(1_800_000_000, 0)}
	w := teamsSink(t, srv.URL, clock)

	if err := w.Send(context.Background(), longTargetEvents(45, 200)); err != nil {
		t.Fatal(err)
	}
	if err := w.Send(context.Background(), longTargetEvents(20, 200)); err != nil {
		t.Fatal(err)
	}
	if len(recv.accepted) != 4 {
		t.Fatalf("%d cards, want 4 (3 for 45 lines, 1 for 20)", len(recv.accepted))
	}
	want := []time.Duration{teamsCardGap, teamsCardGap, teamsCardGap}
	if len(clock.waits) != len(want) {
		t.Fatalf("waits %v, want %v: none before the first card, one before each card after it", clock.waits, want)
	}
	for i := range want {
		if clock.waits[i] != want[i] {
			t.Fatalf("waits %v, want %v", clock.waits, want)
		}
	}

	// Time that passed since the last card counts toward the gap.
	clock.at = clock.at.Add(time.Second)
	if err := w.Send(context.Background(), longTargetEvents(1, 0)); err != nil {
		t.Fatal(err)
	}
	if len(clock.waits) != 3 {
		t.Fatalf("a card a second after the last one waited: %v", clock.waits)
	}
}

// When a card is refused, the cards before it in the same Send are not sent
// again: the cursor moves past their events, and the next step starts at the
// refused card.
func TestTeamsCardsSentBeforeAFailureAreNotSentAgain(t *testing.T) {
	events := longTargetEvents(45, 200)
	recv := &scriptedReceiver{script: []int{http.StatusAccepted, http.StatusTooManyRequests}, retryAfter: "7"}
	srv := httptest.NewServer(recv)
	defer srv.Close()
	sc := SinkConfig{Name: "teams", Type: "webhook", Webhook: WebhookConfig{Format: "teams"}, secrets: map[string]string{"url": srv.URL}}
	sc.Batch.MaxEvents = 45
	sink, err := sc.build()
	if err != nil {
		t.Fatal(err)
	}
	clock := &fakeClock{at: time.Unix(1_800_000_000, 0)}
	sink.(*webhookSink).now, sink.(*webhookSink).wait = clock.now, clock.wait
	store := &memStore{rows: events, cursors: map[string]int64{}, fails: map[string]int{}}
	s := run(sc, sink)
	d := &Dispatcher{store: store}

	next, _, err := d.step(context.Background(), s, 0)
	var ra *retryAfterError
	if !errors.As(err, &ra) || ra.after != 7*time.Second {
		t.Fatalf("want the 429 with its Retry-After of 7s, got %v", err)
	}
	if next != 20 || store.cursors["teams"] != 20 || s.sent.Load() != 20 || s.failures.Load() != 1 {
		t.Fatalf("cursor %d/%d sent %d failures %d, want 20/20 20 1: the first card's 20 events went out", next, store.cursors["teams"], s.sent.Load(), s.failures.Load())
	}

	next, _, err = d.step(context.Background(), s, next)
	if err != nil || next != 45 || s.sent.Load() != 45 {
		t.Fatalf("recovery: next %d sent %d err %v", next, s.sent.Load(), err)
	}
	var lines []string
	for _, card := range recv.accepted {
		lines = append(lines, teamsLines(t, card)...)
	}
	if len(lines) != len(events) {
		t.Fatalf("%d lines in the channel, want %d, each once", len(lines), len(events))
	}
	for i, e := range events {
		if lines[i] != e.Line() {
			t.Fatalf("line %d is not event %d: a card went twice or out of order", i, e.ID)
		}
	}
}

// failOnce refuses its first Send with err.
type failOnce struct {
	err   error
	calls int
}

func (f *failOnce) Send(context.Context, []Event) error {
	f.calls++
	if f.calls == 1 {
		return f.err
	}
	return nil
}

// After a refusal with Retry-After the sink waits at least that long, and at
// least its own backoff.
func TestTheDispatcherWaitsAtLeastTheRetryAfter(t *testing.T) {
	for name, tc := range map[string]struct {
		after time.Duration
		want  time.Duration
	}{
		"longer than the backoff":  {2 * time.Minute, 2 * time.Minute},
		"shorter than the backoff": {time.Second, 5 * time.Second},
	} {
		t.Run(name, func(t *testing.T) {
			var waits []time.Duration
			d := &Dispatcher{store: newMemStore(5), sleep: func(_ context.Context, w time.Duration) bool {
				waits = append(waits, w)
				return false
			}}
			sink := &failOnce{err: sentBefore(0, &retryAfterError{err: errors.New("webhook teams: HTTP 429: "), after: tc.after})}
			d.runSink(context.Background(), run(SinkConfig{Name: "teams", Type: "webhook", StartFrom: "beginning"}, sink))
			if len(waits) != 1 || waits[0] != tc.want {
				t.Fatalf("waits %v, want [%v]", waits, tc.want)
			}
		})
	}
}

func TestRetryAfterReadsSecondsAndDates(t *testing.T) {
	now := time.Date(2026, 11, 27, 7, 0, 0, 0, time.UTC)
	for v, want := range map[string]time.Duration{
		"":                  0,
		"7":                 7 * time.Second,
		" 30 ":              30 * time.Second,
		"0":                 0,
		"-3":                0,
		"soon":              0,
		"301":               maxBackoff,
		"99999999999999999": maxBackoff,
		now.Add(40 * time.Second).Format(http.TimeFormat): 40 * time.Second,
		now.Add(-time.Minute).Format(http.TimeFormat):     0,
		now.Add(time.Hour).Format(http.TimeFormat):        maxBackoff,
	} {
		if got := retryAfter(v, now); got != want {
			t.Errorf("retryAfter(%q) = %v, want %v", v, got, want)
		}
	}
}

// Only Teams reads Retry-After; another format's 429 is the error it was.
func TestOnlyTeamsKeepsRetryAfter(t *testing.T) {
	recv := &scriptedReceiver{script: []int{http.StatusTooManyRequests}, retryAfter: "7"}
	srv := httptest.NewServer(recv)
	defer srv.Close()
	err := webhook(t, "slack", "", map[string]string{"url": srv.URL}, nil).Send(context.Background(), sampleEvents())
	var ra *retryAfterError
	if err == nil || errors.As(err, &ra) || err.Error() != "webhook slack: HTTP 429: " {
		t.Fatalf("slack 429: %v", err)
	}

	recv = &scriptedReceiver{script: []int{http.StatusTooManyRequests}}
	srv2 := httptest.NewServer(recv)
	defer srv2.Close()
	err = teamsSink(t, srv2.URL, &fakeClock{}).Send(context.Background(), sampleEvents())
	if err == nil || errors.As(err, &ra) {
		t.Fatalf("a Teams 429 without Retry-After is a plain refusal: %v", err)
	}
}
