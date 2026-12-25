package profiles

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	pkgcluster "github.com/junginho0901/kubeast/services/pkg/cluster"
)

// The bytes of every request to the store and of every answer and error that comes of it are held in testdata/wire.
var updateWire = flag.Bool("update-wire", false, "rewrite testdata/wire")

const wireType = "process_cpu:cpu:nanoseconds:cpu:nanoseconds"

var (
	wireStart = time.UnixMilli(1_800_000_000_123)
	wireEnd   = wireStart.Add(time.Hour)
)

// wireAnswer is what the fake store does with one request: status 0 is 200, abort drops the connection, short declares
// a longer body than it sends, stall answers only when the client has gone.
type wireAnswer struct {
	status              int
	body                string
	abort, short, stall bool
}

type wire struct {
	t     *testing.T
	store *Store
	url   string

	mu     sync.Mutex
	answer func(r *http.Request, body string) wireAnswer
	log    strings.Builder
}

func newWire(t *testing.T, mod func(*Config)) *wire {
	t.Helper()
	w := &wire{t: t}
	srv := httptest.NewServer(http.HandlerFunc(w.serve))
	t.Cleanup(srv.Close)
	w.url = srv.URL
	cfg := Config{
		Enabled: true, URL: srv.URL + "/pyro", AuthHeader: "Bearer fixed-token", Tenant: "tenant-1",
		ClusterLabel: "cluster", NamespaceLabel: "namespace", ServiceLabel: "service_name",
		Clusters: map[string]string{"c1": "prod-1"}, DefaultRange: time.Hour, MaxRange: 24 * time.Hour,
		MaxNodes: 2048, Timeout: 15 * time.Second, PerUserPerMinute: 20,
	}
	if mod != nil {
		mod(&cfg)
	}
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	w.store = s
	return w
}

func (w *wire) serve(rw http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	w.mu.Lock()
	fmt.Fprintf(&w.log, "> %s %s %s\n> query: %s\n", r.Method, r.URL.EscapedPath(), r.Proto, r.URL.RawQuery)
	names := make([]string, 0, len(r.Header))
	for k := range r.Header {
		names = append(names, k)
	}
	slices.Sort(names)
	for _, k := range names {
		fmt.Fprintf(&w.log, "> %s: %q\n", k, r.Header[k])
	}
	fmt.Fprintf(&w.log, "> body(%d): %s\n", r.ContentLength, body)
	answer := w.answer
	w.mu.Unlock()
	a := answer(r, string(body))
	switch {
	case a.abort:
		panic(http.ErrAbortHandler)
	case a.stall:
		select {
		case <-r.Context().Done():
		case <-time.After(10 * time.Second):
		}
		return
	case a.short:
		rw.Header().Set("Content-Length", strconv.Itoa(len(a.body)+10))
		_, _ = rw.Write([]byte(a.body))
		return
	}
	if a.status != 0 {
		rw.WriteHeader(a.status)
	}
	_, _ = rw.Write([]byte(a.body))
}

// read runs one read of the store and logs its requests, its answer as JSON and its error.
func (w *wire) read(name string, answer func(r *http.Request, body string) wireAnswer, call func() (interface{}, error)) {
	w.t.Helper()
	w.mu.Lock()
	w.answer = answer
	fmt.Fprintf(&w.log, "=== %s\n", name)
	w.mu.Unlock()
	res, err := call()
	out, merr := json.Marshal(res)
	if merr != nil {
		w.t.Fatal(merr)
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	fmt.Fprintf(&w.log, "< answer: %s\n", out)
	if err == nil {
		w.log.WriteString("< error: none\n")
		return
	}
	var is []string
	for _, e := range []error{ErrNotConfigured, ErrInvalidRequest, ErrTimeout, ErrNotServed, ErrNamesUnreadable, ErrSeriesShape} {
		if errors.Is(err, e) {
			is = append(is, e.Error())
		}
	}
	var se *StoreError
	if errors.As(err, &se) {
		is = append(is, fmt.Sprintf("StoreError status=%d body=%q", se.Status, se.Body))
	}
	fmt.Fprintf(&w.log, "< error: %q\n< error is: %q\n", strings.ReplaceAll(err.Error(), w.url, "<store>"), is)
}

func (w *wire) compare(file string) {
	w.t.Helper()
	w.mu.Lock()
	got := w.log.String()
	w.mu.Unlock()
	path := filepath.Join("testdata", "wire", file)
	if *updateWire {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			w.t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(got), 0o644); err != nil {
			w.t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		w.t.Fatal(err)
	}
	if got == string(want) {
		return
	}
	g, x := strings.Split(got, "\n"), strings.Split(string(want), "\n")
	for i := 0; i < len(g) || i < len(x); i++ {
		if i >= len(g) || i >= len(x) || g[i] != x[i] {
			w.t.Fatalf("%s differs at line %d:\n got %.600q\nwant %.600q", path, i+1, lineAt(g, i), lineAt(x, i))
		}
	}
}

func lineAt(l []string, i int) string {
	if i < len(l) {
		return l[i]
	}
	return "<end>"
}

func fixed(a wireAnswer) func(*http.Request, string) wireAnswer {
	return func(*http.Request, string) wireAnswer { return a }
}

// wireSeries is a SelectSeries answer of n series split by pod, one with no pod label when n is small.
func wireSeries(n int) string {
	in := wireStart.Add(30 * time.Minute).UnixMilli()
	var b []string
	for i := 0; i < n; i++ {
		b = append(b, fmt.Sprintf(`{"labels":[{"name":"pod","value":"p%02d"}],"points":[{"timestamp":"%d","value":%d},{"timestamp":"%d","value":999},{"value":"1"}]}`, i, in, n-i, wireStart.UnixMilli()))
	}
	if n < MaxSeriesValues {
		b = append(b, `{"labels":[],"points":[{"value":7}]}`)
	}
	return `{"series":[` + strings.Join(b, ",") + `]}`
}

func wireStoreAnswers(r *http.Request, body string) wireAnswer {
	switch p := r.URL.Path; {
	case strings.HasSuffix(p, "/ProfileTypes"):
		return wireAnswer{body: `{"profileTypes":[{"ID":"memory:alloc:bytes:space:bytes","name":"memory","sampleType":"alloc","sampleUnit":"bytes"},{"ID":"` + wireType + `","name":"process_cpu"}]}`}
	case strings.HasSuffix(p, "/LabelNames"):
		return wireAnswer{body: `{"names":["pod","namespace","<a&b>"]}`}
	case strings.HasSuffix(p, "/LabelValues"):
		return wireAnswer{body: `{"names":["b","a"]}`}
	case strings.HasSuffix(p, "/SelectSeries"):
		return wireAnswer{body: wireSeries(3)}
	case strings.HasSuffix(p, "/pyroscope/render"):
		if r.URL.Query().Get("from") == strconv.FormatInt(wireStart.Unix(), 10) {
			return wireAnswer{body: flameJSON}
		}
		return wireAnswer{body: flameEarlier}
	}
	return wireAnswer{body: "ready"}
}

var wireFilter = Filter{Type: wireType, Service: "api <&>", Pod: "api-1", Labels: map[string]string{"zone": "z|1", "arch": "amd64 (v3)"}}

func (w *wire) everyRead(sc Scope) {
	ctx, s, ans := context.Background(), w.store, wireStoreAnswers
	w.read("types", ans, func() (interface{}, error) { return s.Types(ctx, sc, wireStart, wireEnd) })
	labels := func(label string) func() (interface{}, error) {
		return func() (interface{}, error) {
			names, cut, err := s.Labels(ctx, sc, label, wireStart, wireEnd)
			return map[string]interface{}{"names": names, "cut": cut}, err
		}
	}
	w.read("label names", ans, labels(""))
	w.read("label values", ans, labels("pod"))
	w.read("ready", ans, func() (interface{}, error) { return nil, s.Ready(ctx, sc.Cluster) })
	w.read("top", ans, func() (interface{}, error) { return s.Top(ctx, sc, wireFilter, wireStart, wireEnd, 2) })
	w.read("top compared", ans, func() (interface{}, error) {
		return s.TopCompared(ctx, sc, wireFilter, wireStart, wireEnd, 10, 24*time.Hour)
	})
	w.read("render", ans, func() (interface{}, error) { return s.Render(ctx, sc, wireFilter, wireStart, wireEnd) })
	series := func() (interface{}, error) { return s.Series(ctx, sc, wireFilter, "pod", wireStart, wireEnd) }
	w.read("series", ans, series)
	w.read("series cut, read twice", func(r *http.Request, body string) wireAnswer {
		if strings.Contains(body, `"groupBy":[]`) {
			return wireAnswer{body: `{"series":[{"points":[{"value":2000}]}]}`}
		}
		return wireAnswer{body: wireSeries(MaxSeriesValues + 1)}
	}, series)
}

func TestWireOfEveryReadInEachScope(t *testing.T) {
	for file, sc := range map[string]Scope{
		"scope-all.golden":            {Cluster: "c1"},
		"scope-one-namespace.golden":  {Cluster: "c1", Namespace: `shop.v2"\`},
		"scope-two-namespaces.golden": {Cluster: "c1", Namespaces: []string{`web+(a|b).*`, `api.[x]\"$`}},
	} {
		t.Run(file, func(t *testing.T) {
			w := newWire(t, nil)
			w.everyRead(sc)
			w.compare(file)
		})
	}
}

// A store with no credentials of its own and a cluster with its own label names.
func TestWireWithoutCredentialsAndWithAClustersLabelNames(t *testing.T) {
	w := newWire(t, func(c *Config) { c.AuthHeader, c.Tenant = "", "" })
	w.store.Names = func(context.Context, string) *pkgcluster.ProfileNames {
		return &pkgcluster.ProfileNames{Cluster: "k8s_cluster", Namespace: "k8s_ns", Service: "app"}
	}
	w.everyRead(Scope{Cluster: "c1", Namespaces: []string{"a", "b"}})
	w.compare("cluster-label-names.golden")
}

func TestWireOfFailedReads(t *testing.T) {
	ctx := context.Background()
	w := newWire(t, nil)
	s, sc := w.store, Scope{Cluster: "c1", Namespace: "shop"}
	reads := []struct {
		name string
		call func() (interface{}, error)
	}{
		{"types", func() (interface{}, error) { return s.Types(ctx, sc, wireStart, wireEnd) }},
		{"label names", func() (interface{}, error) {
			names, cut, err := s.Labels(ctx, sc, "", wireStart, wireEnd)
			return map[string]interface{}{"names": names, "cut": cut}, err
		}},
		{"label values", func() (interface{}, error) {
			names, cut, err := s.Labels(ctx, sc, "pod", wireStart, wireEnd)
			return map[string]interface{}{"names": names, "cut": cut}, err
		}},
		{"ready", func() (interface{}, error) { return nil, s.Ready(ctx, "c1") }},
		{"top", func() (interface{}, error) { return s.Top(ctx, sc, wireFilter, wireStart, wireEnd, 2) }},
		{"top compared", func() (interface{}, error) {
			return s.TopCompared(ctx, sc, wireFilter, wireStart, wireEnd, 2, time.Hour)
		}},
		{"render", func() (interface{}, error) { return s.Render(ctx, sc, wireFilter, wireStart, wireEnd) }},
		{"series", func() (interface{}, error) { return s.Series(ctx, sc, wireFilter, "pod", wireStart, wireEnd) }},
	}
	for _, a := range []struct {
		name   string
		answer wireAnswer
	}{
		{"400", wireAnswer{status: 400, body: "  bad selector at 10.1.2.3:4040 " + strings.Repeat("x", 400)}},
		{"500 empty", wireAnswer{status: 500}},
		{"201", wireAnswer{status: 201, body: "{}"}},
		{"404", wireAnswer{status: 404, body: "no such route"}},
		{"not JSON", wireAnswer{body: "<html></html>"}},
		{"empty object", wireAnswer{body: "{}"}},
		{"dropped connection", wireAnswer{abort: true}},
		{"short body", wireAnswer{short: true, body: "{"}},
	} {
		for _, r := range reads {
			w.read(r.name+", "+a.name, fixed(a.answer), r.call)
		}
	}
	top, series := reads[4].call, reads[7].call
	w.read("top, larger than the limit", fixed(wireAnswer{body: strings.Repeat(" ", maxBody+1)}), top)
	w.read("top, a level not whole", fixed(wireAnswer{body: `{"flamebearer":{"names":["a"],"levels":[[0,1,1]]}}`}), top)
	w.read("top, a name not listed", fixed(wireAnswer{body: `{"flamebearer":{"names":["a"],"levels":[[0,1,1,5]]}}`}), top)
	w.read("top compared, the earlier read fails", func(r *http.Request, _ string) wireAnswer {
		if r.URL.Query().Get("from") == strconv.FormatInt(wireStart.Unix(), 10) {
			return wireAnswer{body: flameJSON}
		}
		return wireAnswer{status: 500, body: "boom"}
	}, reads[5].call)
	for _, c := range []struct {
		name   string
		second wireAnswer
	}{
		{"404", wireAnswer{status: 404}},
		{"500", wireAnswer{status: 500, body: "boom"}},
		{"another shape", wireAnswer{body: `{"other":1}`}},
		{"less than the values", wireAnswer{body: `{}`}},
	} {
		w.read("series cut, second read "+c.name, func(_ *http.Request, body string) wireAnswer {
			if strings.Contains(body, `"groupBy":[]`) {
				return c.second
			}
			return wireAnswer{body: wireSeries(MaxSeriesValues + 1)}
		}, series)
	}
	for _, c := range []struct {
		name   string
		values wireAnswer
	}{
		{"answered", wireAnswer{body: `{"names":["b","a"]}`}},
		{"500", wireAnswer{status: 500, body: "boom"}},
	} {
		w.read("series not served, label values "+c.name, func(r *http.Request, _ string) wireAnswer {
			if strings.HasSuffix(r.URL.Path, "/LabelValues") {
				return c.values
			}
			return wireAnswer{status: 404}
		}, series)
	}
	w.compare("failed-reads.golden")
}

func TestWireOfAStoreThatDoesNotAnswerInTime(t *testing.T) {
	ctx := context.Background()
	w := newWire(t, func(c *Config) { c.Timeout = 2 * time.Second })
	w.read("types", fixed(wireAnswer{stall: true}), func() (interface{}, error) {
		return w.store.Types(ctx, Scope{Cluster: "c1"}, wireStart, wireEnd)
	})
	w.compare("timeout.golden")
}

func TestWireOfRefusedReads(t *testing.T) {
	ctx := context.Background()
	w := newWire(t, nil)
	s, sc := w.store, Scope{Cluster: "c1"}
	none := fixed(wireAnswer{status: 500, body: "the store was read"})
	for _, c := range []struct {
		name string
		call func() (interface{}, error)
	}{
		{"types, no store", func() (interface{}, error) { return s.Types(ctx, Scope{Cluster: "other"}, wireStart, wireEnd) }},
		{"ready, no store", func() (interface{}, error) { return nil, s.Ready(ctx, "other") }},
		{"labels, bad label", func() (interface{}, error) {
			names, _, err := s.Labels(ctx, sc, `a"b`, wireStart, wireEnd)
			return names, err
		}},
		{"top, bad type", func() (interface{}, error) { return s.Top(ctx, sc, Filter{Type: "bad type"}, wireStart, wireEnd, 2) }},
		{"top, bad service", func() (interface{}, error) {
			return s.Top(ctx, sc, Filter{Type: wireType, Service: `x"}`}, wireStart, wireEnd, 2)
		}},
		{"render, scope label matched", func() (interface{}, error) {
			return s.Render(ctx, sc, Filter{Type: wireType, Labels: map[string]string{"cluster": "other"}}, wireStart, wireEnd)
		}},
		{"series, bad by", func() (interface{}, error) { return s.Series(ctx, sc, wireFilter, `a"b`, wireStart, wireEnd) }},
		{"series, bad type", func() (interface{}, error) { return s.Series(ctx, sc, Filter{Type: "a b"}, "pod", wireStart, wireEnd) }},
		{"series, bad pod", func() (interface{}, error) {
			return s.Series(ctx, sc, Filter{Type: wireType, Pod: `a\`}, "pod", wireStart, wireEnd)
		}},
	} {
		w.read(c.name, none, c.call)
	}
	s.NamesUnreadable = func(context.Context, string) bool { return true }
	w.read("types, settings unreadable", none, func() (interface{}, error) { return s.Types(ctx, sc, wireStart, wireEnd) })
	w.compare("refused-reads.golden")
}
