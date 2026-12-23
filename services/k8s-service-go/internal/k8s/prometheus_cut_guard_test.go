package k8s

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
)

// A cut read of an external store is refused to a caller without resource.pod.read before it asks the store, as promFetch
// does: the store answers Kubeast's own credentials, so the cluster's RBAC never says no.
func TestACutReadOfAnExternalStoreAnswersOnlyThoseHoldingTheReadPermission(t *testing.T) {
	src, asked := promStoreAt(t)
	s := &Service{promQ: newPromQueryCache(time.Minute), promCut: newPromCutCache(time.Minute)}
	const path = "/api/v1/query?query=up"
	reader := auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"c1": {"resource.*.read"}}}
	if a, _, err := s.promFetchCut(asCaller(reader), src, path, 200); err != nil || len(a.series) != 1 {
		t.Fatalf("reader: %v, %v", a, err)
	}
	// refused before the cache: the reader's answer is kept under the shared key by now
	unbound := auth.TokenPayload{UserID: "u2", Perms: auth.PermissionMatrix{"c1": {"menu.dashboard"}}}
	if a, _, err := s.promFetchCut(asCaller(unbound), src, path, 200); !apierrors.IsForbidden(err) || a != nil {
		t.Fatalf("no permission: %v, %v, want forbidden", a, err)
	}
	if asked.Load() != 1 {
		t.Fatalf("store asked %d times", asked.Load())
	}
}

// Through the API server's proxy the answer is what the caller's identity may read: a cut answer is kept under a key
// that carries it, so a person never gets what another's grant read.
func TestACutAnswerThroughTheProxyIsKeptPerIdentity(t *testing.T) {
	s, _ := proxyAPIServer(t, map[string]answer{promProxy + "/api/v1/query": {code: http.StatusOK, contentType: "application/json", body: promAnswer}})
	s.promCut = newPromCutCache(time.Minute)
	as := func(p auth.TokenPayload) context.Context { return auth.WithPayload(context.Background(), p) }
	reader := auth.TokenPayload{UserID: "u1", Email: "ops@example.com", Roles: map[string]string{"": "Read"}}
	scoped := auth.TokenPayload{UserID: "u3", Email: "shop@example.com", Roles: map[string]string{"": "Read"}, Namespaces: map[string][]string{"": {"shop"}}}
	for _, p := range []auth.TokenPayload{reader, scoped, reader} {
		if _, err := s.PrometheusInstantCut(as(p), "up", time.Time{}, false, 200); err != nil {
			t.Fatal(err)
		}
	}
	if n := len(s.promCut.m); n != 2 {
		t.Fatalf("%d answers kept for two identities, want 2: the namespace-limited caller shared the reader's", n)
	}
}
