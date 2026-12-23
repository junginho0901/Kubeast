package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

func errDetailOf(t *testing.T, w *httptest.ResponseRecorder) string {
	t.Helper()
	var body map[string]string
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("%s: %v", w.Body, err)
	}
	return body["detail"]
}

// metrics-server (or the Service in front of it) not answering is a 502 saying so, without where the API server went.
func TestMetricsServerNotAnsweringIsA502WithoutItsAddress(t *testing.T) {
	err := apierrors.NewServiceUnavailable(`error trying to reach service: dial tcp 10.1.2.3:443: connect: connection refused`)
	w := httptest.NewRecorder()
	(&Handler{}).handleMetricsError(w, err)
	got := errDetailOf(t, w)
	if w.Code != http.StatusBadGateway || strings.Contains(got, "10.1.2.3") || !strings.Contains(got, "server unreachable (connection refused)") {
		t.Fatalf("%d %q", w.Code, got)
	}
}

// What a command in a container, or the exec call to the API server, failed with is read by the person; an address the
// call went to is not.
func TestALogFileReadThatFailedOnTheWireNamesNoAddress(t *testing.T) {
	for name, err := range map[string]error{
		"a call that failed": &url.Error{Op: "Post", URL: "https://10.0.0.5:6443/api/v1/namespaces/app/pods/web/exec", Err: errors.New("dial tcp 10.0.0.5:6443: connect: connection refused")},
		"a bad request":      apierrors.NewBadRequest(`Get "https://10.0.0.5:10250/exec": dial tcp 10.0.0.5:10250: i/o timeout`),
	} {
		got := classifyCommandError(err, "")
		if strings.Contains(got.detail, "10.0.0.5") || strings.Contains(got.detail, "dial tcp") {
			t.Errorf("%s: %q", name, got.detail)
		}
	}
	if got := classifyCommandError(&url.Error{Op: "Post", URL: "https://10.0.0.5:6443/x", Err: errors.New("dial tcp 10.0.0.5:6443: connect: connection refused")}, ""); !strings.Contains(got.detail, "server unreachable (connection refused)") {
		t.Errorf("the reason is lost: %q", got.detail)
	}
}

// A drain reports each pod it could not evict in one text; an eviction that failed on the wire keeps its reason and not
// the address, and the pods after it stay in the text (the text is cut at the end of a failed call's line, so each is
// worded before they are joined).
func TestDrainBlockedPodsNameNoAddress(t *testing.T) {
	evictRetryInterval = time.Millisecond
	a, b := drainTestPod("a"), drainTestPod("b")
	cs := fake.NewSimpleClientset(&a, &b)
	cs.PrependReactor("create", "pods", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if action.GetSubresource() != "eviction" {
			return false, nil, nil
		}
		return true, nil, &url.Error{Op: "Post", URL: "https://10.0.0.5:6443/evict", Err: errors.New("dial tcp 10.0.0.5:6443: connect: connection refused")}
	})
	blocked := evictAll(context.Background(), cs, []corev1.Pod{a, b}, nil)
	all := strings.Join(blocked, "; ")
	if len(blocked) != 2 || strings.Contains(all, "10.0.0.5") || !strings.Contains(all, "app/a: server unreachable (connection refused)") || !strings.Contains(all, "app/b: server unreachable (connection refused)") {
		t.Fatalf("%q", all)
	}
}

// A store's status says where it is and why it failed to whoever registers clusters (without a query string or a
// credential, as the log has it); to anyone else it says neither, in the words of a failed call or of a store's answer.
func TestAStoreStatusMessageIsCutOfAddressesForAnyoneButTheRegistrar(t *testing.T) {
	status := func(msg string) map[string]interface{} {
		return map[string]interface{}{"available": false, "endpoint": "http://store.internal:9090", "message": msg}
	}
	registrar := auth.TokenPayload{Perms: auth.PermissionMatrix{"*": {auth.PermClustersUpdate}}}
	reader := auth.TokenPayload{Perms: auth.PermissionMatrix{"c": {"resource.*.read"}}}

	got := storeStatusFor(registrar, status(`Get "http://store.internal:9090/api/v1/query?query=up&token=abc123": dial tcp 10.1.2.3:9090: connect: connection refused`))
	if msg := got["message"].(string); strings.Contains(msg, "abc123") || !strings.Contains(msg, "store.internal:9090") || !strings.Contains(msg, "connection refused") {
		t.Errorf("registrar: %q", msg)
	}
	if got["endpoint"] != "http://store.internal:9090" {
		t.Errorf("registrar lost the endpoint: %v", got)
	}

	for in, want := range map[string]string{
		`Get "http://store.internal:9090/-/healthy": dial tcp 10.1.2.3:9090: connect: connection refused`: "server unreachable (connection refused)",
		`status 500: unhealthy instances: 10.1.2.3:9095,10.1.2.4:9095`:                                    "status 500: unhealthy instances: <address>,<address>",
	} {
		got := storeStatusFor(reader, status(in))
		msg := got["message"].(string)
		if _, ok := got["endpoint"]; ok || msg != want {
			t.Errorf("reader: %q -> %q (endpoint %v), want %q", in, msg, got["endpoint"], want)
		}
		if again := storeStatusFor(reader, status(msg))["message"]; again != msg {
			t.Errorf("a second pass changed %q to %q", msg, again)
		}
	}
}

// The row of a drain keeps the words a caller reads; the log line of the raw text names the drain and the node, so one
// can be found from the other.
func TestADrainsLogLineNamesTheDrainAndTheNode(t *testing.T) {
	var buf bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	defer slog.SetDefault(old)
	evictRetryInterval = time.Millisecond
	a := drainTestPod("a")
	cs := fake.NewSimpleClientset(&a)
	cs.PrependReactor("create", "pods", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if action.GetSubresource() != "eviction" {
			return false, nil, nil
		}
		return true, nil, &url.Error{Op: "Post", URL: "https://10.0.0.5:6443/evict", Err: errors.New("dial tcp 10.0.0.5:6443: connect: connection refused")}
	})
	evictAll(context.Background(), cs, []corev1.Pod{a}, nil, "drain_id", "d-123", "node", "ip-10-0-1-5")
	out := buf.String()
	if !strings.Contains(out, "drain_id=d-123") || !strings.Contains(out, "node=ip-10-0-1-5") || !strings.Contains(out, "10.0.0.5") {
		t.Errorf("the log line: %s", out)
	}
}
