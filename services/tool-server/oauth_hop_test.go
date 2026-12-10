package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A token made for an OAuth grant, forwarded to another service, goes with the internal token; any other credential
// goes out as before. The first characters are the marker of such a token.
const (
	hopMarkedAuth = "Bearer eyJLdWJlYXN0LVRva2VuLVVzZSI6Im9hdXRoIiwiYWxn.payload.signature"
	hopPlainAuth  = "Bearer eyJhbGciOiJSUzI1NiJ9.payload.signature"
	hopSecret     = "0123456789abcdef0123456789abcdef"
)

type hopSeen struct {
	mu    sync.Mutex
	token []string
}

func (s *hopSeen) add(r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.token = append(s.token, r.Header.Get("X-Internal-Token"))
}

func (s *hopSeen) last() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.token) == 0 {
		return "<no request>"
	}
	return s.token[len(s.token)-1]
}

func TestTheFourServiceCallsForwardTheInternalTokenWithAMarkedTokenOnly(t *testing.T) {
	seen := &hopSeen{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen.add(r)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	origK, origA, origI, origT := k8sServiceURL, authServiceURL, aiServiceURL, internalAPIToken
	k8sServiceURL, authServiceURL, aiServiceURL, internalAPIToken = srv.URL, srv.URL, srv.URL, hopSecret
	defer func() { k8sServiceURL, authServiceURL, aiServiceURL, internalAPIToken = origK, origA, origI, origT }()

	calls := map[string]func(http.Header){
		"k8s-service read": func(h http.Header) { _, _, _ = k8sServiceGet(context.Background(), h, "/x", nil) },
		"k8s-service send": func(h http.Header) { _, _, _ = k8sServicePost(context.Background(), h, "/x", nil, map[string]string{}) },
		"auth-service read": func(h http.Header) {
			_, _, _ = authServiceGetAt(context.Background(), h, "/api/v1/auth/x", nil)
		},
		"ai-service": func(h http.Header) { _, _, _ = aiServiceDo(context.Background(), h, http.MethodGet, "/x", nil) },
	}
	for name, call := range calls {
		call(http.Header{"Authorization": {hopMarkedAuth}})
		if got := seen.last(); got != hopSecret {
			t.Errorf("%s with a marked token sent X-Internal-Token %q, want the internal token", name, got)
		}
		call(http.Header{"Authorization": {hopPlainAuth}})
		if got := seen.last(); got != "" {
			t.Errorf("%s with another token sent X-Internal-Token %q, want none", name, got)
		}
	}
}

func TestTheServiceCallsDoNotFollowARedirectWithTheInternalToken(t *testing.T) {
	elsewhere := &hopSeen{}
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { elsewhere.add(r) }))
	defer other.Close()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL+"/landing", http.StatusFound)
	}))
	defer srv.Close()
	origK, origT := k8sServiceURL, internalAPIToken
	k8sServiceURL, internalAPIToken = srv.URL, hopSecret
	defer func() { k8sServiceURL, internalAPIToken = origK, origT }()

	status, _, _ := k8sServiceGet(context.Background(), http.Header{"Authorization": {hopMarkedAuth}}, "/x", nil)
	if status != http.StatusFound {
		t.Errorf("the redirect is the answer: status %d, want 302", status)
	}
	if got := elsewhere.last(); got != "<no request>" {
		t.Errorf("the host the redirect named got a request carrying X-Internal-Token %q", got)
	}
}

func TestAuthorizeToolCall_TakesAMarkedTokenOnlyWithTheInternalToken(t *testing.T) {
	v := fakeValidator{payload: auth.TokenPayload{Perms: auth.PermissionMatrix{"alpha": {"ai.tool.*", "resource.objects.read"}}}}
	call := func(authorization, internal string) int {
		h := http.Header{"Authorization": {authorization}}
		if internal != "" {
			h.Set("X-Internal-Token", internal)
		}
		_, status, _ := authorizeToolCall(v, h, "k8s_get_resources", "alpha", nil)
		return status
	}
	t.Setenv("INTERNAL_API_TOKEN", hopSecret)
	if got := call(hopMarkedAuth, ""); got != http.StatusUnauthorized {
		t.Errorf("marked token without the internal token: status %d, want 401", got)
	}
	if got := call(hopMarkedAuth, "wrong-"+hopSecret); got != http.StatusUnauthorized {
		t.Errorf("marked token with a wrong internal token: status %d, want 401", got)
	}
	if got := call(hopMarkedAuth, hopSecret); got != 0 {
		t.Errorf("marked token with the internal token: status %d, want it taken", got)
	}
	for _, internal := range []string{"", "wrong", hopSecret} {
		if got := call(hopPlainAuth, internal); got != 0 {
			t.Errorf("another token with internal token %q: status %d, want it taken as before", internal, got)
		}
	}
	t.Setenv("INTERNAL_API_TOKEN", "")
	if got := call(hopMarkedAuth, ""); got != http.StatusUnauthorized {
		t.Errorf("marked token with no secret set: status %d, want 401", got)
	}
}
