package auditsink

import (
	"context"
	"strings"
	"testing"
)

func TestWebhookSendErrorHoldsNoWebhookAddress(t *testing.T) {
	const secret = "SECRETPART"
	cases := map[string]struct {
		url     string
		secrets map[string]string
		extra   func(*SinkConfig)
	}{
		"slack":    {url: "http://127.0.0.1:1/services/T0/B0/" + secret},
		"discord":  {url: "http://127.0.0.1:1/api/webhooks/0/" + secret},
		"teams":    {url: "http://127.0.0.1:1/workflows/0/triggers/manual/paths/invoke?sig=" + secret},
		"json":     {url: "http://127.0.0.1:1/hook/" + secret},
		"telegram": {url: "http://127.0.0.1:1", secrets: map[string]string{"botToken": "123:" + secret}, extra: func(c *SinkConfig) { c.Webhook.ChatID = "42" }},
	}
	for format, c := range cases {
		t.Run(format, func(t *testing.T) {
			err := webhook(t, format, c.url, c.secrets, c.extra).Send(context.Background(), sampleEvents())
			if err == nil {
				t.Fatal("want a send error")
			}
			if strings.Contains(err.Error(), secret) {
				t.Errorf("error text holds the secret: %v", err)
			}
			stored := err.Error()
			if len(stored) > 1000 {
				stored = stored[:1000]
			}
			if strings.Contains(stored, secret) {
				t.Errorf("stored text holds the secret: %s", stored)
			}
		})
	}
}

func TestWebhookRequestBuildErrorHoldsNoWebhookAddress(t *testing.T) {
	const secret = "SECRETPART"
	err := webhook(t, "slack", "http://127.0.0.1:1/services/T0/B0/"+secret+"\x7f", nil, nil).Send(context.Background(), sampleEvents())
	if err == nil {
		t.Fatal("want a send error")
	}
	if strings.Contains(err.Error(), secret) {
		t.Errorf("error text holds the secret: %v", err)
	}
}
