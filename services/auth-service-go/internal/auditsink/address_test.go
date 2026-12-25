package auditsink

import (
	"context"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

// The allow list of the clusters' stores is about addresses people register; a
// sink's address is the installer's and is not held to it.
func TestAStoreListDoesNotStopAuditSinks(t *testing.T) {
	t.Setenv(storeurl.AllowedHostsEnv, "prom.monitoring.svc")
	var got captured
	srv := got.server(t, 200)
	if err := webhook(t, "slack", srv.URL, nil, nil).Send(context.Background(), sampleEvents()); err != nil {
		t.Fatal(err)
	}
	if len(got.body) != 1 {
		t.Fatalf("%d requests", len(got.body))
	}
}

func TestASinkAtAMetadataAddressSendsNothing(t *testing.T) {
	err := webhook(t, "json", "http://169.254.169.254/latest/", nil, nil).Send(context.Background(), sampleEvents())
	if err == nil || err.Error() != "webhook json: cloud metadata and link-local addresses are not allowed" || strings.Contains(err.Error(), "169.254") {
		t.Fatalf("%v", err)
	}
}

func TestAnExportOfNoEventsSendsNothing(t *testing.T) {
	var got captured
	srv := got.server(t, 200)
	for _, format := range []string{"json", "slack", "teams", "discord", "telegram", "pagerduty"} {
		s := webhook(t, format, srv.URL, map[string]string{"botToken": "1:t", "routingKey": "r"}, func(c *SinkConfig) { c.Webhook.ChatID = "1" })
		if err := s.Send(context.Background(), nil); err != nil {
			t.Errorf("%s: %v", format, err)
		}
	}
	mail, err := (SinkConfig{Name: "m", Type: "email", Email: EmailConfig{Host: "127.0.0.1", Port: 1, TLS: "none", From: "a@example.com", To: []string{"b@example.com"}}}).build()
	if err != nil {
		t.Fatal(err)
	}
	if err := mail.Send(context.Background(), nil); err != nil {
		t.Errorf("mail: %v", err)
	}
	if len(got.body) != 0 {
		t.Errorf("%d requests", len(got.body))
	}
}
