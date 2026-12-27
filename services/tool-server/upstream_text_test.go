package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// What tool-server writes of a call that failed (to another service, to the cluster through kubectl, through its own
// kubectl proxy) says what failed and why, and names no server address; the data a command printed stays as it was.

func unreachableServices(t *testing.T) {
	t.Helper()
	k8s, auth, ai := k8sServiceURL, authServiceURL, aiServiceURL
	const closed = "http://127.0.0.1:1"
	k8sServiceURL, authServiceURL, aiServiceURL = closed, closed, closed
	t.Cleanup(func() { k8sServiceURL, authServiceURL, aiServiceURL = k8s, auth, ai })
}

func TestACallToAnotherServiceThatFailsNamesNoAddress(t *testing.T) {
	unreachableServices(t)
	ctx := context.Background()
	calls := map[string]func() error{
		"k8s-service read": func() error { _, _, err := k8sServiceGet(ctx, nil, "/pods", nil); return err },
		"k8s-service send": func() error {
			_, _, err := k8sServiceSend(ctx, nil, http.MethodPost, "/x", map[string]string{})
			return err
		},
		"auth-service read": func() error { _, _, _, err := authServiceRead(ctx, nil, "/x", nil); return err },
		"ai-service":        func() error { _, _, err := aiServiceDo(ctx, nil, http.MethodGet, "/x", nil); return err },
		"kubeconfig":        func() error { _, _, _, err := fetchClusterKubeconfig(ctx, "c1", nil); return err },
	}
	for name, call := range calls {
		err := call()
		if err == nil {
			t.Fatalf("%s: no error", name)
		}
		got := err.Error()
		if strings.Contains(got, "127.0.0.1") || strings.Contains(got, "dial") || !strings.Contains(got, "server unreachable (connection refused)") {
			t.Errorf("%s: %s", name, got)
		}
	}
}

func TestKubectlFailureHidesTheServerOfAFailedCallOnly(t *testing.T) {
	for _, c := range []struct{ name, stderr, want string }{
		{"the API server's report", `Error from server: Get "https://10.0.0.7:10250/containerLogs/a/b/c": dial tcp 10.0.0.7:10250: connect: connection refused`,
			"kubectl failed: Error from server: server unreachable (connection refused)"},
		{"cannot connect", "Unable to connect to the server: dial tcp 10.0.0.1:443: i/o timeout",
			"kubectl failed: Unable to connect to the server: server did not answer in time"},
		{"a command's own output", "curl: (7) Failed to connect to 10.1.2.3 port 8080: Connection refused",
			"kubectl failed: curl: (7) Failed to connect to 10.1.2.3 port 8080: Connection refused"},
		{"a log line before the report", "2026 dial tcp 10.1.2.3:5432: connect: connection refused\nError from server (BadRequest): container \"app\" in pod \"w\" is terminated",
			"kubectl failed: 2026 dial tcp 10.1.2.3:5432: connect: connection refused\nError from server (BadRequest): container \"app\" in pod \"w\" is terminated"},
		{"a log that broke in the middle (read by logFailure)", "error: read tcp 10.0.0.1:1->10.0.0.2:2: read: connection reset by peer",
			"kubectl failed: error: read tcp 10.0.0.1:1->10.0.0.2:2: read: connection reset by peer"},
		{"a kubernetes validation text", `Error from server (Invalid): ipBlock.cidr: Invalid value: "10.0.0.1/24": must be a valid CIDR value; failed to allocate IP 10.96.0.10: provided IP is already allocated`,
			`kubectl failed: Error from server (Invalid): ipBlock.cidr: Invalid value: "10.0.0.1/24": must be a valid CIDR value; failed to allocate IP 10.96.0.10: provided IP is already allocated`},
	} {
		if got := kubectlFailed(c.stderr).Error(); got != c.want {
			t.Errorf("%s:\n got %q\nwant %q", c.name, got, c.want)
		}
		again := kubectlFailed(strings.TrimPrefix(kubectlFailed(c.stderr).Error(), "kubectl failed: ")).Error()
		if again != c.want {
			t.Errorf("%s: a second pass changes it: %q", c.name, again)
		}
	}
}

func TestKubectlProxyErrorNamesNoClusterAddress(t *testing.T) {
	w := httptest.NewRecorder()
	proxyResponder{}.Error(w, httptest.NewRequest(http.MethodGet, "/", nil),
		&dialErr{`Get "https://10.1.2.3:6443/api/v1/pods": dial tcp 10.1.2.3:6443: connect: connection refused`})
	if w.Code != http.StatusBadGateway || w.Body.String() != "kubeast proxy: server unreachable (connection refused)\n" {
		t.Errorf("%d %q", w.Code, w.Body.String())
	}
}

type dialErr struct{ text string }

func (e *dialErr) Error() string { return e.text }

func TestAnotherServicesRefusalNamesNoAddress(t *testing.T) {
	json := []byte(`{"detail":"trace store: Get \"http://10.1.2.3:3200/api/search?q=x\": dial tcp 10.1.2.3:3200: connect: connection refused"}`)
	if got := detailOf(json); got != "trace store: server unreachable (connection refused)" {
		t.Errorf("json: %q", got)
	}
	if got := detailOf([]byte(`dial tcp 10.1.2.3:3200: i/o timeout`)); got != "server did not answer in time" {
		t.Errorf("text: %q", got)
	}
	const cidr = `NetworkPolicy ipBlock.cidr: Invalid value: "10.0.0.1/24": must be a valid CIDR value; clusterIP 10.96.0.10`
	if got := detailOf([]byte(`{"detail":` + `"` + strings.ReplaceAll(cidr, `"`, `\"`) + `"}`)); got != cidr {
		t.Errorf("a validation text changed: %q", got)
	}
	_, ok, err := featureFailure("traces", "alt", http.StatusBadGateway, json)
	if ok || err == nil || strings.Contains(err.Error(), "10.1.2.3") {
		t.Errorf("refusal: %v %v", ok, err)
	}
}

func TestAuditRowReadByTheAIHidesTheServerOfItsError(t *testing.T) {
	row := map[string]interface{}{
		"ID": float64(7), "Action": "k8s.pod.delete", "Result": "failure",
		"Error": `Delete "https://10.1.2.3:6443/api/v1/namespaces/a/pods/b": dial tcp 10.1.2.3:6443: connect: connection refused`,
		"After": `{"detail":"Get 10.1.2.3:9090"}`,
	}
	e := condenseAuditEntry(row, nil)
	if e["error"] != "server unreachable (connection refused)" {
		t.Errorf("error: %v", e["error"])
	}
	if !strings.Contains(e["after"].(string), "10.1.2.3:9090") {
		t.Errorf("the stored data is as it was: %v", e["after"])
	}
	if !strings.Contains(row["Error"].(string), "10.1.2.3:6443") {
		t.Error("the row itself was changed")
	}
}

// The login check of a tool call reaches the auth service; when that fails the caller reads fixed words, not the address
// or the user the check was made for (503 for a session that could not be checked, 401 for a token that could not be
// verified), the status as before.
func TestLoginCheckFailureNamesNoAddressOrUser(t *testing.T) {
	tokenVersion := fmt.Errorf("%w: token version unavailable: %w", auth.ErrSessionUnreadable,
		&url.Error{Op: "Get", URL: "http://127.0.0.1:1/internal/token-version/u1", Err: errors.New("dial tcp 127.0.0.1:1: connect: connection refused")})
	jwks := fmt.Errorf("invalid token: token is unverifiable: error while executing keyfunc: failed to fetch JWKS: %w",
		&url.Error{Op: "Get", URL: "http://127.0.0.1:1/jwks.json", Err: errors.New("dial tcp 127.0.0.1:1: connect: connection refused")})
	for _, c := range []struct {
		name   string
		err    error
		status int
	}{{"session check", tokenVersion, http.StatusServiceUnavailable}, {"signing keys", jwks, http.StatusUnauthorized}} {
		_, status, err := authorizeToolCall(fakeValidator{err: c.err}, hdr("t"), "k8s_get_resources", "alpha", nil)
		if status != c.status || err == nil {
			t.Fatalf("%s: status %d err %v", c.name, status, err)
		}
		for _, leak := range []string{"127.0.0.1", "u1", "token-version", "jwks.json"} {
			if strings.Contains(err.Error(), leak) {
				t.Errorf("%s: %q names %s", c.name, err, leak)
			}
		}
	}
	_, _, err := authorizeToolCall(fakeValidator{err: tokenVersion}, hdr("t"), "k8s_get_resources", "alpha", nil)
	if !errors.Is(err, auth.ErrSessionUnreadable) || err.Error() != "session could not be checked; try again" {
		t.Errorf("503 words: %v", err)
	}
	_, _, err = authorizeToolCall(fakeValidator{err: jwks}, hdr("t"), "k8s_get_resources", "alpha", nil)
	if err.Error() != "invalid token" {
		t.Errorf("401 words: %v", err)
	}
}

// What the AI reads of an audit row's after: a failure field's failed call is worded as the row's error is, and a value a
// person set (a cluster's address) is kept.
func TestAuditAfterHidesFailureTextsAndKeepsTheValuesAPersonSet(t *testing.T) {
	after := `{"api_server_url":"https://10.1.2.3:6443","error":"Get \"https://10.1.2.3:6443/version\": dial tcp 10.1.2.3:6443: connect: connection refused","steps":[{"reason":"Post \"http://10.9.9.9:8080/x\": dial tcp 10.9.9.9:8080: i/o timeout"}],"replicas":3}`
	for name, v := range map[string]interface{}{"as text": after, "decoded": func() interface{} { var m interface{}; _ = json.Unmarshal([]byte(after), &m); return m }()} {
		e := condenseAuditEntry(map[string]interface{}{"ID": float64(1), "Action": "admin.cluster.update", "After": v}, nil)
		got, _ := e["after"].(string)
		if name == "as text" { // a stored JSON text is carried as a JSON string
			var unquoted string
			_ = json.Unmarshal([]byte(got), &unquoted)
			got = unquoted
		}
		if !strings.Contains(got, "https://10.1.2.3:6443") || !strings.Contains(got, `"replicas":3`) {
			t.Errorf("%s: a value a person set changed: %s", name, got)
		}
		if strings.Contains(got, "version") || strings.Contains(got, "10.9.9.9") || !strings.Contains(got, "server unreachable (connection refused)") || !strings.Contains(got, "server did not answer in time") {
			t.Errorf("%s: a failure text kept its address: %s", name, got)
		}
	}
}
