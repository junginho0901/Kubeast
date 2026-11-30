package auditsink

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// startJSONSink starts a json webhook sink as cmd/server does (LoadFile, then New) and returns what slog wrote meanwhile.
func startJSONSink(t *testing.T, url, hmacFile string) (Sink, string) {
	t.Helper()
	var logs bytes.Buffer
	before := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	defer slog.SetDefault(before)
	dir := t.TempDir()
	secrets := filepath.Join(dir, "secrets")
	if err := os.MkdirAll(filepath.Join(secrets, "siem"), 0o755); err != nil {
		t.Fatal(err)
	}
	if hmacFile != "" {
		if err := os.WriteFile(filepath.Join(secrets, "siem", "hmacSecret"), []byte(hmacFile), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	file := filepath.Join(dir, "sinks.yaml")
	if err := os.WriteFile(file, []byte(fmt.Sprintf("sinks: [{name: siem, type: webhook, webhook: {format: json, url: %q}}]", url)), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := LoadFile(file, secrets)
	if err != nil {
		t.Fatal(err)
	}
	d, err := New(cfg, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	return d.sinks[0].sink, logs.String()
}

func signatureOf(secret string, body []byte) string {
	m := hmac.New(sha256.New, []byte(secret))
	m.Write(body)
	return "sha256=" + hex.EncodeToString(m.Sum(nil))
}

func TestWebhookHMACSecretUnder32BytesIsLoggedOnceAndStillSigns(t *testing.T) {
	for _, n := range []int{6, 31} {
		c := &captured{}
		srv := c.server(t, 200)
		secret := strings.Repeat("z", n)
		sink, logs := startJSONSink(t, srv.URL, secret+"\n")
		if got := strings.Count(logs, "level=WARN"); got != 1 {
			t.Fatalf("%d bytes: want one warning at start, got %d:\n%s", n, got, logs)
		}
		for _, want := range []string{"hmacSecret is under 32 bytes", "sink=siem", fmt.Sprintf("bytes=%d", n)} {
			if !strings.Contains(logs, want) {
				t.Errorf("%d bytes: log does not say %q:\n%s", n, want, logs)
			}
		}
		if strings.Contains(logs, secret) {
			t.Errorf("%d bytes: the log holds the value:\n%s", n, logs)
		}
		if err := sink.Send(context.Background(), sampleEvents()); err != nil {
			t.Fatal(err)
		}
		if got := c.reqs[0].Header.Get("X-Kubeast-Signature"); got != signatureOf(secret, c.body[0]) {
			t.Fatalf("%d bytes: signature %q is not the HMAC of the body with that value", n, got)
		}
	}
}

func TestWebhookHMACSecretOf32BytesOrUnsetIsNotLogged(t *testing.T) {
	for _, file := range []string{strings.Repeat("z", 32), strings.Repeat("z", 64) + "\n", "", "   \n"} {
		c := &captured{}
		srv := c.server(t, 200)
		sink, logs := startJSONSink(t, srv.URL, file)
		if strings.Contains(logs, "level=WARN") {
			t.Errorf("%d-byte file: want no warning, got:\n%s", len(file), logs)
		}
		if err := sink.Send(context.Background(), sampleEvents()); err != nil {
			t.Fatal(err)
		}
		secret := strings.TrimSpace(file)
		got := c.reqs[0].Header.Get("X-Kubeast-Signature")
		if secret == "" && got != "" {
			t.Errorf("no secret: want no signature, got %q", got)
		}
		if secret != "" && got != signatureOf(secret, c.body[0]) {
			t.Errorf("%d bytes: signature %q is not the HMAC of the body with that value", len(secret), got)
		}
	}
}
