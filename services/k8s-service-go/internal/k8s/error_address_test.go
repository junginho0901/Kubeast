package k8s

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/rest"
	k8stesting "k8s.io/client-go/testing"
)

var refusedOnTheWire = &url.Error{Op: "Get", URL: "https://10.1.2.3:6443/api/v1/pods?limit=500", Err: errors.New("dial tcp 10.1.2.3:6443: connect: connection refused")}

// A store's failed answer is read by the person: the store's addresses are hidden before the text is cut, whatever the
// cut falls on, and the answer's other words stay.
func TestAStoreBodyInAMessageHidesTheStoresAddresses(t *testing.T) {
	body := []byte(`  unhealthy instances: 10.1.2.3:9095,10.1.2.4:9095 ` + strings.Repeat("x", 300))
	got := storeBody(body, 200)
	if strings.Contains(got, "10.1.2") || !strings.HasPrefix(got, "unhealthy instances: <address>,<address> ") || len(got) > 200 {
		t.Errorf("%q", got)
	}
	// an address that would have been cut in half by the limit is hidden whole
	edge := []byte(strings.Repeat("x", 195) + " 10.1.2.3:9095 y")
	if got := storeBody(edge, 200); strings.Contains(got, "10.1") {
		t.Errorf("%q", got)
	}
	if again := storeBody([]byte(got), 200); again != got {
		t.Errorf("a second pass changed %q to %q", got, again)
	}
	// the rule is what is said, not who says it: a label value is hidden as any address is, a documentation link stays
	if got := storeBody([]byte(`duplicate series {instance=\"10.1.2.3:9100\"}; see https://grafana.com/docs/mimir/`), 200); strings.Contains(got, "10.1.2.3:9100") || !strings.Contains(got, "https://grafana.com/docs/mimir/") {
		t.Errorf("%q", got)
	}
}

// A store's answer that client-go wrapped in the API server's error is the store's text: its addresses are hidden and
// the error still is what it was (errors.As finds the Status, so the status code of the caller's answer is unchanged).
// What the API server itself wrote stays as it is, a CIDR or a clusterIP in it being the message.
func TestAStoreAnswerInTheProxysErrorHidesAddressesAndKeepsTheError(t *testing.T) {
	inner := apierrors.NewGenericServerResponse(http.StatusInternalServerError, "get", schema.GroupResource{}, "", `shards unavailable: 10.1.2.3:9095, loki-read.monitoring.svc:3100`, 0, true)
	a := proxyAnswer{code: http.StatusInternalServerError, err: inner}
	err := promProxyError(&promServiceInfo{Namespace: "monitoring", Name: "prometheus", Port: 9090}, a)
	if strings.Contains(err.Error(), "10.1.2.3") || strings.Contains(err.Error(), "loki-read.monitoring.svc") || !strings.Contains(err.Error(), "shards unavailable") {
		t.Errorf("%q", err)
	}
	if !errors.Is(err, ErrPrometheusUpstream) {
		t.Errorf("a 5xx of the store is no longer an upstream error: %v", err)
	}
	var status apierrors.APIStatus
	// the last case of promProxyError keeps the error with %w
	other := proxyAnswer{code: http.StatusUnprocessableEntity, err: apierrors.NewGenericServerResponse(http.StatusUnprocessableEntity, "get", schema.GroupResource{}, "", `bad query at 10.1.2.3:9095`, 0, true)}
	err = promProxyError(&promServiceInfo{Namespace: "monitoring", Name: "prometheus", Port: 9090}, other)
	if strings.Contains(err.Error(), "10.1.2.3") || !errors.As(err, &status) || status.Status().Code != http.StatusUnprocessableEntity {
		t.Errorf("%q", err)
	}
	// the API server's own answer is not rewritten
	own := proxyAnswer{code: http.StatusUnprocessableEntity, cluster: true, err: apierrors.NewInvalid(schema.GroupKind{Kind: "NetworkPolicy"}, "p", nil)}
	if got := own.storeErr(); got != own.err {
		t.Errorf("the API server's own error was wrapped: %v", got)
	}
}

// Why the pods of a node could not be read is shown in the Node drawer: a failed call reads as one, without its address.
func TestTheNodeDrawerSaysWhyPodsCouldNotBeReadWithoutAnAddress(t *testing.T) {
	result := map[string]interface{}{}
	setAllocated(result, &corev1.Node{}, nil, refusedOnTheWire, nil)
	got, _ := result["allocated_error"].(string)
	if strings.Contains(got, "10.1.2.3") || got != "server unreachable (connection refused)" {
		t.Errorf("%q", got)
	}
}

// The same for why the volumes of a StorageClass could not be counted.
func TestTheStorageClassDrawerSaysWhyVolumesCouldNotBeCountedWithoutAnAddress(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/persistentvolumes"):
			panic(http.ErrAbortHandler)
		case strings.Contains(r.URL.Path, "/storageclasses/"):
			_, _ = w.Write([]byte(`{"kind":"StorageClass","apiVersion":"storage.k8s.io/v1","metadata":{"name":"fast"},"provisioner":"p"}`))
		default:
			_, _ = w.Write([]byte(`{"items":[]}`))
		}
	}))
	defer srv.Close()
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: cs})
	out, err := s.DescribeStorageClass(context.Background(), "fast")
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := out["usage_error"].(string); got == "" || strings.Contains(got, "127.0.0.1") {
		t.Errorf("%q", got)
	}
}

// A Role or ClusterRole the pod's RBAC read could not get is named in the answer's errors and in its own entry, each
// without the address of the server that did not answer.
func TestThePodRBACReadNamesNoAddressForARoleItCouldNotGet(t *testing.T) {
	cs := fake.NewSimpleClientset()
	cs.PrependReactor("get", "roles", func(k8stesting.Action) (bool, runtime.Object, error) { return true, nil, refusedOnTheWire })
	cs.PrependReactor("get", "clusterroles", func(k8stesting.Action) (bool, runtime.Object, error) { return true, nil, refusedOnTheWire })
	r := &podRBACRead{ctx: context.Background(), client: cs, roles: map[string]map[string]interface{}{}}
	for _, ref := range []rbacv1.RoleRef{{Kind: "Role", Name: "r"}, {Kind: "ClusterRole", Name: "c"}} {
		read := r.role(ref, "app")
		if msg, _ := read["error"].(string); strings.Contains(msg, "10.1.2.3") || msg != "server unreachable (connection refused)" {
			t.Errorf("%s: %q", ref.Kind, msg)
		}
	}
	if joined := strings.Join(r.errors, "; "); strings.Contains(joined, "10.1.2.3") || !strings.Contains(joined, "get role r: server unreachable") || !strings.Contains(joined, "get cluster role c: server unreachable") {
		t.Errorf("%q", joined)
	}
}

// A call that got no answer at all (code 0: a dial, a timeout, a handshake) is no store's text: its words stay, since the
// status of what the caller is told is read from them (isClusterUnreachable in the handler).
func TestACallWithNoAnswerKeepsItsWordsForTheStatus(t *testing.T) {
	info := &promServiceInfo{Namespace: "monitoring", Name: "prometheus", Port: 9090}
	for _, words := range []string{
		"dial tcp 10.1.2.3:9090: connect: connection refused",
		"lookup prometheus.monitoring.svc on 10.96.0.10:53: no such host",
		"dial tcp 10.1.2.3:9090: i/o timeout",
		"context deadline exceeded",
		"net/http: TLS handshake timeout",
	} {
		got := promProxyError(info, proxyAnswer{err: errors.New(words)})
		if got == nil || !strings.Contains(got.Error(), words) {
			t.Errorf("%q: the words are gone from %v", words, got)
		}
	}
}
