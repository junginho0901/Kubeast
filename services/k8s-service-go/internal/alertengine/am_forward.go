package alertengine

// A contact point of the kind "alertmanager" is handed the alerts themselves: it gets every firing one of its clusters,
// again and again, and groups, repeats and silences them by its own rules (forward.go). The engine's policy and
// silences do not apply to it.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/pkg/notify"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

// installerRule is for an address whoever installed Kubeast wrote: the inbox's.
var installerRule = storeurl.Rule{Installer: true}

const (
	kindAlertmanager = "alertmanager"
	amPath           = "/api/v2/alerts"
	// amEvery is how often every firing alert is sent again, apart from the evaluations; amEnds how long Alertmanager
	// goes on holding one it does not hear of again (Prometheus: 4 times its resend delay).
	amEvery = time.Minute
	amEnds  = 4 * time.Minute
	// amPerRequest and amRequestBytes are the most of one request: a proxy in front often takes 1 MiB.
	amPerRequest   = 500
	amRequestBytes = 512 << 10
	// labelFingerprint is on an alert whose own labels do not reach Alertmanager whole.
	labelFingerprint = "kubeast_fingerprint"
)

// statusError is an answer that was not a success; its words are the status alone.
type statusError struct{ code int }

func (e statusError) Error() string { return fmt.Sprintf("HTTP %d", e.code) }

func answeredStatus(err error) int {
	var s statusError
	if errors.As(err, &s) {
		return s.code
	}
	return 0
}

// postableAlert is one alert of Alertmanager's POST /api/v2/alerts.
type postableAlert struct {
	Labels      map[string]string `json:"labels"`
	Annotations map[string]string `json:"annotations,omitempty"`
	StartsAt    time.Time         `json:"startsAt"`
	EndsAt      time.Time         `json:"endsAt"`
}

// postable is an alert as Alertmanager takes it: a firing one ends amEnds from now, a resolved one when it did.
func postable(a alert, now time.Time) postableAlert {
	annotations := map[string]string{}
	for name, value := range map[string]string{"summary": a.Summary, "description": a.Description, alertrules.AnnotationReason: a.Reason,
		alertrules.AnnotationEventMessage: a.EventMessage} {
		if value != "" {
			annotations[name] = value
		}
	}
	labels := redactedMap(a.Labels)
	// Alertmanager tells alerts apart by their labels alone: one whose labels were redacted keeps the engine's name of it.
	if !maps.Equal(labels, a.Labels) {
		labels[labelFingerprint] = a.Fingerprint
	}
	out := postableAlert{Labels: labels, Annotations: redactedMap(annotations), StartsAt: a.StartsAt.UTC(), EndsAt: a.EndsAt.UTC()}
	if a.Firing {
		out.EndsAt = now.Add(amEnds).UTC()
	}
	return out
}

// alertPoster is the sender of an Alertmanager contact point.
type alertPoster interface {
	sender
	PostAlerts(ctx context.Context, alerts []postableAlert) error
}

type amSender struct {
	// read gives the address of the Secret, read at every send.
	read   func() (string, error)
	client *http.Client
	now    func() time.Time
}

// noRedirectClient follows no redirect and takes the Location off one, whose words the client's error would repeat.
func noRedirectClient(rule storeurl.Rule) *http.Client {
	return &http.Client{
		Transport:     noLocation{rule.Transport()},
		Timeout:       15 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

type noLocation struct{ next http.RoundTripper }

func (t noLocation) RoundTrip(req *http.Request) (*http.Response, error) {
	resp, err := t.next.RoundTrip(req)
	if err == nil && resp.StatusCode >= 300 && resp.StatusCode <= 399 {
		resp.Header.Del("Location")
	}
	return resp, err
}

// alertsURL is the alerts path under the address of an Alertmanager; the address may name the path itself.
func alertsURL(address string) (string, error) {
	if address == "" {
		return "", notify.MissingError{Format: kindAlertmanager, Field: "url"}
	}
	u, err := url.Parse(address)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.RawQuery != "" || u.Fragment != "" {
		return "", notify.InvalidError{Field: "url", Want: "an http or https address"}
	}
	if !strings.HasSuffix(u.Path, amPath) {
		u = u.JoinPath(amPath)
	}
	return u.String(), nil
}

func (a *amSender) PostAlerts(ctx context.Context, alerts []postableAlert) error {
	address, err := a.read()
	if err != nil {
		return err
	}
	target, err := alertsURL(address)
	if err != nil {
		return err
	}
	raws := make([]json.RawMessage, len(alerts))
	for i := range alerts {
		if raws[i], err = json.Marshal(alerts[i]); err != nil {
			return err
		}
	}
	var refused error
	for len(raws) > 0 {
		n, size := 1, len(raws[0])
		for n < len(raws) && n < amPerRequest && size+len(raws[n]) < amRequestBytes {
			size += len(raws[n])
			n++
		}
		chunk := raws[:n]
		raws = raws[n:]
		body, err := json.Marshal(chunk)
		if err != nil {
			return err
		}
		if err := postJSON(ctx, a.client, target, body, nil, a.now); err != nil {
			err = fmt.Errorf("alertmanager: %w", err)
			// Alertmanager stores the good alerts of a request it answers 400 for, and another request may well be taken
			if code := answeredStatus(err); code != http.StatusBadRequest && code != http.StatusRequestEntityTooLarge {
				return err
			}
			refused = err
		}
	}
	return refused
}

// postJSON sends one body and says of a refusal its status alone; a 429 or 503 may name its wait.
func postJSON(ctx context.Context, client *http.Client, target string, body []byte, headers map[string]string, now func() time.Time) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target, bytes.NewReader(body))
	if err != nil {
		return errors.New("the address could not be used")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", senderAgent)
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	resp, err := client.Do(req)
	if err != nil {
		var sent *url.Error
		if errors.As(err, &sent) {
			return sent.Err // the url.Error's own words hold the address
		}
		return err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		var err error = statusError{resp.StatusCode}
		if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode == http.StatusServiceUnavailable {
			if after := notify.RetryAfter(resp.Header.Get("Retry-After"), now()); after > 0 {
				return &notify.RetryAfterError{Err: err, After: after}
			}
		}
		return err
	}
	return nil
}

// Send is the Test button's: the one batch of this kind that is not a list of alerts is its test.
func (a *amSender) Send(ctx context.Context, _ notify.Batch) error {
	now := a.now()
	return a.PostAlerts(ctx, []postableAlert{{Labels: map[string]string{alertrules.LabelAlertName: "KubeastTest", alertrules.LabelSeverity: "info"},
		Annotations: map[string]string{"summary": "This is a test of this contact point; no alert is firing."},
		StartsAt:    now.UTC(), EndsAt: now.Add(amEvery).UTC()}})
}
