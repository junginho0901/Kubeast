package main

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const doc = `{"kind":"Dashboard","metadata":{"id":"7f9c24e8-3a0b-4f4e-9a55-1b7a3c2d9e10","name":"web-red","title":"Web","version":3,"scope":{"cluster":"*"}},"spec":{"k":1.50,"ext":{"a":[1,2]}}}`

func env(url string) func(string) string {
	return func(k string) string {
		switch k {
		case "KUBEAST_URL":
			return url
		case "KUBEAST_API_KEY":
			return "kbk_secret"
		}
		return ""
	}
}

// fakeService is the service's door: the key is exchanged at /api/v1/auth/token and the dashboard routes take the
// access token only, so a client that sends the key itself is answered 401 as the real service answers it. It
// returns whether the request may go on.
func fakeService(w http.ResponseWriter, r *http.Request) bool {
	if r.URL.Path == "/api/v1/auth/token" {
		if r.Method == "POST" && r.Header.Get("Authorization") == "Bearer kbk_secret" {
			_, _ = w.Write([]byte(`{"access_token":"jwt-1","token_type":"Bearer","expires_in":900}`))
		} else {
			w.WriteHeader(401)
		}
		return false
	}
	if r.Header.Get("Authorization") != "Bearer jwt-1" {
		w.WriteHeader(401)
		return false
	}
	return true
}

func runCLI(t *testing.T, url string, args ...string) (int, string, string) {
	t.Helper()
	var out, errb bytes.Buffer
	rc := run(context.Background(), args, env(url), &out, &errb)
	return rc, out.String(), errb.String()
}

func TestPullThenPushSendsTheSameDocument(t *testing.T) {
	var sent string
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !fakeService(w, r) {
			return
		}
		switch r.Method {
		case "GET":
			_, _ = w.Write([]byte(`{"dashboard":` + doc + `,"visibility":"shared"}`))
		case "PUT":
			b, _ := io.ReadAll(r.Body)
			sent = string(b)
			_, _ = w.Write([]byte(`{"dashboard":` + strings.Replace(doc, `"version":3`, `"version":4`, 1) + `}`))
		}
	}))
	defer ts.Close()
	dir := t.TempDir()
	rc, out, errs := runCLI(t, ts.URL, "pull", "-o", dir, "7f9c24e8-3a0b-4f4e-9a55-1b7a3c2d9e10")
	if rc != 0 {
		t.Fatalf("pull rc=%d %s", rc, errs)
	}
	path := filepath.Join(dir, "web-red.dashboard.json")
	if !strings.Contains(out, path) {
		t.Fatalf("%s", out)
	}
	rc, out, errs = runCLI(t, ts.URL, "push", "-m", "m", path)
	if rc != 0 || !strings.Contains(out, "saved as version 4") {
		t.Fatalf("push rc=%d %s %s", rc, out, errs)
	}
	if sent != `{"dashboard":`+doc+`,"message":"m"}` {
		t.Fatalf("the sent document changed: %s", sent)
	}
}

func TestValidateExitCode(t *testing.T) {
	answer := `{"valid":true,"problems":[]}`
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if fakeService(w, r) {
			_, _ = w.Write([]byte(answer))
		}
	}))
	defer ts.Close()
	f := filepath.Join(t.TempDir(), "a.dashboard.json")
	if err := os.WriteFile(f, []byte(doc), 0o644); err != nil {
		t.Fatal(err)
	}
	if rc, out, _ := runCLI(t, ts.URL, "validate", f); rc != 0 || !strings.Contains(out, "valid") {
		t.Fatalf("rc=%d %s", rc, out)
	}
	answer = `{"valid":false,"problems":[{"path":"spec.refresh","message":"is below 10s"}]}`
	rc, _, errs := runCLI(t, ts.URL, "validate", f)
	if rc != 1 || !strings.Contains(errs, "spec.refresh: is below 10s") {
		t.Fatalf("rc=%d %s", rc, errs)
	}
}

func TestNeedsServerAndKey(t *testing.T) {
	if rc, _, errs := runCLI(t, "", "pull", "x"); rc != 2 || !strings.Contains(errs, "KUBEAST_URL") {
		t.Fatalf("rc=%d %s", rc, errs)
	}
	if rc, _, _ := runCLI(t, "http://x", "frobnicate", "x"); rc != 2 {
		t.Fatalf("rc=%d", rc)
	}
	if rc, _, _ := runCLI(t, "http://x"); rc != 2 {
		t.Fatalf("rc=%d", rc)
	}
}

func TestPushRefusesAFileOver1MiB(t *testing.T) {
	f := filepath.Join(t.TempDir(), "big.dashboard.json")
	_ = os.WriteFile(f, []byte(`{"pad":"`+strings.Repeat("x", 1<<20)+`"}`), 0o644)
	rc, _, errs := runCLI(t, "http://127.0.0.1:1", "push", f)
	if rc != 1 || !strings.Contains(errs, "1 MiB") {
		t.Fatalf("rc=%d %s", rc, errs)
	}
}
