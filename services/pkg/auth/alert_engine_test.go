package auth

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"testing"
)

type sentRT struct{ sent *http.Request }

func (s *sentRT) RoundTrip(r *http.Request) (*http.Response, error) {
	s.sent = r
	return &http.Response{StatusCode: http.StatusOK}, nil
}

func TestAlertEngineTransport(t *testing.T) {
	t.Cleanup(func() { SetAlertEngineProcess(false) })
	engine := WithAlertEngine(context.Background(), "c")
	person := WithPayload(context.Background(), TokenPayload{UserID: "u", Perms: PermissionMatrix{"*": {"*"}}})
	const proxy = "/api/v1/namespaces/m/services/prometheus:9090/proxy/api/v1/query"
	send := func(ctx context.Context, serverPath, method, target string, edit func(*http.Request)) (*http.Request, error) {
		base := &sentRT{}
		req := httptest.NewRequest(method, "https://api"+target, nil).WithContext(ctx)
		if edit != nil {
			edit(req)
		}
		_, err := ImpersonationRoundTripperAt(base, "c", serverPath).RoundTrip(req)
		return base.sent, err
	}

	SetAlertEngineProcess(true)
	for _, ok := range []struct{ server, target string }{
		{"", proxy + "?query=up"},
		{"", "/api/v1/namespaces/m/services/https:prometheus:9090/proxy/-/healthy"},
		{"", "/api/v1/namespaces/m/services/p:9090/proxy/prometheus/api/v1/query"},
		{"", "/api/v1/namespaces/m/services/p:8481/proxy/select/0/prometheus/api/v1/query"},
		{"", "/api/v1/namespaces/m/services/p:8481/proxy/select/0/prometheus/-/healthy"},
		{"/k8s/clusters/c-1", "/k8s/clusters/c-1/api/v1/namespaces/m/services/p:80/proxy/api/v1/query"},
		{"", "/api/v1/events?fieldSelector=type%3DWarning"},
		{"", "/api/v1/namespaces/a/events"},
		{"/k8s/clusters/c-1", "/k8s/clusters/c-1/api/v1/events"},
	} {
		sent, err := send(engine, ok.server, http.MethodGet, ok.target, nil)
		if err != nil || sent == nil {
			t.Fatalf("%s: %v", ok.target, err)
		}
		if sent.Header.Get(HeaderImpersonateUser) != "kubeast:alert-engine" || !slices.Equal(sent.Header.Values(HeaderImpersonateGroup), []string{"kubeast:alert-engine"}) {
			t.Fatalf("%s went as %v", ok.target, sent.Header)
		}
	}
	for name, bad := range map[string]struct{ server, method, target string }{
		"post on the proxy":  {"", http.MethodPost, proxy},
		"delete":             {"", http.MethodDelete, proxy},
		"watch of events":    {"", http.MethodGet, "/api/v1/events?watch=true"},
		"one event":          {"", http.MethodGet, "/api/v1/namespaces/a/events/x"},
		"secrets":            {"", http.MethodGet, "/api/v1/secrets"},
		"pod logs":           {"", http.MethodGet, "/api/v1/namespaces/a/pods/p/log"},
		"pod proxy":          {"", http.MethodGet, "/api/v1/namespaces/a/pods/p/proxy/x"},
		"node proxy":         {"", http.MethodGet, "/api/v1/nodes/n/proxy/x"},
		"the service":        {"", http.MethodGet, "/api/v1/namespaces/a/services/s"},
		"out of the proxy":   {"", http.MethodGet, "/api/v1/namespaces/a/services/s/proxy/../../../secrets"},
		"an escaped path":    {"", http.MethodGet, "/api/v1/namespaces/a/services/s/proxy/%2e%2e%2fsecrets"},
		"version":            {"", http.MethodGet, "/version"},
		"other server path":  {"/k8s/clusters/c-1", http.MethodGet, "/api/v1/events"},
		"another apis group": {"", http.MethodGet, "/apis/events.k8s.io/v1/events"},
		"the proxy's root":   {"", http.MethodGet, "/api/v1/namespaces/a/services/s/proxy"},
		"the store's config": {"", http.MethodGet, "/api/v1/namespaces/a/services/s/proxy/api/v1/status/config"},
		"federation":         {"", http.MethodGet, "/api/v1/namespaces/a/services/s/proxy/federate"},
		"a range query":      {"", http.MethodGet, "/api/v1/namespaces/a/services/s/proxy/api/v1/query_range"},
		"another datasource": {"", http.MethodGet, "/api/v1/namespaces/a/services/s/proxy/api/datasources/proxy/1/x"},
		"an escaped slash":   {"", http.MethodGet, "/api/v1/namespaces/a/services/s/proxy/x%2fapi/v1/query"},
	} {
		if sent, err := send(engine, bad.server, bad.method, bad.target, nil); sent != nil || !errors.Is(err, ErrAlertEngineRequest) {
			t.Errorf("%s: sent %v, %v", name, sent != nil, err)
		}
	}
	for _, header := range []string{"Upgrade", "Connection"} {
		upgrade := func(r *http.Request) { r.Header.Set(header, "upgrade") }
		if sent, err := send(engine, "", http.MethodGet, proxy, upgrade); sent != nil || err == nil {
			t.Errorf("a request with %s was sent", header)
		}
	}
	// the identity is good for its own cluster alone, and for reading its pods' metrics
	if p, _ := FromContext(engine); !reflect.DeepEqual(p.Perms, PermissionMatrix{"c": {"resource.pod.read"}}) {
		t.Errorf("the engine holds %v", p.Perms)
	}

	// Nobody else goes out of the engine's process, but Kubeast's own reads of discovery.
	for name, ctx := range map[string]context.Context{
		"a person":        person,
		"a pinned person": WithPinnedPerson(context.Background(), TokenPayload{UserID: "u"}),
		"another cluster": WithAlertEngine(context.Background(), "other"),
	} {
		if sent, err := send(ctx, "", http.MethodGet, proxy, nil); sent != nil || !errors.Is(err, ErrNoPerson) {
			t.Errorf("%s: sent %v, %v", name, sent != nil, err)
		}
	}
	if sent, err := send(AsKubeast(context.Background()), "", http.MethodGet, "/version", nil); err != nil || sent.Header.Get(HeaderImpersonateUser) != "" {
		t.Errorf("Kubeast's own read: %v", err)
	}

	// Outside the engine's process its identity goes nowhere and people go as before.
	SetAlertEngineProcess(false)
	if sent, err := send(engine, "", http.MethodGet, proxy, nil); sent != nil || !errors.Is(err, ErrNoPerson) {
		t.Errorf("the engine from another process: sent %v, %v", sent != nil, err)
	}
	if sent, err := send(person, "", http.MethodDelete, "/api/v1/namespaces/a/pods/p", nil); err != nil || sent == nil {
		t.Errorf("a person elsewhere: %v", err)
	}
}
