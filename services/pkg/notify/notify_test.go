package notify

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

type receiver struct {
	mu     sync.Mutex
	status int
	paths  []string
	bodies [][]byte
}

func serve(t *testing.T, status int) (*receiver, string) {
	t.Helper()
	r := &receiver{status: status}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		b, _ := io.ReadAll(req.Body)
		r.mu.Lock()
		defer r.mu.Unlock()
		r.paths = append(r.paths, req.URL.Path)
		r.bodies = append(r.bodies, b)
		w.WriteHeader(r.status)
	}))
	t.Cleanup(srv.Close)
	return r, srv.URL
}

// installer is the rule that lets the tests reach their own stand-ins.
var installer = storeurl.Rule{Installer: true}

type webhookRead = func() (WebhookValues, error)

func current(v *WebhookValues) webhookRead {
	return func() (WebhookValues, error) { return *v, nil }
}

func fixed(v WebhookValues) webhookRead { return current(&v) }

func mailTo(v *EmailValues) func() (EmailValues, error) {
	return func() (EmailValues, error) { return *v, nil }
}

func newWebhook(t *testing.T, c WebhookConfig, read webhookRead) *Webhook {
	t.Helper()
	w, err := NewWebhook(c, read, "test", installer)
	if err != nil {
		t.Fatal(err)
	}
	return w
}

func oneBatch(pages ...Page) Batch {
	return Batch{
		Items:    []Item{{Line: "a line"}},
		Title:    func(int, int) string { return "a title" },
		JSONBody: func() ([]byte, error) { return []byte(`{}`), nil },
		Pages:    pages,
	}
}

type pageFields struct {
	EventAction string `json:"event_action"`
	DedupKey    string `json:"dedup_key"`
	Payload     struct {
		Severity      string         `json:"severity"`
		CustomDetails map[string]any `json:"custom_details"`
	} `json:"payload"`
}

func sentPages(t *testing.T, severity string, pages ...Page) []pageFields {
	t.Helper()
	recv, url := serve(t, http.StatusAccepted)
	w := newWebhook(t, WebhookConfig{Format: "pagerduty", Severity: severity}, fixed(WebhookValues{URL: url, RoutingKey: "R1"}))
	if err := w.Send(context.Background(), oneBatch(pages...)); err != nil {
		t.Fatal(err)
	}
	out := make([]pageFields, len(recv.bodies))
	for i, b := range recv.bodies {
		if len(b) > PagerDutyMaxEventBytes {
			t.Fatalf("event %d is %d bytes", i, len(b))
		}
		if err := json.Unmarshal(b, &out[i]); err != nil {
			t.Fatal(err)
		}
	}
	return out
}

func TestPageResolveKeepsTheKey(t *testing.T) {
	got := sentPages(t, "", Page{DedupKey: "k1"}, Page{DedupKey: "k1", Resolve: true})
	if len(got) != 2 || got[0].EventAction != "trigger" || got[1].EventAction != "resolve" || got[0].DedupKey != "k1" || got[1].DedupKey != "k1" {
		t.Fatalf("%+v", got)
	}
}

func TestPageSeverity(t *testing.T) {
	got := sentPages(t, "error", Page{Severity: "critical"}, Page{Severity: "page"}, Page{})
	for i, want := range []string{"critical", "error", "error"} {
		if got[i].Payload.Severity != want {
			t.Errorf("page %d: severity %q, want %q", i, got[i].Payload.Severity, want)
		}
	}
}

func TestPageCutDetails(t *testing.T) {
	big := map[string]string{"data": strings.Repeat("x", PagerDutyMaxEventBytes)}
	got := sentPages(t, "",
		Page{Details: big, CutDetails: func() any { return map[string]string{"cut": "yes"} }},
		Page{Details: big, CutDetails: func() any { return big }},
		Page{Details: big})
	if got[0].Payload.CustomDetails["cut"] != "yes" {
		t.Errorf("first: %v", got[0].Payload.CustomDetails)
	}
	for _, i := range []int{1, 2} {
		d := got[i].Payload.CustomDetails
		if len(d) != 1 || !strings.Contains(fmt.Sprint(d["note"]), "custom details removed") {
			t.Errorf("event %d: %v", i, d)
		}
	}
}

func TestSendReadsTheSecretEachTime(t *testing.T) {
	recv, url := serve(t, http.StatusOK)
	v := WebhookValues{URL: url + "/one"}
	w := newWebhook(t, WebhookConfig{Format: "slack"}, current(&v))
	for _, path := range []string{"/one", "/two"} {
		v.URL = url + path
		if err := w.Send(context.Background(), oneBatch()); err != nil {
			t.Fatal(err)
		}
	}
	if len(recv.paths) != 2 || recv.paths[1] != "/two" {
		t.Fatalf("paths %v", recv.paths)
	}
}

func TestErrorHidesTheAddressReadForThisSend(t *testing.T) {
	v := WebhookValues{URL: "http://127.0.0.1:1/services/T0/B0/OLDPARTOLD"}
	w := newWebhook(t, WebhookConfig{Format: "slack"}, current(&v))
	v.URL = "http://127.0.0.1:1/services/T0/B0/SECRETPART"
	err := w.Send(context.Background(), oneBatch())
	if err == nil {
		t.Fatal("want a send error")
	}
	for _, part := range []string{"SECRETPART", "OLDPARTOLD", "/services/"} {
		if strings.Contains(err.Error(), part) {
			t.Errorf("error text holds %s: %v", part, err)
		}
	}
}

func TestSendWithoutAURL(t *testing.T) {
	recv, url := serve(t, http.StatusOK)
	v := WebhookValues{URL: url}
	w := newWebhook(t, WebhookConfig{Format: "slack"}, current(&v))
	v.URL = ""
	if err := w.Send(context.Background(), oneBatch()); err == nil || len(recv.paths) != 0 {
		t.Fatalf("err %v, %d requests", err, len(recv.paths))
	}
}

func TestSendOfAnEmptyBatch(t *testing.T) {
	recv, url := serve(t, http.StatusOK)
	w := newWebhook(t, WebhookConfig{}, fixed(WebhookValues{URL: url}))
	if err := w.Send(context.Background(), Batch{}); err != nil || len(recv.paths) != 0 {
		t.Fatalf("err %v, %d requests", err, len(recv.paths))
	}
}

func TestPublicAddresses(t *testing.T) {
	for c, want := range map[WebhookConfig]string{
		{Format: "telegram", ChatID: "1"}: "https://api.telegram.org",
		{Format: "pagerduty"}:             "https://events.pagerduty.com/v2/enqueue",
	} {
		d, err := c.destination(WebhookValues{BotToken: "t", RoutingKey: "r"})
		if err != nil || d.url != want {
			t.Errorf("%s: url %q err %v", c.Format, d.url, err)
		}
	}
}

// The configs are what a caller stores: every field is listed here, none holds
// an address or a secret, and the format is kept apart from the rest.
func TestConfigsHaveNoAddress(t *testing.T) {
	for _, c := range []struct {
		config any
		fields []string
		stored string
	}{
		{WebhookConfig{Format: "slack", ChatID: "1", Severity: "info"}, []string{"Format", "ChatID", "Severity", "RetryAfterAll"}, `{"chatId":"1","severity":"info"}`},
		{EmailConfig{From: "a@example.com", To: []string{"b@example.com"}}, []string{"From", "To"}, `{"from":"a@example.com","to":["b@example.com"]}`},
	} {
		typ := reflect.TypeOf(c.config)
		var names []string
		for i := range typ.NumField() {
			names = append(names, typ.Field(i).Name)
		}
		if !slices.Equal(names, c.fields) {
			t.Errorf("%s has the fields %v, want %v", typ.Name(), names, c.fields)
		}
		if got, err := json.Marshal(c.config); err != nil || string(got) != c.stored {
			t.Errorf("%s marshals as %s (%v), want %s", typ.Name(), got, err, c.stored)
		}
	}
}

func TestTeamsGapStaysBetweenSends(t *testing.T) {
	_, url := serve(t, http.StatusAccepted)
	w := newWebhook(t, WebhookConfig{Format: "teams"}, fixed(WebhookValues{URL: url}))
	at := time.Unix(1_800_000_000, 0)
	var waits []time.Duration
	w.Now = func() time.Time { return at }
	w.Wait = func(_ context.Context, d time.Duration) bool {
		waits, at = append(waits, d), at.Add(d)
		return true
	}
	for range 2 {
		if err := w.Send(context.Background(), oneBatch()); err != nil {
			t.Fatal(err)
		}
	}
	if len(waits) != 1 || waits[0] != TeamsCardGap {
		t.Fatalf("waits %v, want [%v]", waits, TeamsCardGap)
	}
}

func TestMailWithoutRecords(t *testing.T) {
	e, err := NewEmail(EmailConfig{From: "a@example.com", To: []string{"b@example.com"}}, mailTo(&EmailValues{Host: "h"}), installer)
	if err != nil {
		t.Fatal(err)
	}
	b := oneBatch()
	if got := string(e.Message(b, time.Now())); strings.Contains(got, "-- records (NDJSON) --") {
		t.Fatalf("message has a records part:\n%s", got)
	}
	b.Items = append(b.Items, Item{Line: "two", Record: map[string]int{"n": 2}})
	if got := string(e.Message(b, time.Now())); !strings.HasSuffix(got, "-- records (NDJSON) --\r\n{\"n\":2}\r\n") {
		t.Fatalf("records part:\n%s", got)
	}
}

// Neither a sender, its values nor its errors print or marshal an address, a
// token, a key or a login.
func TestSecretsStayOutOfPrintsAndErrors(t *testing.T) {
	const mark = "SECRETPART"
	values := WebhookValues{URL: "http://127.0.0.1:1/hook/" + mark, HMACSecret: mark, BotToken: "1:" + mark, RoutingKey: mark}
	mail := EmailValues{Host: "127.0.0.1", Port: 1, TLS: "tls", Username: mark, Password: mark}
	printed := []any{values, &values, mail, &mail}
	for _, format := range []string{"json", "slack", "teams", "discord", "telegram", "pagerduty"} {
		w := newWebhook(t, WebhookConfig{Format: format, ChatID: "1"}, fixed(values))
		err := w.Send(context.Background(), oneBatch(Page{DedupKey: "k"}))
		if err == nil {
			t.Fatalf("%s: want a send error", format)
		}
		printed = append(printed, w, *w, err)
	}
	e, err := NewEmail(EmailConfig{From: "a@example.com", To: []string{"b@example.com"}}, mailTo(&mail), installer)
	if err != nil {
		t.Fatal(err)
	}
	err = e.Send(context.Background(), oneBatch())
	if err == nil {
		t.Fatal("mail: want a send error")
	}
	printed = append(printed, e, *e, err)

	var logs bytes.Buffer
	for _, v := range printed {
		out := fmt.Sprintf("%v %+v %#v %s %q", v, v, v, v, v)
		if b, err := json.Marshal(v); err == nil {
			out += string(b)
		} else {
			var unsupported *json.UnsupportedTypeError
			if !errors.As(err, &unsupported) {
				t.Errorf("%T: %v", v, err)
			}
		}
		slog.New(slog.NewTextHandler(&logs, nil)).Info("m", "v", v)
		slog.New(slog.NewJSONHandler(&logs, nil)).Info("m", "v", v)
		if strings.Contains(out, mark) {
			t.Errorf("%T prints the value: %s", v, out)
		}
	}
	if strings.Contains(logs.String(), mark) {
		t.Errorf("a log holds the value:\n%s", logs.String())
	}
}
