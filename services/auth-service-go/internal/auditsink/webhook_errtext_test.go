package auditsink

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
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

func TestWebhookRefusalBodyHoldsNoWebhookAddress(t *testing.T) {
	const secret = "SECRETPART"
	for _, body := range []string{"Cannot POST /hook/" + secret, "bad address http://%s/hook/" + secret} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusNotFound)
			_, _ = io.WriteString(w, strings.ReplaceAll(body, "%s", r.Host))
		}))
		err := webhook(t, "json", srv.URL+"/hook/"+secret, nil, nil).Send(context.Background(), sampleEvents())
		srv.Close()
		if err == nil || !strings.Contains(err.Error(), "HTTP 404") {
			t.Fatalf("want the 404, got %v", err)
		}
		if strings.Contains(err.Error(), secret) {
			t.Errorf("error text holds the secret: %v", err)
		}
	}
}
