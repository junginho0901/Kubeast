package handler

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// With two or more trace stores a read's answer says in a header which one it was read from.
func TestATraceReadSaysWhichStoreItRead(t *testing.T) {
	f, s := ownStoreFixture(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(`{"traces":[]}`)) })
	s.OwnStores = func(context.Context, string) []traces.NamedPlace {
		return []traces.NamedPlace{{Name: "tempo-b", Default: true, Place: traces.Place{Kind: traces.BackendTempo, URL: "http://127.0.0.1:1", Registered: true, ClusterValue: "b"}}}
	}
	for id, want := range map[string]string{"self": "tempo-b", "other": ""} { // two stores (the install's too), and one
		r := logSearchRequestAs(traceTarget("/api/v1/namespaces/shop/traces/search", `{ status = error }`)+"&since=30m", id, "shop", podReader)
		if got := f.serve(f.h.TraceSearchNamespace, r).Header().Get("X-Kubeast-Trace-Source"); got != want {
			t.Errorf("%s: %q, want %q", id, got, want)
		}
	}
}

// Where the default store was removed a read goes to the first store by name, and says so. A refused read read none.
func TestATraceReadNamesOnlyTheStoreItWentTo(t *testing.T) {
	f, s := ownStoreFixture(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(`{"traces":[]}`)) })
	at := func(name string, standing bool) traces.NamedPlace {
		return traces.NamedPlace{Name: name, Default: standing, Place: traces.Place{Kind: traces.BackendTempo, URL: s.Config().URL + "/" + name, Registered: true, ClusterValue: "b"}}
	}
	search := func(who auth.TokenPayload) (int, string) {
		w := f.serve(f.h.TraceSearchNamespace, logSearchRequestAs(traceTarget("/api/v1/namespaces/shop/traces/search", `{ status = error }`)+"&since=30m", "other", "shop", who))
		return w.Code, w.Header().Get(traceSourceHeader)
	}
	for _, c := range []struct {
		standing bool // tempo-c is the default
		read     string
	}{{false, "tempo-b"}, {true, "tempo-c"}} {
		s.OwnStores = func(context.Context, string) []traces.NamedPlace {
			return []traces.NamedPlace{at("tempo-c", c.standing), at("tempo-b", false)}
		}
		f.requests = nil
		if code, named := search(podReader); code != http.StatusOK || named != c.read || len(f.requests) == 0 || !strings.HasPrefix(f.requests[0].URL.Path, "/"+c.read+"/") {
			t.Errorf("default %v: %d %q, %d reads", c.standing, code, named, len(f.requests))
		}
		if code, named := search(auth.TokenPayload{UserID: "u2"}); code != http.StatusForbidden || named != "" {
			t.Errorf("default %v, refused: %d %q", c.standing, code, named)
		}
	}
}
