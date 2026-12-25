package profiles

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// root(total 100, self 10) -> a(60, self 20) -> b(40, self 40) ; root -> c(30, self 30); a -> a recursion not used here
const flameJSON = `{"flamebearer":{"names":["total","a","b","c"],"levels":[[0,100,10,0],[0,60,20,1,0,30,30,3],[0,40,40,2]],"numTicks":100},"metadata":{"units":"samples"}}`

func newTestStore(t *testing.T, handler http.HandlerFunc) (*Store, *httptest.Server) {
	t.Helper()
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	cfg := LoadConfig()
	cfg.Enabled, cfg.URL, cfg.Clusters = true, srv.URL, map[string]string{"c1": "prod-1"}
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	return s, srv
}

func TestTopIsWorkedOutByCode(t *testing.T) {
	var query string
	s, _ := newTestStore(t, func(w http.ResponseWriter, r *http.Request) {
		query = r.URL.Query().Get("query")
		_, _ = w.Write([]byte(flameJSON))
	})
	res, err := s.Top(context.Background(), Scope{Cluster: "c1", Namespace: "shop"}, Filter{Type: "process_cpu:cpu:nanoseconds:cpu:nanoseconds", Service: "api"}, time.Now().Add(-time.Hour), time.Now(), 2)
	if err != nil {
		t.Fatal(err)
	}
	if res.Total != 100 || len(res.Functions) != 2 || res.More != 2 {
		t.Fatalf("got %+v", res)
	}
	if f := res.Functions[0]; f.Name != "b" || f.Self != 40 || f.Total != 40 || f.SelfPct != 40 {
		t.Fatalf("first %+v", f)
	}
	if f := res.Functions[1]; f.Name != "c" || f.Self != 30 {
		t.Fatalf("second %+v", f)
	}
	want := `process_cpu:cpu:nanoseconds:cpu:nanoseconds{cluster="prod-1",namespace="shop",service_name="api"}`
	if query != want {
		t.Fatalf("query %q want %q", query, want)
	}
}

func TestUnitsAreThoseOfTheTypeID(t *testing.T) {
	// flameJSON says "samples", as Pyroscope does for a CPU profile in nanoseconds
	s, _ := newTestStore(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(flameJSON)) })
	for id, want := range map[string]string{
		"process_cpu:cpu:nanoseconds:cpu:nanoseconds": "nanoseconds",
		"memory:inuse_space:bytes:space:bytes":        "bytes",
		"goroutine:goroutine:count:goroutine:count":   "samples",
		"plain": "samples",
	} {
		f := Filter{Type: id}
		top, err := s.Top(context.Background(), Scope{Cluster: "c1"}, f, time.Now().Add(-time.Hour), time.Now(), 2)
		if err != nil || top.Units != want {
			t.Errorf("top of %s: units %q (%v), want %q", id, top.Units, err, want)
		}
		flame, err := s.Render(context.Background(), Scope{Cluster: "c1"}, f, time.Now().Add(-time.Hour), time.Now())
		if err != nil || flame.Units != want {
			t.Errorf("flame of %s: units %q (%v), want %q", id, flame.Units, err, want)
		}
	}
}

func TestRecursionCountsItsTotalOnce(t *testing.T) {
	fb := flamebearer{Names: []string{"root", "f"}, Levels: [][]int64{{0, 10, 0, 0}, {0, 10, 4, 1}, {0, 6, 6, 1}}}
	funcs, _ := topOf(fb, 10)
	for _, f := range funcs {
		if f.Name == "f" && (f.Self != 10 || f.Total != 10) {
			t.Fatalf("f %+v", f)
		}
	}
}

func TestScopeSelectors(t *testing.T) {
	s, _ := newTestStore(t, nil)
	got, err := s.selector("v", Scope{Namespaces: []string{"b", "a"}}, Filter{Labels: map[string]string{"z": "1", "k": "2"}})
	if err != nil || got != `{cluster="v",namespace=~"a|b",k="2",z="1"}` {
		t.Fatalf("%q %v", got, err)
	}
	for _, f := range []Filter{
		{Labels: map[string]string{"cluster": "other"}},
		{Labels: map[string]string{"namespace": "other"}},
		{Labels: map[string]string{"service_name": "x"}},
		{Labels: map[string]string{`a="}`: "x"}},
		{Service: `x"} or {cluster="other`},
		{Pod: `a\`},
	} {
		if _, err := s.selector("v", Scope{}, f); !errors.Is(err, ErrInvalidRequest) {
			t.Fatalf("%+v was not refused: %v", f, err)
		}
	}
}

func TestNoStoreNoRead(t *testing.T) {
	s, _ := newTestStore(t, func(http.ResponseWriter, *http.Request) { t.Error("the store was read") })
	if s.Configured(context.Background(), "other") {
		t.Fatal("configured")
	}
	if _, err := s.Top(context.Background(), Scope{Cluster: "other"}, Filter{Type: "x"}, time.Now().Add(-time.Hour), time.Now(), 5); !errors.Is(err, ErrNotConfigured) {
		t.Fatal(err)
	}
	if _, err := s.Top(context.Background(), Scope{Cluster: "c1"}, Filter{Type: "bad type"}, time.Now().Add(-time.Hour), time.Now(), 5); !errors.Is(err, ErrInvalidRequest) {
		t.Fatal(err)
	}
}

func TestNamedSourceIsNeverSwapped(t *testing.T) {
	s, _ := newTestStore(t, nil)
	s.OwnStores = func(context.Context, string) []NamedPlace {
		return []NamedPlace{{Name: "mine", Default: true, Place: Place{Kind: KindPyroscope, URL: "http://127.0.0.1:1", ClusterValue: "x"}}}
	}
	if !s.Configured(WithSource(context.Background(), "install"), "c1") || !s.Configured(WithSource(context.Background(), "mine"), "c1") {
		t.Fatal("install and mine are stores of c1")
	}
	if s.Configured(WithSource(context.Background(), "nope"), "c1") {
		t.Fatal("a name the cluster has no store of fell to another store")
	}
	if got := s.Stores(context.Background(), "c1"); len(got) != 2 || got[0].Name != "mine" {
		t.Fatalf("%+v", got)
	}
}

func TestALabelListTheStoreHoldsMoreOfSaysSo(t *testing.T) {
	for n, want := range map[int]bool{maxListValues: false, maxListValues + 1: true} {
		names, _ := json.Marshal(make([]string, n))
		s, _ := newTestStore(t, func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte(`{"names":` + string(names) + `}`))
		})
		end := time.Now()
		got, cut, err := s.Labels(context.Background(), Scope{Cluster: "c1"}, "", end.Add(-time.Hour), end)
		if err != nil || cut != want || len(got) != maxListValues {
			t.Fatalf("%d names: %d listed, cut %v, %v", n, len(got), cut, err)
		}
	}
}

func TestLabelsAndTypes(t *testing.T) {
	var seen []string
	s, _ := newTestStore(t, func(w http.ResponseWriter, r *http.Request) {
		var in map[string]interface{}
		_ = json.NewDecoder(r.Body).Decode(&in)
		seen = append(seen, r.URL.Path+" "+r.Header.Get("Content-Type"))
		if m, ok := in["matchers"].([]interface{}); ok && (len(m) != 1 || !strings.Contains(m[0].(string), `cluster="prod-1"`)) {
			t.Errorf("matchers %v", m)
		}
		if strings.HasSuffix(r.URL.Path, "ProfileTypes") {
			_, _ = w.Write([]byte(`{"profileTypes":[{"ID":"b:x","name":"b"},{"ID":"a:x","name":"a"}]}`))
			return
		}
		_, _ = w.Write([]byte(`{"names":["pod","namespace"]}`))
	})
	end := time.Now()
	types, err := s.Types(context.Background(), Scope{Cluster: "c1"}, end.Add(-time.Hour), end)
	if err != nil || len(types) != 2 || types[0].ID != "a:x" {
		t.Fatalf("%v %v", types, err)
	}
	names, cut, err := s.Labels(context.Background(), Scope{Cluster: "c1"}, "", end.Add(-time.Hour), end)
	if err != nil || cut || names[0] != "namespace" {
		t.Fatalf("%v %v", names, err)
	}
	if _, _, err := s.Labels(context.Background(), Scope{Cluster: "c1"}, `a"b`, end.Add(-time.Hour), end); !errors.Is(err, ErrInvalidRequest) {
		t.Fatal(err)
	}
	if len(seen) != 2 {
		t.Fatal(seen)
	}
}

func TestStoreAnswersMapToErrors(t *testing.T) {
	status := http.StatusNotFound
	s, _ := newTestStore(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(status) })
	f := Filter{Type: "t:x"}
	end := time.Now()
	if _, err := s.Render(context.Background(), Scope{Cluster: "c1"}, f, end.Add(-time.Hour), end); !errors.Is(err, ErrNotServed) {
		t.Fatal(err)
	}
	status = 500
	var se *StoreError
	if _, err := s.Render(context.Background(), Scope{Cluster: "c1"}, f, end.Add(-time.Hour), end); !errors.As(err, &se) {
		t.Fatal(err)
	}
}

func TestRenderIsHeldTo256KiB(t *testing.T) {
	// 300 levels of one bar each with a long distinct name: far past the limit
	var names []string
	var levels [][]int64
	for i := 0; i < 300; i++ {
		names = append(names, strings.Repeat("f", 2000)+string(rune('a'+i%26))+strings.Repeat("g", i))
		levels = append(levels, []int64{0, 100, 1, int64(i)})
	}
	r := holdBytes(RenderResult{Type: "t", Names: names, Levels: levels}, AnswerBytes)
	b, _ := json.Marshal(r)
	if len(b) > AnswerBytes || !r.Cut || r.LevelsCut == 0 || len(r.Levels)+r.LevelsCut != 300 || len(r.Names) != len(r.Levels) {
		t.Fatalf("size %d cut %v %d levels %d names %d", len(b), r.Cut, r.LevelsCut, len(r.Levels), len(r.Names))
	}
	small := holdBytes(RenderResult{Names: []string{"a"}, Levels: [][]int64{{0, 1, 1, 0}}}, AnswerBytes)
	if small.Cut {
		t.Fatal("a small graph was cut")
	}
}

func TestBadLevelsAreRefused(t *testing.T) {
	for _, body := range []string{
		`{"flamebearer":{"names":["a"],"levels":[[0,1,1]]}}`,
		`{"flamebearer":{"names":["a"],"levels":[[0,1,1,5]]}}`,
		`not json`,
	} {
		if _, err := parseRender([]byte(body)); err == nil {
			t.Fatalf("%s was read", body)
		}
	}
}

func TestPerUserMinute(t *testing.T) {
	s, _ := newTestStore(t, nil)
	n := 0
	for s.Allow("u") {
		n++
		if n > 1000 {
			t.Fatal("no limit")
		}
	}
	if n != s.cfg.PerUserPerMinute || !s.Allow("v") {
		t.Fatalf("n=%d", n)
	}
}

func TestConfigValidate(t *testing.T) {
	ok := LoadConfig()
	ok.Enabled, ok.URL, ok.Clusters = true, "http://x", map[string]string{"c": "v"}
	if err := ok.Validate(); err != nil {
		t.Fatal(err)
	}
	for name, mut := range map[string]func(*Config){
		"url":      func(c *Config) { c.URL = "x" },
		"clusters": func(c *Config) { c.Clusters = nil },
		"labels":   func(c *Config) { c.NamespaceLabel = c.ClusterLabel },
		"range":    func(c *Config) { c.DefaultRange = 48 * time.Hour },
		"nodes":    func(c *Config) { c.MaxNodes = 1 },
		"limit":    func(c *Config) { c.PerUserPerMinute = 0 },
	} {
		c := ok
		mut(&c)
		if c.Validate() == nil {
			t.Errorf("%s was accepted", name)
		}
	}
	own := LoadConfig()
	own.Enabled = true
	if err := own.Validate(); err != nil {
		t.Fatalf("every cluster names its own store: %v", err)
	}
}
