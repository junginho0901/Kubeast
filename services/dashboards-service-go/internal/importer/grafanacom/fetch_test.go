package grafanacom

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// the fake dashboard is made here, not taken from grafana.com
const fake = `{"title":"A small test dashboard","panels":[]}`

func allowAll(netip.Addr) bool { return false }

func kindOf(t *testing.T, err error) Kind {
	t.Helper()
	var e *Error
	if !errors.As(err, &e) {
		t.Fatalf("error %v is not an *Error", err)
	}
	return e.Kind
}

func TestTheHostIsFixedAndTheNumberIsTheOnlyInput(t *testing.T) {
	f := New()
	u, err := f.URLFor(1860)
	if err != nil {
		t.Fatal(err)
	}
	if u != "https://grafana.com/api/dashboards/1860/revisions/latest/download" {
		t.Fatalf("url = %s", u)
	}
	for _, id := range []int{0, -1, MaxID + 1} {
		if _, err := f.URLFor(id); kindOf(t, err) != KindInvalidID {
			t.Fatalf("id %d was not refused", id)
		}
	}
}

func TestAFetchReadsTheDashboard(t *testing.T) {
	var path atomic.Value
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path.Store(r.URL.Path)
		if r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			t.Error("the read carried a credential")
		}
		_, _ = w.Write([]byte(fake))
	}))
	defer srv.Close()
	got, err := newFetcher(srv.URL, allowAll).Fetch(context.Background(), 12)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != fake || path.Load() != "/api/dashboards/12/revisions/latest/download" {
		t.Fatalf("got %s at %v", got, path.Load())
	}
}

func TestARedirectIsNotFollowed(t *testing.T) {
	var elsewhere atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { elsewhere.Add(1) }))
	defer other.Close()
	for _, code := range []int{301, 302, 303, 307, 308} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, other.URL+"/x", code)
		}))
		_, err := newFetcher(srv.URL, allowAll).Fetch(context.Background(), 1)
		srv.Close()
		if kindOf(t, err) != KindRedirect {
			t.Fatalf("code %d: %v", code, err)
		}
	}
	if elsewhere.Load() != 0 {
		t.Fatal("a redirect was followed to another host")
	}
}

func TestLoopbackPrivateAndLinkLocalAddressesAreRefused(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits.Add(1); _, _ = w.Write([]byte(fake)) }))
	defer srv.Close()
	// the real guard: the test server listens on 127.0.0.1, which is refused before any request is sent
	_, err := newFetcher(srv.URL, Blocked).Fetch(context.Background(), 1)
	if kindOf(t, err) != KindBlocked || hits.Load() != 0 {
		t.Fatalf("err %v, hits %d", err, hits.Load())
	}
	for _, a := range []string{
		"127.0.0.1", "127.1.2.3", "::1", "10.0.0.1", "172.16.5.5", "172.31.255.255", "192.168.1.1", "169.254.169.254", "fe80::1",
		"fd00::1", "0.0.0.0", "::", "100.64.0.1", "224.0.0.1", "ff02::1", "::ffff:127.0.0.1", "::ffff:10.1.1.1", "::ffff:169.254.169.254",
		"198.18.0.1", "240.0.0.1", "64:ff9b::a00:1",
	} {
		if !Blocked(netip.MustParseAddr(a)) {
			t.Errorf("%s was not refused", a)
		}
	}
	for _, a := range []string{"34.120.0.1", "151.101.1.1", "2606:4700::1", "172.15.0.1", "172.32.0.1"} {
		if Blocked(netip.MustParseAddr(a)) {
			t.Errorf("%s was refused", a)
		}
	}
}

func TestAnAnswerPastOneMiBIsRefused(t *testing.T) {
	for name, handler := range map[string]http.HandlerFunc{
		"declared": func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Length", "1048577")
			_, _ = w.Write([]byte(strings.Repeat("a", 1048577)))
		},
		"streamed": func(w http.ResponseWriter, r *http.Request) {
			w.(http.Flusher).Flush()
			_, _ = w.Write([]byte(`{"x":"` + strings.Repeat("a", 1<<20) + `"}`))
		},
	} {
		srv := httptest.NewServer(handler)
		_, err := newFetcher(srv.URL, allowAll).Fetch(context.Background(), 1)
		srv.Close()
		if kindOf(t, err) != KindTooLarge {
			t.Fatalf("%s: %v", name, err)
		}
	}
	// exactly 1 MiB of JSON is taken
	body := `{"x":"` + strings.Repeat("a", 1<<20-8) + `"}`
	if len(body) != 1<<20 {
		t.Fatalf("test body is %d bytes", len(body))
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(body)) }))
	defer srv.Close()
	if _, err := newFetcher(srv.URL, allowAll).Fetch(context.Background(), 1); err != nil {
		t.Fatalf("1 MiB: %v", err)
	}
}

func TestASlowAnswerStopsAtTheTimeLimit(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer srv.Close()
	defer close(release)
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := newFetcher(srv.URL, allowAll).Fetch(ctx, 1)
	if kindOf(t, err) != KindFailed || time.Since(start) > 3*time.Second {
		t.Fatalf("err %v after %v", err, time.Since(start))
	}
	if Timeout > 15*time.Second {
		t.Fatalf("the time limit is %v", Timeout)
	}
}

func TestStatusesAndNonJSONAreRefused(t *testing.T) {
	for _, c := range []struct {
		code int
		body string
		want Kind
	}{{404, "", KindNotFound}, {500, "", KindStatus}, {403, "", KindStatus}, {200, "<html>", KindNotJSON}, {200, "[1]", KindNotJSON}, {200, `{"a":`, KindNotJSON}} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(c.code); _, _ = w.Write([]byte(c.body)) }))
		_, err := newFetcher(srv.URL, allowAll).Fetch(context.Background(), 1)
		srv.Close()
		if kindOf(t, err) != c.want {
			t.Errorf("%d %q: %v", c.code, c.body, err)
		}
	}
}
