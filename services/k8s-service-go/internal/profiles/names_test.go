package profiles

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"

	pkgcluster "github.com/junginho0901/kubeast/services/pkg/cluster"
)

func namedStore(t *testing.T, handler http.HandlerFunc, names *pkgcluster.ProfileNames) *Store {
	t.Helper()
	s, _ := newTestStore(t, handler)
	if names != nil {
		s.Names = func(context.Context, string) *pkgcluster.ProfileNames { return names }
	}
	return s
}

func TestNames_ProfileSelector(t *testing.T) {
	var query string
	s := namedStore(t, func(w http.ResponseWriter, r *http.Request) {
		query = r.URL.Query().Get("query")
		_, _ = w.Write([]byte(flameJSON))
	}, &pkgcluster.ProfileNames{Cluster: "k8s_cluster", Namespace: "ns", Service: "app"})
	_, err := s.Top(context.Background(), Scope{Cluster: "c1", Namespace: "shop"}, Filter{Type: "process_cpu:cpu:nanoseconds:cpu:nanoseconds", Service: "api"}, time.Now().Add(-time.Hour), time.Now(), 2)
	if err != nil {
		t.Fatal(err)
	}
	want := `process_cpu:cpu:nanoseconds:cpu:nanoseconds{k8s_cluster="prod-1",ns="shop",app="api"}`
	if query != want {
		t.Fatalf("query %q want %q", query, want)
	}
	// several namespaces and the label list read by the cluster's names too
	rd, _ := s.at(context.Background(), "c1")
	got, err := s.selectorOf(rd, Scope{Namespaces: []string{"b", "a"}}, Filter{Labels: map[string]string{"z": "1"}})
	if err != nil || got != `{k8s_cluster="prod-1",ns=~"a|b",z="1"}` {
		t.Fatalf("%q %v", got, err)
	}
	if got, _ := s.selectorOf(rd, Scope{Namespace: "shop"}, Filter{}); got != `{k8s_cluster="prod-1",ns="shop"}` {
		t.Fatalf("%q", got)
	}
}

// The labels a selector keeps for itself follow the cluster: its names cannot be matched as free labels, the install's
// can again.
func TestNames_ReservedLabelsFollowTheCluster(t *testing.T) {
	s := namedStore(t, nil, &pkgcluster.ProfileNames{Cluster: "k8s_cluster", Namespace: "ns", Service: "app"})
	rd, _ := s.at(context.Background(), "c1")
	for _, label := range []string{"k8s_cluster", "ns", "app", "pod"} {
		if _, err := s.selectorOf(rd, Scope{}, Filter{Labels: map[string]string{label: "x"}}); !errors.Is(err, ErrInvalidRequest) {
			t.Errorf("%s was matched: %v", label, err)
		}
	}
	for _, label := range []string{"cluster", "namespace", "service_name"} {
		if _, err := s.selectorOf(rd, Scope{}, Filter{Labels: map[string]string{label: "x"}}); err != nil {
			t.Errorf("%s is free for this cluster: %v", label, err)
		}
	}
}

// No names, names that are the install's, a hook that gives none and names that would make two labels one: the selector
// of before.
func TestNames_EmptySelectorIsTheBytesItWas(t *testing.T) {
	plain, _ := newTestStore(t, nil)
	f := Filter{Service: "api", Pod: "web-0", Labels: map[string]string{"k": "v"}}
	scope := Scope{Namespace: "shop"}
	want, err := plain.selector("prod-1", scope, f)
	if err != nil {
		t.Fatal(err)
	}
	for label, names := range map[string]*pkgcluster.ProfileNames{
		"none":        nil,
		"empty":       {},
		"the install": {Cluster: "cluster", Namespace: "namespace", Service: "service_name"},
		"a collision": {Cluster: "service_name"},
		"the pod":     {Namespace: "pod"},
	} {
		s := namedStore(t, nil, names)
		rd, err := s.at(context.Background(), "c1")
		if err != nil || rd.names != nil {
			t.Errorf("%s: names were taken: %v %v", label, rd.names, err)
		}
		if got, err := s.selectorOf(rd, scope, f); err != nil || got != want {
			t.Errorf("%s: %q %v, want %q", label, got, err, want)
		}
	}
}
