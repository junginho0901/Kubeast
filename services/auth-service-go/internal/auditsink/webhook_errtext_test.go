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

func refusalError(t *testing.T, path, body string) string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
		_, _ = io.WriteString(w, strings.ReplaceAll(body, "{host}", r.Host))
	}))
	defer srv.Close()
	err := webhook(t, "json", srv.URL+path, nil, nil).Send(context.Background(), sampleEvents())
	if err == nil || !strings.Contains(err.Error(), "HTTP 404") {
		t.Fatalf("want the 404, got %v", err)
	}
	return err.Error()
}

func TestWebhookRefusalBodyHoldsNoPartOfTheSecret(t *testing.T) {
	const secret = "Zq9kLm2nPx7rTv4wYb8cDf3g"
	const encoded = "Zq9k%2FLm2nPx7r%3DTv4wYb8c"
	hook := "/hook/" + secret
	teams := "/workflows/0/triggers/manual/paths/invoke?api-version=1&sig=" + secret
	enc := "/hook?sig=" + encoded
	cases := map[string]struct{ path, body string }{
		"path":                   {hook, "Cannot POST " + hook},
		"cut at 300":             {hook, strings.Repeat("x", 275) + " " + hook},
		"last segment":           {hook, "unknown hook " + secret},
		"html escaped query":     {teams, "bad request /invoke?api-version=1&amp;sig=" + secret},
		"json escaped query":     {teams, `{"url":"/invoke?api-version=1\u0026sig=` + secret + `"}`},
		"decoded value":          {enc, "bad signature Zq9k/Lm2nPx7r=Tv4wYb8c"},
		"lower case encoding":    {enc, "bad signature Zq9k%2fLm2nPx7r%3dTv4wYb8c"},
		"encoded address":        {hook, "no route for http%3A%2F%2F{host}%2Fhook%2F" + secret},
		"past the read":          {hook, strings.Repeat(" ", refusalReadBytes-16) + hook},
		"past the read, escaped": {teams, strings.Repeat(" ", refusalReadBytes-40) + "/invoke?api-version=1&amp;sig=" + secret},
		"past the read, in json": {enc, strings.Repeat(" ", refusalReadBytes-8) + `Zq9k\/Lm2nPx7r=Tv4wYb8c`},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			got := refusalError(t, c.path, c.body)
			for _, part := range []string{"Zq9k", "Lm2n", "Tv4w"} {
				if strings.Contains(got, part) {
					t.Errorf("error text holds part of the secret: %s", got)
				}
			}
		})
	}
}

func TestWebhookRefusalBodyKeepsTextAroundShortPath(t *testing.T) {
	got := refusalError(t, "/in?a=1", "see /internal/info, a=10")
	if !strings.HasSuffix(got, "see /internal/info, a=10") {
		t.Errorf("short path or query garbled the text: %s", got)
	}
}
