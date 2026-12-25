package notify

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestRetryAfterOfEveryFormatOnlyWhenAsked(t *testing.T) {
	status := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Retry-After", "7")
		w.WriteHeader(status)
	}))
	defer srv.Close()
	for _, c := range []struct {
		all    bool
		status int
		want   time.Duration
	}{
		{false, http.StatusTooManyRequests, 0},
		{true, http.StatusTooManyRequests, 7 * time.Second},
		{true, http.StatusServiceUnavailable, 7 * time.Second},
		{true, http.StatusInternalServerError, 0},
	} {
		status = c.status
		err := newWebhook(t, WebhookConfig{Format: "slack", RetryAfterAll: c.all}, fixed(WebhookValues{URL: srv.URL})).Send(context.Background(), oneBatch())
		var told *RetryAfterError
		var got time.Duration
		if errors.As(err, &told) {
			got = told.After
		}
		if err == nil || got != c.want {
			t.Errorf("all %v, %d: %v, wait %v", c.all, c.status, err, got)
		}
	}
}
