package dashboards

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// A document with what a struct would lose: an unknown key, key order, a number past float precision, escapes.
const sample = `{"apiVersion":"kubeast.io/dashboards/v1alpha1","kind":"Dashboard","metadata":{"id":"7f9c24e8-3a0b-4f4e-9a55-1b7a3c2d9e10","name":"web-red","title":"Web <RED> & é","version":4,"scope":{"cluster":"*"}},"spec":{"z":1,"a":12345678901234567890,"ext":{"k":[1.50,null,{"x":"\"q\\"}]}}}`

func TestFileFormRoundTripsTheDocument(t *testing.T) {
	file, err := FileForm([]byte(sample))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasSuffix(file, []byte("}\n")) || bytes.HasSuffix(file, []byte("\n\n")) {
		t.Fatalf("the file must end in one newline: %q", file[len(file)-3:])
	}
	back, err := compactDocument(file)
	if err != nil {
		t.Fatal(err)
	}
	if string(back) != sample {
		t.Fatalf("the document changed\nwant %s\n got %s", sample, back)
	}
	again, _ := FileForm(back)
	if !bytes.Equal(again, file) {
		t.Fatal("FileForm is not stable")
	}
}

func TestLimits(t *testing.T) {
	deep := strings.Repeat("[", MaxJSONDepth) + strings.Repeat("]", MaxJSONDepth)
	if _, err := compactDocument([]byte(`{"a":` + deep + `}`)); err == nil || !strings.Contains(err.Error(), "levels deep") {
		t.Fatalf("65 levels must be refused: %v", err)
	}
	ok := strings.Repeat("[", MaxJSONDepth-1) + strings.Repeat("]", MaxJSONDepth-1)
	if _, err := compactDocument([]byte(`{"a":` + ok + `}`)); err != nil {
		t.Fatalf("64 levels must pass: %v", err)
	}
	big := `{"pad":"` + strings.Repeat("x", MaxDocumentBytes) + `"}`
	if _, err := compactDocument([]byte(big)); err == nil || !strings.Contains(err.Error(), "1 MiB") {
		t.Fatalf("over 1 MiB must be refused: %v", err)
	}
	if _, err := compactDocument([]byte(`[1]`)); err == nil {
		t.Fatal("an array is not a document")
	}
	if got := JSONDepth([]byte(`{"a":"[[[{","b":["\"[",{"c":1}]}`)); got != 3 {
		t.Fatalf("brackets inside strings must not count: %d", got)
	}
}

func TestFileName(t *testing.T) {
	for _, c := range []struct {
		m    Metadata
		want string
	}{
		{Metadata{Name: "web-red", ID: "x"}, "web-red.dashboard.json"},
		{Metadata{Name: "../evil", ID: "7f9c24e8-3a0b"}, "7f9c24e8-3a0b.dashboard.json"},
		{Metadata{Name: "A/B"}, "dashboard.dashboard.json"},
	} {
		if got := FileName(c.m); got != c.want {
			t.Errorf("%+v: %s, want %s", c.m, got, c.want)
		}
	}
}

type seen struct {
	method, path, auth string
	body               []byte
	exchanges          int
}

// fakeToken is the access token the fake service hands out for the key; its dashboard routes take nothing else,
// as the real service takes access tokens only and answers 401 to a key.
const fakeToken = "eyJ.tok-1.sig"

func server(t *testing.T, status int, answer string) (*Client, *seen) {
	t.Helper()
	s := &seen{}
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/auth/token" {
			s.exchanges++
			if r.Method != "POST" || r.Header.Get("Authorization") != "Bearer kbk_secret" {
				w.WriteHeader(401)
				_, _ = w.Write([]byte(`{"detail":"Invalid API key"}`))
				return
			}
			_, _ = w.Write([]byte(`{"access_token":"` + fakeToken + `","token_type":"Bearer","expires_in":900}`))
			return
		}
		if r.Header.Get("Authorization") != "Bearer "+fakeToken {
			w.WriteHeader(401)
			_, _ = w.Write([]byte(`{"detail":"Invalid token"}`))
			return
		}
		s.method, s.path, s.auth = r.Method, r.URL.Path, r.Header.Get("Authorization")
		s.body, _ = io.ReadAll(r.Body)
		w.WriteHeader(status)
		_, _ = w.Write([]byte(answer))
	}))
	t.Cleanup(ts.Close)
	return &Client{BaseURL: ts.URL + "/", APIKey: "kbk_secret", HTTP: ts.Client()}, s
}

func TestKeyIsExchangedForATokenTheDashboardRoutesTake(t *testing.T) {
	c, s := server(t, 200, `{"dashboard":{}}`)
	for i := 0; i < 3; i++ {
		if _, err := c.Get(context.Background(), "x"); err != nil {
			t.Fatal(err)
		}
	}
	if s.auth != "Bearer "+fakeToken || strings.Contains(s.auth, "kbk_") {
		t.Fatalf("the dashboard route must get the exchanged token, not the key: %q", s.auth)
	}
	if s.exchanges != 1 {
		t.Fatalf("one exchange serves the calls until the token expires: %d", s.exchanges)
	}
}

func TestExpiredTokenIsExchangedAgain(t *testing.T) {
	c, s := server(t, 200, `{"dashboard":{}}`)
	if _, err := c.Get(context.Background(), "x"); err != nil {
		t.Fatal(err)
	}
	c.mu.Lock()
	c.expiry = time.Now().Add(-time.Second)
	c.mu.Unlock()
	if _, err := c.Get(context.Background(), "x"); err != nil || s.exchanges != 2 {
		t.Fatalf("%v %d", err, s.exchanges)
	}
}

func TestA401ExchangesOnceAndRetries(t *testing.T) {
	c, s := server(t, 200, `{"dashboard":{}}`)
	if _, err := c.Get(context.Background(), "x"); err != nil {
		t.Fatal(err)
	}
	c.mu.Lock()
	c.token = "revoked"
	c.mu.Unlock()
	if _, err := c.Get(context.Background(), "x"); err != nil || s.exchanges != 2 {
		t.Fatalf("a refused token is exchanged again and the call retried once: %v %d", err, s.exchanges)
	}
}

func TestWrongKeyIsRefusedByTheExchange(t *testing.T) {
	c, s := server(t, 200, `{}`)
	c.APIKey = "kbk_wrong"
	_, err := c.Get(context.Background(), "x")
	var e *Error
	if !asError(err, &e) || e.Status != 401 || s.method != "" || strings.Contains(err.Error(), "kbk_wrong") {
		t.Fatalf("%v %+v", err, s)
	}
}

func TestExchange503CarriesRetryAfter(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Retry-After", "7")
		w.WriteHeader(503)
		_, _ = w.Write([]byte(`{"detail":"try again"}`))
	}))
	defer ts.Close()
	c := &Client{BaseURL: ts.URL, APIKey: "kbk_secret", HTTP: ts.Client()}
	_, err := c.Get(context.Background(), "x")
	var e *Error
	if !asError(err, &e) || e.Status != 503 || e.RetryAfter != "7" || !strings.Contains(err.Error(), "retry after 7s") {
		t.Fatalf("%v", err)
	}
}

func TestGetPullsTheDocumentUnchanged(t *testing.T) {
	c, s := server(t, 200, `{"dashboard":`+sample+`,"visibility":"shared","owner_user_id":"u1"}`)
	e, err := c.Get(context.Background(), "7f9c24e8-3a0b-4f4e-9a55-1b7a3c2d9e10")
	if err != nil {
		t.Fatal(err)
	}
	if s.method != "GET" || s.path != "/api/v1/dashboards/7f9c24e8-3a0b-4f4e-9a55-1b7a3c2d9e10" || s.auth != "Bearer "+fakeToken {
		t.Fatalf("%+v", s)
	}
	if string(e.Dashboard) != sample || e.Visibility != "shared" {
		t.Fatalf("%s", e.Dashboard)
	}
}

func TestSavePushesTheBytesOfThePulledFile(t *testing.T) {
	c, s := server(t, 200, `{"dashboard":`+sample+`,"visibility":"private"}`)
	file, _ := FileForm([]byte(sample))
	if _, err := c.Save(context.Background(), file, SaveOptions{Message: "from git"}); err != nil {
		t.Fatal(err)
	}
	if s.method != "PUT" || s.path != "/api/v1/dashboards/7f9c24e8-3a0b-4f4e-9a55-1b7a3c2d9e10" {
		t.Fatalf("%+v", s)
	}
	if want := `{"dashboard":` + sample + `,"message":"from git"}`; string(s.body) != want {
		t.Fatalf("the sent document changed\nwant %s\n got %s", want, s.body)
	}
}

func TestSaveCreatesWhenTheDocumentNamesNoDashboard(t *testing.T) {
	c, s := server(t, 201, `{"dashboard":{}}`)
	doc := `{"metadata":{"name":"new","title":"New"}}`
	if _, err := c.Save(context.Background(), []byte(doc), SaveOptions{Visibility: "shared"}); err != nil {
		t.Fatal(err)
	}
	if s.method != "POST" || s.path != "/api/v1/dashboards/" || !strings.Contains(string(s.body), `"visibility":"shared"`) {
		t.Fatalf("%+v %s", s, s.body)
	}
}

func TestSaveWithoutVersionIsRefusedBeforeARequest(t *testing.T) {
	c, s := server(t, 200, `{}`)
	_, err := c.Save(context.Background(), []byte(`{"metadata":{"id":"x","name":"a"}}`), SaveOptions{})
	if err == nil || !strings.Contains(err.Error(), "metadata.version") || s.method != "" {
		t.Fatalf("%v %+v", err, s)
	}
}

func TestErrorsCarryTheServiceProblems(t *testing.T) {
	c, _ := server(t, 400, `{"detail":"The dashboard is not valid","problems":[{"path":"spec.refresh","message":"is below 10s"}]}`)
	_, err := c.Save(context.Background(), []byte(sample), SaveOptions{})
	var e *Error
	if !asError(err, &e) || e.Status != 400 || len(e.Problems) != 1 || !strings.Contains(e.Error(), "spec.refresh: is below 10s") {
		t.Fatalf("%v", err)
	}
	c, _ = server(t, 409, `{"detail":"The dashboard is at version 5, not 4: read it again"}`)
	_, err = c.Save(context.Background(), []byte(sample), SaveOptions{})
	if !asError(err, &e) || !e.Conflict() {
		t.Fatalf("%v", err)
	}
}

func TestValidateAnswers(t *testing.T) {
	c, s := server(t, 200, `{"valid":false,"problems":[{"path":"","message":"x"}]}`)
	v, err := c.Validate(context.Background(), []byte(sample))
	if err != nil || v.Valid || len(v.Problems) != 1 || s.path != "/api/v1/dashboards/validate" || s.method != "POST" {
		t.Fatalf("%v %+v %+v", err, v, s)
	}
	if string(s.body) != sample {
		t.Fatal("validate must send the document alone, as written")
	}
}

func TestKeyIsNotInATransportError(t *testing.T) {
	c := &Client{BaseURL: "http://127.0.0.1:1", APIKey: "kbk_secret"}
	_, err := c.Get(context.Background(), "x")
	if err == nil || strings.Contains(err.Error(), "kbk_secret") {
		t.Fatalf("%v", err)
	}
	if _, err := (&Client{BaseURL: "ftp://x"}).Get(context.Background(), "x"); err == nil {
		t.Fatal("a non-http address must be refused")
	}
}

func asError(err error, target **Error) bool {
	e, ok := err.(*Error)
	if ok {
		*target = e
	}
	return ok
}

var _ = json.Valid
