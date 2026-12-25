package auditsink

import (
	"context"
	"errors"
	"fmt"
	"log/slog"

	"github.com/junginho0901/kubeast/services/pkg/internalauth"
	"github.com/junginho0901/kubeast/services/pkg/notify"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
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

type webhookSink struct{ n *notify.Webhook }

func newWebhookSink(s SinkConfig) (Sink, error) {
	c := s.Webhook
	v := notify.WebhookValues{URL: s.secret("url"), HMACSecret: s.secret("hmacSecret"), BotToken: s.secret("botToken"), RoutingKey: s.secret("routingKey")}
	if v.URL == "" {
		v.URL = c.URL
	}
	n, err := notify.NewWebhook(notify.WebhookConfig{Format: c.Format, ChatID: c.ChatID, Severity: c.Severity},
		func() (notify.WebhookValues, error) { return v, nil }, "kubeast-audit-sink", installerRule)
	if err != nil {
		return nil, named(err)
	}
	return &webhookSink{n: n}, nil
}

// The sinks' addresses are the installer's: private ranges and this machine are
// open to them, cloud metadata and link-local addresses are not.
var installerRule = storeurl.Rule{Installer: true}

// named puts the names of the sink's own settings in a refused destination.
func named(err error) error {
	var missing notify.MissingError
	var invalid notify.InvalidError
	switch {
	case errors.As(err, &missing):
		switch missing.Format {
		case "email":
			return errors.New("email needs host, from and at least one to address")
		case "telegram":
			return errors.New("telegram needs the sink Secret's botToken and webhook.chatId")
		case "pagerduty":
			return errors.New("pagerduty needs the sink Secret's routingKey")
		}
		return fmt.Errorf("webhook %s needs a url (the sink Secret's url key, or webhook.url)", missing.Format)
	case errors.As(err, &invalid):
		if invalid.Field == "tls" {
			return fmt.Errorf("email.%w", err)
		}
		return fmt.Errorf("webhook.%w", err)
	case errors.Is(err, notify.ErrPlainLogin):
		return fmt.Errorf("%w (set email.tls)", err)
	}
	return err
}

// warnShortSecret logs a json signing key under internalauth.MinSecretBytes; it still signs with it.
func (w *webhookSink) warnShortSecret(sink string) {
	if n := w.n.SigningKeyBytes(); n > 0 && n < internalauth.MinSecretBytes {
		slog.Warn("audit sinks: the webhook hmacSecret is under 32 bytes and still signs the batches; use 32 bytes or more (openssl rand -hex 32) in the sink Secret and on the receiver",
			"sink", sink, "bytes", n)
	}
}

func (w *webhookSink) Send(ctx context.Context, events []Event) error {
	return w.n.Send(ctx, batchOf(events))
}
