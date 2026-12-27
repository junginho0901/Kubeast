package response

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
)

func TestPublicLeavesTheAddressOfAFailedCallOut(t *testing.T) {
	refused := &net.OpError{Op: "dial", Net: "tcp", Addr: &net.TCPAddr{IP: net.IPv4(10, 1, 2, 3), Port: 3200}, Err: errors.New("connect: connection refused")}
	call := &url.Error{Op: "Get", URL: "http://tempo.internal:3200/api/search?q=x", Err: refused}
	cases := []struct {
		name string
		err  error
		want string
	}{
		{"a wrapped URL error", fmt.Errorf("trace store: %w", call), "trace store: " + upstreamUnreachable + " (connection refused)"},
		{"a URL error flattened to text", fmt.Errorf("flow source unavailable: %v", call), "flow source unavailable: " + upstreamUnreachable + " (connection refused)"},
		{"the URL error alone", call, upstreamUnreachable + " (connection refused)"},
		{"a POST", &url.Error{Op: "Post", URL: "https://k8s.internal:6443/api", Err: errors.New("EOF")}, upstreamUnreachable + " (connection closed)"},
		{"a dial with no URL", fmt.Errorf("log store: %w", refused), "log store: " + upstreamUnreachable + " (connection refused)"},
		{"a name lookup", errors.New("log store: lookup loki.internal on 10.96.0.10:53: no such host"), "log store: " + upstreamUnreachable + " (no such host)"},
	}
	for _, tc := range cases {
		got := Public(tc.err)
		if got != tc.want {
			t.Errorf("%s: %q, want %q", tc.name, got, tc.want)
		}
		for _, secret := range []string{"tempo.internal", "k8s.internal", "loki.internal", "10.1.2.3", "10.96.0.10"} {
			if strings.Contains(got, secret) {
				t.Errorf("%s: %q names %s", tc.name, got, secret)
			}
		}
	}
}

func TestPublicKeepsWhatTheServerItselfSaid(t *testing.T) {
	for _, msg := range []string{
		`pods is forbidden: User "a@example.com" cannot list resource "pods" in API group "" in the namespace "shop"`,
		`trace store did not answer in time`,
		`metrics store error (status 502): bad gateway`,
		`trace store answered 400: invalid TraceQL at "get" position 3`,
		`the Get "button" of this query`,
	} {
		if got := Public(errors.New(msg)); got != msg {
			t.Errorf("%q became %q", msg, got)
		}
	}
}

// A call whose time ran out reads as a timeout and TimedOut says so, flattened to text or not: http.Client's Timeout
// (Prometheus at a URL, 15 s), the context's deadline, a dial or name lookup deadline and the transport's own waits.
func TestPublicSaysACallThatRanOutOfTimeDidNotAnswerInTime(t *testing.T) {
	stop := make(chan struct{})
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-stop:
		case <-r.Context().Done():
		}
	}))
	t.Cleanup(func() { close(stop); slow.Close() })
	_, clientTimeout := (&http.Client{Timeout: 50 * time.Millisecond}).Get(slow.URL + "/api/v1/query?query=up")
	if clientTimeout == nil {
		t.Fatal("the slow server answered")
	}
	upstream := errors.New("metrics store error")
	deadline := &url.Error{Op: "Get", URL: "http://thanos.internal:9090/api/v1/query", Err: context.DeadlineExceeded}
	dial := &net.OpError{Op: "dial", Net: "tcp", Addr: &net.TCPAddr{IP: net.IPv4(10, 1, 2, 3), Port: 9090}, Err: os.ErrDeadlineExceeded}
	cases := []struct {
		name string
		err  error
		want string
	}{
		{"http.Client's Timeout, flattened", fmt.Errorf("%w: prometheus request failed: %v", upstream, clientTimeout), "metrics store error: prometheus request failed: " + upstreamTimedOut},
		{"http.Client's Timeout, wrapped", fmt.Errorf("trace store: %w", clientTimeout), "trace store: " + upstreamTimedOut},
		{"the context's deadline", fmt.Errorf("cost store: %w", deadline), "cost store: " + upstreamTimedOut},
		{"a dial deadline", fmt.Errorf("log store: %w", dial), "log store: " + upstreamTimedOut},
		{"a TLS handshake, as text", errors.New(`flow source unavailable: Get "https://hubble.internal:443/": net/http: TLS handshake timeout`), "flow source unavailable: " + upstreamTimedOut},
		{"the response headers' wait, as text", errors.New(`Post "http://alertmanager.internal:9093/api/v2/silences": net/http: timeout awaiting response headers`), upstreamTimedOut},
		{"a name lookup, as text", errors.New("log store: lookup loki.internal on 10.96.0.10:53: read udp 10.0.0.5:40000->10.96.0.10:53: i/o timeout"), "log store: " + upstreamTimedOut},
	}
	for _, tc := range cases {
		got := Public(tc.err)
		if got != tc.want {
			t.Errorf("%s: %q, want %q", tc.name, got, tc.want)
		}
		if !TimedOut(tc.err) {
			t.Errorf("%s: TimedOut(%q) is false", tc.name, tc.err)
		}
		for _, secret := range []string{"127.0.0.1", "thanos.internal", "hubble.internal", "alertmanager.internal", "loki.internal", "10.1.2.3", "10.96.0.10", "10.0.0.5"} {
			if strings.Contains(got, secret) {
				t.Errorf("%s: %q names %s", tc.name, got, secret)
			}
		}
	}
}

// A refused or unresolved address stays unreachable, and a server's own answer that names a timeout is no timeout of
// the call: it stays as the server said it.
func TestPublicKeepsUnreachableForACallThatGotNoConnection(t *testing.T) {
	gone, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := gone.Addr().String()
	gone.Close()
	_, refused := (&http.Client{Timeout: 5 * time.Second}).Get("http://" + addr + "/api/v1/query?query=up")
	if refused == nil {
		t.Fatal("the closed port answered")
	}
	for _, tc := range []struct {
		name string
		err  error
	}{
		{"a refused connection, flattened", fmt.Errorf("metrics store error: prometheus request failed: %v", refused)},
		{"a refused connection, wrapped", fmt.Errorf("trace store: %w", refused)},
		{"no such host", errors.New("log store: lookup loki.internal on 10.96.0.10:53: no such host")},
		{"the connection closed", &url.Error{Op: "Post", URL: "https://k8s.internal:6443/api", Err: errors.New("EOF")}},
	} {
		got := Public(tc.err)
		if !strings.Contains(got, upstreamUnreachable) || strings.Contains(got, upstreamTimedOut) {
			t.Errorf("%s: %q, want it to name %q", tc.name, got, upstreamUnreachable)
		}
		if TimedOut(tc.err) {
			t.Errorf("%s: TimedOut(%q) is true", tc.name, tc.err)
		}
	}
	for _, msg := range []string{
		`metrics store error: prometheus request failed (status 503): {"status":"error","errorType":"timeout","error":"context deadline exceeded"}`,
		`trace store answered 504: i/o timeout`,
		`trace store did not answer in time`,
	} {
		if got := Public(errors.New(msg)); got != msg {
			t.Errorf("%q became %q", msg, got)
		}
		if TimedOut(errors.New(msg)) {
			t.Errorf("TimedOut(%q) is true: the server said it, the call got its answer", msg)
		}
	}
	if TimedOut(nil) {
		t.Error("TimedOut(nil) is true")
	}
}

func TestPublicOfNoErrorIsEmpty(t *testing.T) {
	if got := Public(nil); got != "" {
		t.Fatalf("got %q", got)
	}
}

// A redirect that was not followed is named as such, without either address.
func TestARefusedRedirectIsNamed(t *testing.T) {
	for _, say := range []string{
		"the store redirected to another host (other.example), and its stored headers are for store.example only",
		"the store redirected to another port (store.example:9091), and its stored headers are for store.example:9090 only",
		"the store redirected from https to http, which would send its stored headers unencrypted",
	} {
		for _, to := range []string{
			"http://store.example:9090/a", "//store.example:9091/a?b=c", "//user:word@store.example:9091/a?b=c", "HTTP://store.example:9091/a", `http://store.example:9091/a"b`,
		} {
			for _, op := range []string{"Get", "Post", "Delete"} {
				err := &url.Error{Op: op, URL: to, Err: errors.New(say)}
				for _, got := range []string{Public(err), Answer(err.Error()), Public(fmt.Errorf("log query failed: %v", err))} {
					if strings.TrimPrefix(got, "log query failed: ") != "server unreachable (the store's redirect was not followed)" {
						t.Errorf("%s %q, %q shown as %q", op, to, say, got)
					}
				}
			}
		}
	}
}

// A redirect that never ends reads the same way, however the last address was written.
func TestTooManyRedirectsIsNamed(t *testing.T) {
	for _, to := range []string{"http://store.example:9090/a", "//store.example:9091/a?b=c", "HTTP://store.example:9091/a"} {
		err := &url.Error{Op: "Get", URL: to, Err: errors.New("stopped after 10 redirects")}
		if got := Public(err); got != "server unreachable (too many redirects)" {
			t.Errorf("%q shown as %q", to, got)
		}
	}
}

// What the log and the cluster's registrar read keeps the address, without its query and its user and password, whether or
// not the address has a scheme.
func TestLoggedAddressWithoutItsScheme(t *testing.T) {
	for in, want := range map[string]string{
		`Get "//user:word@store.example:9091/a?b=c": no`: `Get "//store.example:9091/a?…": no`,
		`Get "//store.example:9091/a": no`:               `Get "//store.example:9091/a": no`,
		`Get "http://store.example:9090/a?b=c": no`:      `Get "http://store.example:9090/a?…": no`,
		`// a@b is a comment?`:                           `// a@b is a comment?`,
	} {
		if got := Logged(in); got != want {
			t.Errorf("%q logged as %q, want %q", in, got, want)
		}
	}
}

// The query of a quoted address is cut whole, also after a path that holds a quote or a space; a user and password
// before the last @ goes.
func TestLoggedCutsTheQueryOfAQuotedAddress(t *testing.T) {
	for in, want := range map[string]string{
		`Get "http://store.example:9090/a\"b?sig=s1": no`:                    `Get "http://store.example:9090/a\"b?…": no`,
		`Get "//store.example:9091/a b?sig=s1": no`:                          `Get "//store.example:9091/a b?…": no`,
		`Get "HTTP://store.example:9091/a?sig=s1 t=s2": no`:                  `Get "HTTP://store.example:9091/a?…": no`,
		`Get "//store.example:9091/a?sig=s1\"s2": no`:                        `Get "//store.example:9091/a?…": no`,
		`Get "//user:wo@rd@store.example:9091/a": no`:                        `Get "//store.example:9091/a": no`,
		`Get "//user:wo@rd@store.example:9091/a b?sig=s1": no`:               `Get "//store.example:9091/a b?…": no`,
		`{"error":"Get \"//b.example/y?s=s1\": stopped after 10 redirects"}`: `{"error":"Get \"//b.example/y?…": stopped after 10 redirects"}`,
		`"// mail me@x.com?" is a comment`:                                   `"// mail me@x.com?" is a comment`,
		`{"url":"http://docs.example/a b","q":"why?"}`:                       `{"url":"http://docs.example/a b","q":"why?"}`,
	} {
		if got := Logged(in); got != want {
			t.Errorf("%q logged as %q, want %q", in, got, want)
		}
	}
}

// An address a store redirected to relative to its own keeps no query either.
func TestLoggedCutsTheQueryOfARelativeAddress(t *testing.T) {
	for in, want := range map[string]string{
		`Get "/login?sig=s1": no`:   `Get "/login?…": no`,
		`Post "login?sig=s1 t": no`: `Post "login?…": no`,
		`Get "?state=s1": no`:       `Get "?…": no`,
		`Get "/a b\"c?sig=s1": no`:  `Get "/a b\"c?…": no`,
		`failed to parse Location header "/%zz?sig=s1 s2": parse "/%zz?sig=s1 s2": invalid URL escape "%zz"`: `failed to parse Location header "/%zz?…": parse "/%zz?…": invalid URL escape "%zz"`,
		`Delete "web": is it allowed?`: `Delete "web": is it allowed?`,
	} {
		if got := Logged(in); got != want {
			t.Errorf("%q logged as %q, want %q", in, got, want)
		}
	}
}
