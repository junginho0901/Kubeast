package traces

import (
	"context"
	"strings"
	"testing"
)

const attr = `resource.k8s.cluster.name`

func twoClusters(url string) Config {
	cfg := installConfig(url)
	cfg.Clusters = map[string]string{"a": "alpha", "b": "beta"}
	return cfg
}

// One store holding two clusters: each cluster's read carries its own value and never the other's, and a query that
// names the other cluster's value stays inside the reader's own.
func TestOneTempoStoreOfTwoClustersSendsEachItsOwnValue(t *testing.T) {
	srv, seen := recordingStore(t, func(string) string { return emptySearch })
	s, err := New(twoClusters(srv.URL))
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	for _, c := range []struct{ id, query, want string }{
		{"a", `{ resource.service.name = "basket-api" }`, `{ ( resource.service.name = "basket-api" ) && ` + attr + ` = "alpha" }`},
		{"b", `{ resource.service.name = "basket-api" }`, `{ ( resource.service.name = "basket-api" ) && ` + attr + ` = "beta" }`},
		{"a", `{ ` + attr + ` = "beta" }`, `{ ( ` + attr + ` = "beta" ) && ` + attr + ` = "alpha" }`},
		{"b", `{ ` + attr + ` = "alpha" }`, `{ ( ` + attr + ` = "alpha" ) && ` + attr + ` = "beta" }`},
		{"a", `{}`, `{ ` + attr + ` = "alpha" }`},
	} {
		before := len(*seen)
		if _, err := s.Search(ctx, Scope{Cluster: c.id}, c.query, winStart, winEnd, 5, 2); err != nil {
			t.Fatal(c.id, err)
		}
		if len(*seen) != before+1 {
			t.Fatalf("%s %s: %d requests", c.id, c.query, len(*seen)-before)
		}
		if got := (*seen)[before].query["q"][0]; got != c.want {
			t.Errorf("%s %s\n got %s\nwant %s", c.id, c.query, got, c.want)
		}
	}
	if got := s.ClusterIDs(ctx); strings.Join(got, ",") != "a,b" {
		t.Fatalf("cluster ids %v", got)
	}
}

// Two registered stores at one URL: each cluster still sends its own value, not the install's and not the other's.
func TestTwoClustersOfOneRegisteredStoreSendEachItsOwnValue(t *testing.T) {
	install, installSeen := recordingStore(t, func(string) string { return emptySearch })
	shared, sharedSeen := recordingStore(t, func(string) string { return emptySearch })
	s := ownStoreWith(t, installConfig(install.URL), map[string]*Place{
		"a": {Kind: BackendTempo, URL: shared.URL, Registered: true, ClusterValue: "alpha"},
		"b": {Kind: BackendTempo, URL: shared.URL, Registered: true, ClusterValue: "beta"},
	})
	ctx := context.Background()
	for _, id := range []string{"a", "b"} {
		if _, err := s.Search(ctx, Scope{Cluster: id}, `{ `+attr+` = "alpha" || `+attr+` = "beta" }`, winStart, winEnd, 5, 2); err != nil {
			t.Fatal(id, err)
		}
	}
	if len(*installSeen) != 0 || len(*sharedSeen) != 2 {
		t.Fatalf("install %d shared %d", len(*installSeen), len(*sharedSeen))
	}
	for i, want := range []string{"alpha", "beta"} {
		q := (*sharedSeen)[i].query["q"][0]
		if !strings.HasSuffix(q, ` && `+attr+` = "`+want+`" }`) || strings.Count(q, attr+` = "`+want+`"`) < 2 {
			t.Errorf("%s: %s", want, q)
		}
		other := map[string]string{"alpha": "beta", "beta": "alpha"}[want]
		if strings.HasSuffix(q, `"`+other+`" }`) {
			t.Errorf("%s ends with the other cluster's value: %s", want, q)
		}
	}
}

// A Jaeger store of two clusters: a cluster reads the traces whose spans carry its value (b's is the trace of the other
// cluster, a's is not) and none of the other's.
func TestOneJaegerStoreOfTwoClustersKeepsEachItsOwnTraces(t *testing.T) {
	f := newFakeJaeger(t, answering(recorded(t, "search_basket")))
	cfg := jaegerConfig()
	cfg.URL, cfg.AuthHeader = f.srv.URL+"/jaeger", "Bearer store"
	cfg.Clusters = map[string]string{"a": "demo", "b": "other-demo"}
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	const q = `{ resource.service.name = "basket-api" }`
	a, err := search(s, Scope{Cluster: "a"}, q, 20, 3)
	if err != nil || len(a.Traces) != 1 || a.Traces[0].TraceID == traceC {
		t.Fatalf("a: %+v %v", a.Traces, err)
	}
	b, err := search(s, Scope{Cluster: "b"}, q, 20, 3)
	if err != nil || len(b.Traces) != 1 || b.Traces[0].TraceID != traceC {
		t.Fatalf("b: %+v %v", b.Traces, err)
	}
	// a's query naming b's value finds nothing in a
	x, err := search(s, Scope{Cluster: "a"}, `{ resource.service.name = "basket-api" && `+attr+` = "other-demo" }`, 20, 3)
	if err != nil || len(x.Traces) != 0 {
		t.Fatalf("a asking for b: %+v %v", x.Traces, err)
	}
}
