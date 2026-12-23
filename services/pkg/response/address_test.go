package response

import (
	"bytes"
	"errors"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"
)

// pgx writes the failure of every host it tried on lines after the first.
const pgxFailure = "failed to connect to `user=kubeast database=kubeast`:\n\t10.1.2.3:5432 (db.internal): dial error: dial tcp 10.1.2.3:5432: connect: connection refused\n\t10.1.2.4:5432 (db2.internal): dial error: dial tcp 10.1.2.4:5432: connect: connection refused"

// The inputs of the design's table (DESIGN-ERR-ADDR §7-1, rows 1-21): what a caller reads after Public or Answer.
func TestAddressTableOfWhatACallerReads(t *testing.T) {
	const reasonRefused = "server unreachable (connection refused)"
	cases := []struct {
		name string
		fn   string // "P" for Public, "A" for Answer
		in   string
		want string
	}{
		{"1 refused", "P", `trace store: Get "http://10.1.2.3:9090/api/search?q=x": dial tcp 10.1.2.3:9090: connect: connection refused`, "trace store: " + reasonRefused},
		{"2 unknown authority", "P", `Get "https://thanos.corp.example.com/api?token=abc": tls: failed to verify certificate: x509: certificate signed by unknown authority`, "server unreachable (certificate signed by unknown authority)"},
		{"3 certificate name", "P", `error trying to reach service: Get "https://10.1.2.3:6443/": tls: failed to verify certificate: x509: certificate is valid for 10.96.0.1, kube.internal, not 10.1.2.3`, "error trying to reach service: server unreachable (certificate is not valid for this address)"},
		{"3b certificate name, no URL", "P", `error trying to reach service: x509: certificate is valid for 10.96.0.1, kube.internal, not 10.1.2.3`, "error trying to reach service: server unreachable (certificate is not valid for this address)"},
		{"4 no such host", "P", `log store: dial tcp: lookup loki.monitoring.svc on 10.96.0.10:53: no such host`, "log store: server unreachable (no such host)"},
		{"5 reset", "P", `prometheus request failed: read tcp 10.0.0.5:40000->10.1.2.3:9090: read: connection reset by peer`, "prometheus request failed: server unreachable (connection reset by peer)"},
		{"6 dial timeout", "P", `error dialing backend: dial tcp 10.0.1.5:10250: i/o timeout`, "error dialing backend: " + upstreamTimedOut},
		{"7 proxy error", "P", `error dialing backend: proxy error from 127.0.0.1:6443 while dialing 10.0.1.5:10250, code 502: 502 Bad Gateway`, "error dialing backend: server unreachable (bad gateway)"},
		{"8 webhook", "P", `failed calling webhook "validate.kyverno.svc-fail": failed to call webhook: Post "https://kyverno-svc.kyverno.svc:443/validate?timeout=10s": dial tcp 10.96.3.4:443: connect: connection refused`, `failed calling webhook "validate.kyverno.svc-fail": failed to call webhook: ` + reasonRefused},
		{"9 CIDR", "P", `NetworkPolicy "x" is invalid: spec.ingress[0].from[0].ipBlock.cidr: Invalid value: "10.0.0.1/24": must be a valid CIDR value, (e.g. 10.9.8.0/24 or 2001:db8::/64)`, `NetworkPolicy "x" is invalid: spec.ingress[0].from[0].ipBlock.cidr: Invalid value: "10.0.0.1/24": must be a valid CIDR value, (e.g. 10.9.8.0/24 or 2001:db8::/64)`},
		{"10 clusterIP", "P", `Service "web" is invalid: spec.clusterIPs: Invalid value: ["10.96.0.10"]: failed to allocate IP 10.96.0.10: provided IP is already allocated`, `Service "web" is invalid: spec.clusterIPs: Invalid value: ["10.96.0.10"]: failed to allocate IP 10.96.0.10: provided IP is already allocated`},
		{"11 range", "P", `Service "web" is invalid: spec.clusterIPs: Invalid value: ["10.1.1.1"]: failed to allocate IP 10.1.1.1: the provided IP is not in the valid range. The range of valid IPs is 10.96.0.0/12`, `Service "web" is invalid: spec.clusterIPs: Invalid value: ["10.1.1.1"]: failed to allocate IP 10.1.1.1: the provided IP is not in the valid range. The range of valid IPs is 10.96.0.0/12`},
		{"12 except", "P", `NetworkPolicy "x" is invalid: spec.ingress[0].from[0].ipBlock.except[0]: Invalid value: "10.0.0.1/24": must be a strict subset of cidr`, `NetworkPolicy "x" is invalid: spec.ingress[0].from[0].ipBlock.except[0]: Invalid value: "10.0.0.1/24": must be a strict subset of cidr`},
		{"13 node name", "P", `nodes "ip-10-0-1-5.ap-northeast-2.compute.internal" not found`, `nodes "ip-10-0-1-5.ap-northeast-2.compute.internal" not found`},
		{"14 failed to lookup", "P", `failed to lookup the table`, `failed to lookup the table`},
		{"15 pgx", "P", pgxFailure, reasonRefused},
		{"16 grpc", "A", `rpc error: code = Unavailable desc = connection error: desc = \"transport: Error while dialing: dial tcp 10.1.2.3:10901: connect: connection refused\"`, `rpc error: code = Unavailable desc = connection error: desc = \"transport: Error while dialing: ` + reasonRefused},
		{"17 escaped URL", "A", `{"error":"Post \"http://prometheus-0.monitoring.svc.cluster.local:9090/api/v1/read\": EOF"}`, `{"error":"server unreachable (connection closed)`},
		{"18 unhealthy", "A", `unhealthy instances: 10.1.2.3:9095,10.1.2.4:9095`, `unhealthy instances: <address>,<address>`},
		{"19 label value", "A", `duplicate series for the match group {instance=\"10.1.2.3:9100\"}`, `duplicate series for the match group {instance=\"<address>\"}`},
		{"19b label value", "A", `many-to-many matching: {instance="10.1.2.3:9100"}`, `many-to-many matching: {instance="<address>"}`},
		{"20 query", "A", `1:12: parse error: unexpected identifier "x" |= ip("10.0.0.0/8") limit: 5000`, `1:12: parse error: unexpected identifier "x" |= ip("10.0.0.0/8") limit: 5000`},
		{"21 doc link", "A", `See https://grafana.com/docs/mimir/latest/ for upstream http://loki-read:3100/loki/api/v1/query answered 500`, `See https://grafana.com/docs/mimir/latest/ for upstream <address> answered 500`},
		{"21b model name", "A", `model qwen2.5:72b is not loaded`, `model qwen2.5:72b is not loaded`},
	}
	for _, tc := range cases {
		var got string
		if tc.fn == "P" {
			got = Public(errors.New(tc.in))
		} else {
			got = Answer(tc.in)
		}
		if got != tc.want {
			t.Errorf("%s: got %q, want %q", tc.name, got, tc.want)
		}
		var again string
		if tc.fn == "P" {
			again = Public(errors.New(got))
		} else {
			again = Answer(got)
		}
		if again != got {
			t.Errorf("%s: a second pass changed %q into %q", tc.name, got, again)
		}
		for _, secret := range []string{"10.1.2.3", "10.0.1.5", "10.96.3.4", "thanos.corp", "token=abc", "kubeast database", "monitoring.svc"} {
			if tc.fn == "P" && strings.Contains(tc.in, "Get \"") || strings.Contains(tc.in, "dial ") {
				if strings.Contains(got, secret) {
					t.Errorf("%s: %q names %s", tc.name, got, secret)
				}
			}
		}
	}
}

type capture struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (c *capture) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.buf.Write(p)
}

func captureLog(t *testing.T) *capture {
	t.Helper()
	c := &capture{}
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(c, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })
	return c
}

// Rows 22 and 23: the log keeps the raw text without its query string or any secret, and says what the caller read; a
// text that was not changed is not copied to the log.
func TestLogKeepsTheRawTextWithoutSecretsAndNamesWhatWasShown(t *testing.T) {
	c := captureLog(t)
	in := `Get "https://thanos.corp.example.com/api/v1/query?query=up&token=abc": tls: failed to verify certificate: x509: certificate signed by unknown authority`
	Public(errors.New(in))
	out := c.buf.String()
	if strings.Contains(out, "token=abc") || strings.Contains(out, "query=up") {
		t.Errorf("the log keeps the query string: %s", out)
	}
	if !strings.Contains(out, "thanos.corp.example.com") {
		t.Errorf("the log lost the host: %s", out)
	}
	if !strings.Contains(out, `shown="server unreachable (certificate signed by unknown authority)"`) {
		t.Errorf("the log does not say what was shown: %s", out)
	}
	Answer(`upstream http://loki-read:3100/x?token=abc answered 500`)
	if strings.Count(c.buf.String(), "upstream call failed") != 2 || strings.Contains(c.buf.String(), "token=abc") {
		t.Errorf("Answer did not log, or logged a query string: %s", c.buf.String())
	}

	quiet := captureLog(t)
	Public(errors.New(`Secret "db" is invalid: data[password]: Invalid value: "s3cr3t": must be base64`))
	Answer(`nothing to hide here: Invalid value: "s3cr3t"`)
	if quiet.buf.Len() != 0 {
		t.Errorf("a text that did not change reached the log: %s", quiet.buf.String())
	}
}

func TestLoggedCutsCredentialsAndLength(t *testing.T) {
	got := Logged(`Get "https://user:hunter2@host.internal/x?y=1": EOF Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789`)
	if strings.Contains(got, "hunter2") || strings.Contains(got, "y=1") || strings.Contains(got, "abcdefghijklmnopqrstuvwxyz") {
		t.Errorf("Logged kept a secret: %q", got)
	}
	if got := Logged(strings.Repeat("é", 3000)); len(got) > maxLogged+len("…") {
		t.Errorf("Logged is %d bytes", len(got))
	}
}

func TestWithAddressKeepsTheAddressButNotTheQuery(t *testing.T) {
	got := WithAddress(errors.New(`Get "http://10.1.2.3:9090/api?token=abc": dial tcp 10.1.2.3:9090: connect: connection refused`))
	if !strings.Contains(got, "10.1.2.3:9090") || strings.Contains(got, "token=abc") {
		t.Errorf("got %q", got)
	}
	if WithAddress(nil) != "" {
		t.Error("WithAddress(nil) is not empty")
	}
}

// A very long text or one of many lines reads in time linear in its size: Go's regexp has no backtracking, and the
// test checks that twice the text costs about twice the time.
func TestAddressRulesStayLinearOnLongTexts(t *testing.T) {
	build := func(n int) string {
		var b strings.Builder
		for i := 0; i < n; i++ {
			b.WriteString("Get \"http://a.b/c: dial tcp 1.2.3.4:5: x 10.1.2.3:9095, a.b.c.d.e.f:80 http://x\n")
		}
		return b.String()
	}
	timeOf := func(s string) time.Duration {
		start := time.Now()
		Answer(s)
		Public(errors.New(s))
		return time.Since(start)
	}
	small, large := build(5000), build(20000)
	timeOf(small)
	ts, tl := timeOf(small), timeOf(large)
	if tl > 10*ts+500*time.Millisecond {
		t.Errorf("4x the text took %v against %v", tl, ts)
	}
	if tl > 10*time.Second {
		t.Errorf("a long text took %v", tl)
	}
}

// What a failed call is worded as when its reason is one of the less common ones: the reason stays, no name or address of
// the call does (DESIGN-ERR-ADDR 7-1, review points 6, 7, 8 and 10).
func TestMoreReasonsAndTextsAreWordedWithoutAnAddress(t *testing.T) {
	cases := []struct {
		name, fn, in, want string
	}{
		{"no endpoints", "P", `failed calling webhook "x": failed to call webhook: Post "https://kyverno-svc.kyverno.svc:443/validate?timeout=10s": no endpoints available for service "kyverno-svc"`, `failed calling webhook "x": failed to call webhook: server unreachable (no endpoints available for the service)`},
		{"service not found", "P", `failed calling webhook "x": failed to call webhook: Post "https://k.ns.svc:443/v": service "k" not found`, `failed calling webhook "x": failed to call webhook: server unreachable (service not found)`},
		{"credentials", "P", `Get "https://10.1.2.3:6443/version": getting credentials: exec: executable aws failed with exit code 255`, `server unreachable (credentials could not be obtained)`},
		{"canceled", "P", `Get "https://10.1.2.3:6443/version": context canceled`, `server unreachable (request canceled)`},
		{"malformed", "P", `Get "http://10.1.2.3:9090/x": net/http: HTTP/1.x transport connection broken: malformed HTTP response "\x15\x03"`, `server unreachable (malformed HTTP response)`},
		{"readfrom", "P", `copy: readfrom tcp 10.0.0.5:40000->10.1.2.3:9090: write: broken pipe`, `copy: server unreachable (connection closed)`},
		{"readfrom answer", "A", `readfrom tcp 10.0.0.5:40000->10.1.2.3:9090: splice: x`, `server unreachable`},
		{"file position", "A", `rule at rules.yaml:120 and main.go:120 failed`, `rule at rules.yaml:120 and main.go:120 failed`},
		{"version", "A", `agent version 1.2.3.4 and app@1.2.3.4`, `agent version 1.2.3.4 and app@1.2.3.4`},
		{"bare ip", "A", `peer 1.2.3.4 refused`, `peer <address> refused`},
		{"image", "A", `pull repo.example.com:5000/team/app:1 failed`, `pull repo.example.com:5000/team/app:1 failed`},
		{"registry by ip", "A", `pull 10.1.2.3:5000/app:1 failed`, `pull <address>/app:1 failed`},
		{"label values", "A", `addr="10.1.2.3:9095" url="http://querier.internal:3200/x"`, `addr="<address>" url="<address>"`},
		{"ipv6", "A", `peer 2001:db8::1, fe80::1 and ::1 at 12:30:45`, `peer <address>, <address> and <address> at 12:30:45`},
		{"kept url loses its query", "A", `see https://example.com/docs?token=abc for help`, `see https://example.com/docs?… for help`},
	}
	for _, tc := range cases {
		var got, again string
		if tc.fn == "P" {
			got = Public(errors.New(tc.in))
			again = Public(errors.New(got))
		} else {
			got = Answer(tc.in)
			again = Answer(got)
		}
		if got != tc.want {
			t.Errorf("%s: got %q, want %q", tc.name, got, tc.want)
		}
		if again != got {
			t.Errorf("%s: a second pass changed %q into %q", tc.name, got, again)
		}
	}
}

// The log's shown field is cut of query strings, secrets and length like its err field.
func TestLogShownFieldKeepsNoSecret(t *testing.T) {
	c := captureLog(t)
	Answer(`upstream answered 500: Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789 password=hunter2 http://10.1.2.3:9090/q?token=abc`)
	out := c.buf.String()
	for _, secret := range []string{"abcdefghijklmnopqrstuvwxyz", "hunter2", "token=abc"} {
		if strings.Contains(out, secret) {
			t.Errorf("the log keeps %q: %s", secret, out)
		}
	}
	if !strings.Contains(out, "shown=") {
		t.Errorf("no shown field: %s", out)
	}
}

func TestHiddenAndPublicWithLogWhatTheyAreGiven(t *testing.T) {
	c := captureLog(t)
	if got := Hidden(`Put "http://127.0.0.1:1/rec/x.cast?x-id=PutObject": dial tcp 127.0.0.1:1: connect: connection refused`); got != "server unreachable (connection refused)" {
		t.Errorf("Hidden: %q", got)
	}
	if c.buf.Len() != 0 {
		t.Errorf("Hidden logged: %s", c.buf.String())
	}
	PublicWith(errors.New(`dial tcp 10.1.2.3:80: connect: connection refused`), "drain_id", "d1", "node", "n1")
	if out := c.buf.String(); !strings.Contains(out, "drain_id=d1") || !strings.Contains(out, "node=n1") {
		t.Errorf("the log line lacks the attrs: %s", out)
	}
}
