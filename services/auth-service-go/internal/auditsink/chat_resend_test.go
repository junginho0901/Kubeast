package auditsink

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// When a message of a batch is refused, the messages before it in the same Send are not sent again: the cursor moves
// past their events, and the next step starts at the refused message, in each chat format as in Teams.
func TestChatMessagesSentBeforeAFailureAreNotSentAgain(t *testing.T) {
	for _, format := range []string{"slack", "discord", "telegram"} {
		t.Run(format, func(t *testing.T) {
			events := longTargetEvents(45, 0)
			recv := &scriptedReceiver{script: []int{http.StatusAccepted, http.StatusInternalServerError}}
			srv := httptest.NewServer(recv)
			defer srv.Close()
			sc := SinkConfig{Name: format, Type: "webhook", Webhook: WebhookConfig{Format: format}, secrets: map[string]string{"url": srv.URL}}
			if format == "telegram" {
				sc.Webhook.URL, sc.Webhook.ChatID, sc.secrets = srv.URL, "-1001", map[string]string{"botToken": "123:abc"}
			}
			sc.Batch.MaxEvents = 45
			sink, err := sc.build()
			if err != nil {
				t.Fatal(err)
			}
			store := &memStore{rows: events, cursors: map[string]int64{}, fails: map[string]int{}}
			s := run(sc, sink)
			d := &Dispatcher{store: store}

			next, _, err := d.step(context.Background(), s, 0)
			if err == nil || !strings.Contains(err.Error(), "HTTP 500") {
				t.Fatalf("want the refusal of the second message, got %v", err)
			}
			if next != 20 || store.cursors[format] != 20 || s.sent.Load() != 20 || s.failures.Load() != 1 {
				t.Fatalf("cursor %d/%d sent %d failures %d, want 20/20 20 1: the first message's 20 events went out", next, store.cursors[format], s.sent.Load(), s.failures.Load())
			}

			next, _, err = d.step(context.Background(), s, next)
			if err != nil || next != 45 || s.sent.Load() != 45 {
				t.Fatalf("recovery: next %d sent %d err %v", next, s.sent.Load(), err)
			}
			if recv.requests != 4 || len(recv.accepted) != 3 {
				t.Fatalf("%d requests, %d taken; want 4 and 3: the first message once, the refused one again, the last", recv.requests, len(recv.accepted))
			}
			all := bytes.Join(recv.accepted, []byte("\n"))
			for _, first := range []int{1, 21, 41} {
				id := fmt.Sprintf("cm-%03d-", first)
				if n := bytes.Count(all, []byte(id)); n != 1 {
					t.Errorf("%s is in the channel %d times, want once", id, n)
				}
			}
			if bytes.Contains(all, []byte("123:abc")) {
				t.Errorf("a body holds the bot token")
			}
		})
	}
}

// A message refused before any went out moves nothing, as before.
func TestChatFirstMessageRefusedMovesNothing(t *testing.T) {
	recv := &scriptedReceiver{script: []int{http.StatusInternalServerError}}
	srv := httptest.NewServer(recv)
	defer srv.Close()
	sc := SinkConfig{Name: "slack", Type: "webhook", Webhook: WebhookConfig{Format: "slack"}, secrets: map[string]string{"url": srv.URL}}
	sc.Batch.MaxEvents = 45
	sink, err := sc.build()
	if err != nil {
		t.Fatal(err)
	}
	store := &memStore{rows: longTargetEvents(45, 0), cursors: map[string]int64{}, fails: map[string]int{}}
	s := run(sc, sink)
	next, _, err := (&Dispatcher{store: store}).step(context.Background(), s, 0)
	if err == nil || next != 0 || store.cursors["slack"] != 0 || s.sent.Load() != 0 {
		t.Fatalf("next %d cursor %d sent %d err %v, want 0 0 0 and the refusal", next, store.cursors["slack"], s.sent.Load(), err)
	}
}
