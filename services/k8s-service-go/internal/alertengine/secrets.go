package alertengine

// What a contact point sends with: the Secrets the chart mounts (alerting.engine.contactPointSecrets), read at every
// send so that a rotated one needs no restart. Nothing read here is kept, answered or logged.

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/pkg/notify"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

const (
	secretValueMax = 16 << 10
	allowedSetting = "alerting.engine.contactPointAllowedHosts"
	senderAgent    = "Kubeast"
)

// sender sends one batch to one contact point; one is used by one send at a time.
type sender interface {
	Send(ctx context.Context, b notify.Batch) error
}

// secretReadError names the Secret and the key, never what was read.
type secretReadError struct{ secret, key string }

func (e secretReadError) Error() string {
	return fmt.Sprintf("secret %s: %s could not be read", e.secret, e.key)
}

type secretFiles struct {
	dir string
	// names are the mounted Secrets; baseURLs the address the chart gives a telegram or pagerduty one
	names    []string
	baseURLs map[string]string
}

func (f secretFiles) read(name, key string) (string, error) {
	if !slices.Contains(f.names, name) {
		return "", fmt.Errorf("secret %s is not in alerting.engine.contactPointSecrets", name)
	}
	file, err := os.Open(filepath.Join(f.dir, name, key))
	if errors.Is(err, fs.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", secretReadError{name, key}
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, secretValueMax+1))
	if err != nil || len(data) > secretValueMax {
		return "", secretReadError{name, key}
	}
	return strings.TrimSpace(string(data)), nil
}

func (f secretFiles) webhook(name, kind string) (notify.WebhookValues, error) {
	var v notify.WebhookValues
	var err error
	get := func(key string) string {
		s, e := f.read(name, key)
		if err == nil {
			err = e
		}
		return s
	}
	switch kind {
	case "telegram":
		v.URL, v.BotToken = f.baseURLs[name], get("botToken")
	case "pagerduty":
		v.URL, v.RoutingKey = f.baseURLs[name], get("routingKey")
	default:
		v.URL, v.HMACSecret = get("url"), get("hmacSecret")
	}
	return v, err
}

func (f secretFiles) email(name string) (notify.EmailValues, error) {
	var err error
	get := func(key string) string {
		s, e := f.read(name, key)
		if err == nil {
			err = e
		}
		return s
	}
	v := notify.EmailValues{Host: get("host"), TLS: get("tls"), Username: get("username"), Password: get("password")}
	if port := get("port"); port != "" {
		n, convErr := strconv.Atoi(port)
		if convErr != nil || n < 1 || n > 65535 {
			return v, secretReadError{name, "port"}
		}
		v.Port = n
	}
	return v, err
}

// newSender is the sender of a contact point; where it may connect is storeurl's rule, with the chart's allow list.
func (f secretFiles) newSender(c alertrules.ContactPoint, allowed []string) (sender, error) {
	rule := storeurl.Rule{Setting: allowedSetting, Allowed: func() []string { return allowed }}
	if c.Kind == kindAlertmanager {
		return &amSender{read: func() (string, error) { return f.read(c.SecretName, "url") }, client: noRedirectClient(rule), now: time.Now}, nil
	}
	if c.Kind == "email" {
		return notify.NewEmail(notify.EmailConfig{From: c.Settings.From, To: c.Settings.To},
			func() (notify.EmailValues, error) { return f.email(c.SecretName) }, rule)
	}
	return notify.NewWebhook(notify.WebhookConfig{Format: c.Kind, ChatID: c.Settings.ChatID, Severity: c.Settings.Severity, RetryAfterAll: true},
		func() (notify.WebhookValues, error) { return f.webhook(c.SecretName, c.Kind) }, senderAgent, rule)
}

var (
	httpStatus = regexp.MustCompile(`HTTP [1-5][0-9][0-9]`)
	smtpReply  = regexp.MustCompile(`: ([2-5][0-9][0-9])$`)
)

// sayFailure is why a send failed, in words made here: a transport's own error holds the host or the address it
// resolved to, and the address is a secret of the Secret.
func sayFailure(err error) string {
	var refused storeurl.Refusal
	var missing notify.MissingError
	var invalid notify.InvalidError
	var unread secretReadError
	var address *url.Error
	switch {
	case errors.As(err, &refused):
		return refused.Error()
	case errors.As(err, &missing):
		return "the Secret or the contact point lacks " + missing.Field
	case errors.As(err, &invalid):
		return "the setting " + invalid.Field + " is not valid"
	case errors.As(err, &unread):
		return unread.Error()
	case errors.Is(err, notify.ErrPlainLogin):
		return notify.ErrPlainLogin.Error()
	case errors.Is(err, context.DeadlineExceeded):
		return "the destination did not answer in time"
	case errors.As(err, &address):
		return "the address could not be used"
	}
	msg := err.Error()
	if status := httpStatus.FindString(msg); status != "" {
		return "the destination answered " + status
	}
	if code := smtpReply.FindStringSubmatch(msg); code != nil {
		return "the mail server answered " + code[1]
	}
	for _, known := range []struct{ part, say string }{
		{"certificate", "the certificate was refused"},
		{"timeout", "the destination did not answer in time"},
		{"deadline", "the destination did not answer in time"},
		{"no such host", "the destination's name was not found"},
		{"connection refused", "the connection was refused"},
		{"closed before an answer", "the connection closed before an answer"},
	} {
		if strings.Contains(msg, known.part) {
			return known.say
		}
	}
	return "the notification could not be sent"
}
