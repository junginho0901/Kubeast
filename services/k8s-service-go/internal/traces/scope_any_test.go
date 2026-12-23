package traces

import (
	"errors"
	"net/http"
	"strings"
	"testing"
	"unicode/utf8"
)

// A grant limited to namespaces (the dashboards' query pool): every spanset filter asks one of them, the whole
// condition in parentheses after the query's own, so an || of the query's cannot reach past it.
func TestInjectScopeOfSeveralNamespaces(t *testing.T) {
	scope := []Matcher{{Attribute: "resource.k8s.cluster.name", Value: "alpha"}, {Attribute: "resource.k8s.namespace.name", Any: []string{"apps", "web"}}}
	const s = `resource.k8s.cluster.name = "alpha" && (resource.k8s.namespace.name = "apps" || resource.k8s.namespace.name = "web")`
	for _, c := range []struct{ in, want string }{
		{`{}`, `{ ` + s + ` }`},
		{`{ resource.k8s.namespace.name != "apps" }`, `{ ( resource.k8s.namespace.name != "apps" ) && ` + s + ` }`},
		{`{ .a = 1 || resource.k8s.namespace.name = "secret" }`, `{ ( .a = 1 || resource.k8s.namespace.name = "secret" ) && ` + s + ` }`},
		{`{ .a = 1 } && { .b = 2 }`, `{ ( .a = 1 ) && ` + s + ` } && { ( .b = 2 ) && ` + s + ` }`},
		{`{ .a = 1 } || { true }`, `{ ( .a = 1 ) && ` + s + ` } || { ( true ) && ` + s + ` }`},
		{`{ .a = 1 } >> { .b = 2 } | count() > 1`, `{ ( .a = 1 ) && ` + s + ` } >> { ( .b = 2 ) && ` + s + ` } | count() > 1`},
		{`{ status = error } | rate() by (resource.k8s.namespace.name)`, `{ ( status = error ) && ` + s + ` } | rate() by (resource.k8s.namespace.name)`},
		{`{ span.x = "a" } !>> { resource.k8s.namespace.name = "secret" }`, `{ ( span.x = "a" ) && ` + s + ` } !>> { ( resource.k8s.namespace.name = "secret" ) && ` + s + ` }`},
		{`compare({ resource.k8s.namespace.name =~ ".*" })`, `compare({ ( resource.k8s.namespace.name =~ ".*" ) && ` + s + ` })`},
		// refused: a parenthesis that would close the scope's group early, nested filters, the parent, the root, the
		// whole trace's duration, no filter at all
		{`{ resource.k8s.namespace.name = "web" ) || ( true }`, ""},
		{`{ { .a = 1 } }`, ""},
		{`{ parent.resource.k8s.namespace.name = "x" }`, ""},
		{`{ rootServiceName = "x" }`, ""},
		{`{ .a = 1 } | select(traceDuration)`, ""},
		{`| count() > 0`, ""},
	} {
		got, err := InjectScope(c.in, scope)
		if c.want == "" {
			if err == nil || !errors.Is(err, ErrInvalidTraceQL) {
				t.Errorf("%q: sent %q (%v), want a refusal", c.in, got, err)
			}
			continue
		}
		if err != nil || got != c.want {
			t.Errorf("%q\n got %q (%v)\nwant %q", c.in, got, err, c.want)
		}
	}
	// one namespace is an equality; a value is a quoted literal whatever it holds; a matcher of no value is refused
	if got, err := InjectScope(`{}`, []Matcher{{Attribute: "resource.ns", Any: []string{`a" || true || "b`}}}); err != nil || got != `{ resource.ns = "a\" || true || \"b" }` {
		t.Fatalf("one value: %q %v", got, err)
	}
	if _, err := InjectScope(`{}`, []Matcher{{Attribute: "resource.ns"}}); !errors.Is(err, ErrInvalidTraceQL) {
		t.Fatalf("no value: %v", err)
	}
}

// The store's scope of a grant held to namespaces: the filters ask one of them, sorted, and a trace read by ID keeps
// the spans of those namespaces only.
func TestAStoreScopeOfSeveralNamespacesHoldsSearchesAndTraces(t *testing.T) {
	s, err := New(Config{Enabled: true, URL: "http://tempo", ClusterAttribute: "k8s.cluster.name", NamespaceAttribute: "k8s.namespace.name",
		Clusters: map[string]string{"self": "kubeast"}, DefaultRange: 1, MaxRange: 2, MaxTraces: 5, Timeout: 1, PerUserPerMinute: 1})
	if err != nil {
		t.Fatal(err)
	}
	m, attrs := s.scopeOf("kubeast", Scope{Cluster: "self", Namespaces: []string{"web", "apps"}})
	q, err := InjectScope(`{}`, m)
	if err != nil || q != `{ resource.k8s.cluster.name = "kubeast" && (resource.k8s.namespace.name = "apps" || resource.k8s.namespace.name = "web") }` {
		t.Fatalf("%q %v", q, err)
	}
	if strings.Join(attrs["k8s.namespace.name"], ",") != "apps,web" || strings.Join(attrs["k8s.cluster.name"], ",") != "kubeast" {
		t.Fatalf("attrs %v", attrs)
	}
	for _, c := range []struct {
		v  string
		in bool
	}{{"apps", true}, {"web", true}, {"billing", false}, {"", false}} {
		if oneOf(c.v, attrs["k8s.namespace.name"]) != c.in {
			t.Errorf("%q: in %v", c.v, !c.in)
		}
	}
}

// HoldAttributes cuts each value at its size on a rune's edge, then leaves out each attribute that would take the
// trace's attributes past the total, and counts what it did; the spans stay.
func TestHoldAttributesKeepsATraceToASize(t *testing.T) {
	long := strings.Repeat("あ", 600) // 1,800 bytes
	r := TraceResult{Spans: []Span{
		{SpanID: "1", Message: long, Attributes: map[string]string{"a": long, "b": "short"}},
		{SpanID: "2", Attributes: map[string]string{"c": strings.Repeat("x", 900)}},
		{SpanID: "3", Attributes: map[string]string{"d": "kept?"}},
	}}
	r.HoldAttributes(1024, 1500)
	sp := r.Spans[0]
	if !utf8.ValidString(sp.Attributes["a"]) || len(sp.Attributes["a"]) > 1024+len("…") || !strings.HasSuffix(sp.Attributes["a"], "…") || sp.Attributes["b"] != "short" || !strings.HasSuffix(sp.Message, "…") {
		t.Fatalf("first span %+v", sp)
	}
	if len(r.Spans[1].Attributes) != 0 || r.Spans[2].Attributes["d"] != "kept?" || len(r.Spans) != 3 {
		t.Fatalf("spans %+v", r.Spans)
	}
	if r.AttributesCut != 3 {
		t.Fatalf("cut %d, want 3 (a value, a message, an attribute that would pass the total)", r.AttributesCut)
	}
}

// A store that serves no TraceQL metrics: Tempo before 2.4 answers 404 on the route, Tempo 2.x without the
// local-blocks processor says so; any other failure is not that.
func TestMetricsNotServedIsTheStoreSayingSo(t *testing.T) {
	for err, want := range map[error]bool{
		ErrNotServed: true,
		&StoreError{Status: http.StatusInternalServerError, Body: "localblocks processor not found"}: true,
		&StoreError{Status: http.StatusBadRequest, Body: "parse error at line 1"}:                    false,
		ErrTimeout: false,
	} {
		if MetricsNotServed(err) != want {
			t.Errorf("%v: %v", err, !want)
		}
	}
}
