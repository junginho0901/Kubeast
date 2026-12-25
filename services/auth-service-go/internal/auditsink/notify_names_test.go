package auditsink

// The names the sink tests use for what moved to services/pkg/notify.

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"

	"github.com/junginho0901/kubeast/services/pkg/notify"
)

const (
	chatLinesPerMessage    = notify.LinesPerMessage
	teamsMaxBytes          = notify.TeamsMaxBytes
	teamsCardGap           = notify.TeamsCardGap
	pagerDutyMaxEventBytes = notify.PagerDutyMaxEventBytes
	refusalReadBytes       = 4 << 10
)

var (
	retryAfter = notify.RetryAfter
	sentBefore = notify.SentBefore
	truncate   = notify.Truncate
)

type (
	retryAfterError = notify.RetryAfterError
	sentBeforeError = notify.SentBeforeError
)

func mustJSON(v any) []byte {
	b, _ := json.Marshal(v)
	return b
}

// pagerDutyEvent is the event the sink posts for e, decoded.
func pagerDutyEvent(routingKey, severity string, e Event) map[string]any {
	var got map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.WriteHeader(http.StatusAccepted)
	}))
	defer srv.Close()
	n, err := notify.NewWebhook(notify.WebhookConfig{Format: "pagerduty", Severity: severity},
		func() (notify.WebhookValues, error) {
			return notify.WebhookValues{URL: srv.URL, RoutingKey: routingKey}, nil
		}, "test", installerRule)
	if err == nil {
		err = n.Send(context.Background(), batchOf([]Event{e}))
	}
	if err != nil {
		panic(err)
	}
	return got
}
