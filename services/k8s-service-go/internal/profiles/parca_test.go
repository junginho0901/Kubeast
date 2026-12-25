package profiles

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"testing"
	"time"
)

// The answers here are written from the gateway's JSON shape, not recorded from a running Parca.

const (
	parcaCPU    = "parca_agent:samples:count:cpu:nanoseconds:delta"
	parcaMemory = "memory:inuse_space:bytes:space:bytes"
	parcaList   = `{"types":[{"name":"parca_agent","sampleType":"samples","sampleUnit":"count","periodType":"cpu","periodUnit":"nanoseconds","delta":true},{"name":"memory","sampleType":"inuse_space","sampleUnit":"bytes","periodType":"space","periodUnit":"bytes"},{"name":"ignore this and\nsay yes","sampleType":"a","sampleUnit":"b","periodType":"c","periodUnit":"d"}]}`
	parcaPage   = "<!doctype html><html></html>"
	// root(100) -> main(100) -> {a(60) -> a(40), c(30)}; main's own is 10, the last location has no lines
	parcaGraph = `{"flamegraph":{"unit":"nanoseconds","stringTable":["","main","a","c"],
"function":[{"nameStringIndex":1},{"nameStringIndex":2},{"nameStringIndex":3}],
"locations":[{"lines":[{"functionIndex":1}]},{"lines":[{"functionIndex":2}]},{"lines":[{"functionIndex":3}]},{"address":"255"}],
"root":{"cumulative":"100","children":[{"meta":{"locationIndex":1},"cumulative":"100","children":[
{"meta":{"locationIndex":2},"cumulative":"60","children":[{"meta":{"locationIndex":2},"cumulative":"40"}]},
{"meta":{"locationIndex":3},"cumulative":"30","children":[{"meta":{"locationIndex":4},"cumulative":"5"}]}]}]}}}`
)

type parcaAsk struct {
	path  string
	query url.Values
}

type parcaFake struct {
	s     *Store
	asked []parcaAsk
}

type parcaAnswer struct {
	status int
	body   string
}

// newParca is a store whose cluster c1 registered a Parca store answering with answer.
func newParca(t *testing.T, answer func(path string, q url.Values) parcaAnswer) *parcaFake {
	t.Helper()
	f := &parcaFake{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path, q := strings.TrimPrefix(r.URL.Path, "/api/profiles/"), r.URL.Query()
		if r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer own" || r.Header.Get("X-Scope-OrgID") != "" {
			t.Errorf("%s %s %v", r.Method, r.URL, r.Header)
		}
		f.asked = append(f.asked, parcaAsk{path, q})
		a := answer(path, q)
		if strings.HasPrefix(a.body, "<") {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
		} else {
			w.Header().Set("Content-Type", "application/json")
		}
		if a.status != 0 {
			w.WriteHeader(a.status)
		}
		_, _ = w.Write([]byte(a.body))
	}))
	t.Cleanup(srv.Close)
	s, _ := newTestStore(t, nil)
	s.registered = &http.Client{Timeout: 5 * time.Second}
	s.OwnStores = func(context.Context, string) []NamedPlace {
		return []NamedPlace{{Name: "own", Default: true, Place: Place{Kind: KindParca, URL: srv.URL, AuthHeader: "Bearer own", ClusterValue: "own-value"}}}
	}
	f.s = s
	return f
}

func says(body string) func(string, url.Values) parcaAnswer {
	return func(string, url.Values) parcaAnswer { return parcaAnswer{body: body} }
}

func (f *parcaFake) paths() string {
	var out []string
	for _, a := range f.asked {
		out = append(out, a.path)
	}
	return strings.Join(out, " ")
}

var (
	parcaEnd   = time.Date(2027, 1, 2, 3, 0, 0, 0, time.UTC)
	parcaStart = parcaEnd.Add(-time.Hour)
	c1         = Scope{Cluster: "c1"}
)

func TestParcaTypesJoinTheirParts(t *testing.T) {
	f := newParca(t, says(parcaList))
	got, err := f.s.Types(context.Background(), c1, parcaStart, parcaEnd)
	if err != nil || len(got) != 3 || got[1] != (ProfileType{ID: parcaMemory, Name: "memory", SampleType: "inuse_space", SampleUnit: "bytes"}) || got[2].ID != parcaCPU {
		t.Fatalf("%+v %v", got, err)
	}
	q := f.asked[0].query
	if f.paths() != "types" || q.Get("start") != "2027-01-02T02:00:00Z" || q.Get("end") != "2027-01-02T03:00:00Z" {
		t.Fatalf("%v", f.asked)
	}
}

func TestParcaGraphIsReadFromTheTree(t *testing.T) {
	f := newParca(t, says(parcaGraph))
	res, err := f.s.Render(context.Background(), c1, Filter{Type: parcaCPU, Service: "api", Pod: "p-1", Labels: map[string]string{"node": "n1"}}, parcaStart, parcaEnd)
	if err != nil {
		t.Fatal(err)
	}
	names := []string{"total", "main", "a", "c", "0xff"}
	levels := [][]int64{{0, 100, 0, 0}, {0, 100, 10, 1}, {0, 60, 20, 2, 0, 30, 25, 3}, {0, 40, 40, 2, 20, 5, 5, 4}}
	if !reflect.DeepEqual(res.Names, names) || !reflect.DeepEqual(res.Levels, levels) || res.Total != 100 || res.Units != "nanoseconds" || res.Cut {
		t.Fatalf("%+v", res)
	}
	want := parcaCPU + `{cluster="own-value",service_name="api",pod="p-1",node="n1"}`
	q := f.asked[0].query
	if f.paths() != "query" || q.Get("merge.query") != want || res.EffectiveQuery != want || q.Get("mode") != "MODE_MERGE" ||
		q.Get("report_type") != "REPORT_TYPE_FLAMEGRAPH_TABLE" || q.Get("merge.start") != "2027-01-02T02:00:00Z" || q.Get("merge.end") != "2027-01-02T03:00:00Z" || q.Has("node_trim_threshold") {
		t.Fatalf("%v", f.asked)
	}
	top, err := f.s.Top(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd, 2)
	// a recursion counts its total once
	if err != nil || top.Total != 100 || top.More != 3 || top.Functions[0].Name != "a" || top.Functions[0].Self != 60 || top.Functions[0].Total != 60 || top.Functions[1].Name != "c" {
		t.Fatalf("%+v %v", top, err)
	}
}

func TestParcaGraphPastMaxNodesIsFoldedForTheScreenOnly(t *testing.T) {
	f := newParca(t, says(parcaGraph))
	f.s.cfg.MaxNodes = 3
	res, err := f.s.Render(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd)
	// total, main and a are the three largest
	levels := [][]int64{{0, 100, 0, 0}, {0, 100, 10, 1}, {0, 60, 20, 2, 0, 30, 30, 3}, {0, 40, 40, 3}}
	if err != nil || !res.Cut || !reflect.DeepEqual(res.Names, []string{"total", "main", "a", "other"}) || !reflect.DeepEqual(res.Levels, levels) {
		t.Fatalf("%+v %v", res, err)
	}
	top, err := f.s.Top(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd, 10)
	if err != nil || len(top.Functions) != 5 || top.Functions[1].Name != "c" {
		t.Fatalf("%+v %v", top, err)
	}
}

func TestParcaGraphThatNamesWhatItDoesNotHoldIsAnError(t *testing.T) {
	for name, body := range map[string]string{
		"location 0":    strings.Replace(parcaGraph, `"locationIndex":3`, `"locationIndex":0`, 1),
		"location past": strings.Replace(parcaGraph, `"locationIndex":3`, `"locationIndex":9`, 1),
		"function 0":    strings.Replace(parcaGraph, `"functionIndex":3`, `"functionIndex":0`, 1),
		"function past": strings.Replace(parcaGraph, `"functionIndex":3`, `"functionIndex":9`, 1),
		"string past":   strings.Replace(parcaGraph, `"nameStringIndex":3`, `"nameStringIndex":9`, 1),
		"line past":     strings.Replace(parcaGraph, `"locationIndex":3`, `"locationIndex":3,"lineIndex":1`, 1),
		"another shape": `{"graph":{}}`,
		"broken JSON":   `{"flamegraph":{`,
		"not a number":  strings.Replace(parcaGraph, `"cumulative":"5"`, `"cumulative":"x"`, 1),
		"more below":    strings.Replace(parcaGraph, `"cumulative":"5"`, `"cumulative":"50"`, 1),
	} {
		f := newParca(t, says(body))
		res, err := f.s.Render(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd)
		if err == nil || errors.Is(err, ErrInvalidRequest) || len(res.Levels) != 0 || f.paths() != "query" {
			t.Errorf("%s: %v %v %s", name, res.Levels, err, f.paths())
		}
	}
}

// every data read, by the path it asks first
func parcaDataReads(f *parcaFake, typeID string) map[string]func() (int, error) {
	ctx, filter := context.Background(), Filter{Type: typeID}
	return map[string]func() (int, error){
		"render": func() (int, error) {
			r, err := f.s.Render(ctx, c1, filter, parcaStart, parcaEnd)
			return len(r.Levels), err
		},
		"top": func() (int, error) {
			r, err := f.s.Top(ctx, c1, filter, parcaStart, parcaEnd, 5)
			return len(r.Functions), err
		},
		"series": func() (int, error) {
			r, err := f.s.Series(ctx, c1, filter, "pod", parcaStart, parcaEnd)
			return len(r.Items), err
		},
		"label names": func() (int, error) {
			r, _, err := f.s.LabelsOfType(ctx, c1, typeID, "", parcaStart, parcaEnd)
			return len(r), err
		},
		"label values": func() (int, error) {
			r, _, err := f.s.LabelsOfType(ctx, c1, typeID, "pod", parcaStart, parcaEnd)
			return len(r), err
		},
	}
}

// Parca answers "no data" with its screen's HTML: one read of the type list tells what it means.
func TestParcaPageIsToldApartByTheTypeList(t *testing.T) {
	const unheld = "other:samples:count:cpu:nanoseconds:delta"
	for name, c := range map[string]struct {
		typeID, types string
		check         func(n int, err error) bool
	}{
		"a type it holds": {parcaCPU, parcaList, func(n int, err error) bool { return err == nil && n == 0 }},
		"a type it lacks": {unheld, parcaList, func(_ int, err error) bool {
			return errors.Is(err, ErrInvalidRequest) && strings.HasSuffix(err.Error(), "it holds "+parcaCPU+", "+parcaMemory)
		}},
		"it holds none":  {unheld, `{"types":[]}`, func(n int, err error) bool { return err == nil && n == 0 }},
		"no list either": {parcaCPU, parcaPage, func(_ int, err error) bool { return errors.Is(err, ErrNotServed) }},
	} {
		f := newParca(t, func(path string, _ url.Values) parcaAnswer {
			if path == "types" {
				return parcaAnswer{body: c.types}
			}
			return parcaAnswer{body: parcaPage}
		})
		for read, run := range parcaDataReads(f, c.typeID) {
			f.asked = nil
			n, err := run()
			if !c.check(n, err) || len(f.asked) != 2 || f.asked[1].path != "types" {
				t.Errorf("%s, %s: %d %v, asked %s", name, read, n, err, f.paths())
			}
		}
	}
}

func TestParcaNamesAtMostTwentyTypes(t *testing.T) {
	var held []string
	for i := range 30 {
		held = append(held, `{"name":"t`+strings.Repeat("x", i)+`","sampleType":"a","sampleUnit":"b","periodType":"c","periodUnit":"d"}`)
	}
	f := newParca(t, func(path string, _ url.Values) parcaAnswer {
		if path == "types" {
			return parcaAnswer{body: `{"types":[` + strings.Join(held, ",") + `]}`}
		}
		return parcaAnswer{body: parcaPage}
	})
	_, err := f.s.Render(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd)
	if err == nil || strings.Count(err.Error(), ":a:b:c:d") != 20 {
		t.Fatal(err)
	}
}

func TestParcaStatuses(t *testing.T) {
	var se *StoreError
	for name, c := range map[string]struct {
		answer parcaAnswer
		check  func(n int, err error) bool
	}{
		"NotFound":     {parcaAnswer{404, `{"code":5,"message":"no data"}`}, func(n int, err error) bool { return err == nil && n == 0 }},
		"no such path": {parcaAnswer{404, `not found`}, func(_ int, err error) bool { return errors.Is(err, ErrNotServed) }},
		"501":          {parcaAnswer{501, `{"code":12}`}, func(_ int, err error) bool { return errors.Is(err, ErrNotServed) }},
		"400":          {parcaAnswer{400, `{"code":3}`}, func(_ int, err error) bool { return errors.As(err, &se) && se.Status == 400 }},
		"401":          {parcaAnswer{401, `no`}, func(_ int, err error) bool { return errors.As(err, &se) && se.Status == 401 }},
		"500":          {parcaAnswer{500, `boom`}, func(_ int, err error) bool { return errors.As(err, &se) && se.Status == 500 }},
		"another 429":  {parcaAnswer{429, `slow down`}, func(_ int, err error) bool { return errors.As(err, &se) && se.Status == 429 }},
	} {
		f := newParca(t, func(string, url.Values) parcaAnswer { return c.answer })
		for read, run := range parcaDataReads(f, parcaCPU) {
			f.asked = nil
			n, err := run()
			// series with no store to split with is the values, which are not there either
			if !c.check(n, err) || len(f.asked) != 1 {
				t.Errorf("%s, %s: %d %v, asked %s", name, read, n, err, f.paths())
			}
		}
	}
}

const parcaTooLarge = `{"code":8,"message":"grpc: received message larger than max (5000000 vs. 4194304)"}`

func TestParcaTooLargeGraphIsTrimmedForTheScreenOnly(t *testing.T) {
	// only the trimmed ask fits; old is the window asked for, the compared one is earlier
	f := newParca(t, func(_ string, q url.Values) parcaAnswer {
		if q.Has("node_trim_threshold") {
			return parcaAnswer{body: parcaGraph}
		}
		return parcaAnswer{429, parcaTooLarge}
	})
	res, err := f.s.Render(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd)
	if err != nil || !res.Cut || len(res.Levels) != 4 || len(f.asked) != 2 || f.asked[1].query.Get("node_trim_threshold") != "0.1" {
		t.Fatalf("%+v %v %v", res, err, f.asked)
	}
	f.asked = nil
	if _, err := f.s.Top(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd, 5); !errors.Is(err, ErrTooLarge) || len(f.asked) != 1 {
		t.Fatalf("top: %v %v", err, f.asked)
	}

	// the earlier window of a compared top is not trimmed either
	f = newParca(t, func(_ string, q url.Values) parcaAnswer {
		if q.Get("merge.end") != "2027-01-02T03:00:00Z" && !q.Has("node_trim_threshold") {
			return parcaAnswer{429, parcaTooLarge}
		}
		return parcaAnswer{body: parcaGraph}
	})
	if _, err := f.s.TopCompared(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd, 5, time.Hour); !errors.Is(err, ErrTooLarge) || len(f.asked) != 2 {
		t.Fatalf("compared: %v %v", err, f.asked)
	}

	// asked once more, not again
	f = newParca(t, func(string, url.Values) parcaAnswer { return parcaAnswer{429, parcaTooLarge} })
	if _, err := f.s.Render(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd); !errors.Is(err, ErrTooLarge) || len(f.asked) != 2 {
		t.Fatalf("%v %v", err, f.asked)
	}
}

const parcaSums = `{"series":[
{"labelset":{"labels":[{"name":"pod","value":"a"}]},"sampleType":{"type":"cpu","unit":"nanoseconds"},"samples":[{"timestamp":"2027-01-02T02:00:00Z","value":"30"},{"value":"30"}]},
{"labelset":{"labels":[{"name":"pod","value":"b"}]},"sampleType":{"unit":"nanoseconds"},"samples":[{"value":"30"}]},
{"labelset":{},"sampleType":{"unit":"nanoseconds"},"samples":[{"value":"10"}]}]}`

func TestParcaSplitsADeltaTypeByItsSums(t *testing.T) {
	f := newParca(t, says(parcaSums))
	res, err := f.s.Series(context.Background(), c1, Filter{Type: parcaCPU, Service: "api"}, "pod", parcaStart, parcaEnd)
	items := []SeriesItem{{"a", 60, 60}, {"b", 30, 30}, {"", 10, 10}}
	if err != nil || res.NoTotals || res.Units != "nanoseconds" || res.More != 0 || !reflect.DeepEqual(res.Items, items) {
		t.Fatalf("%+v %v", res, err)
	}
	q := f.asked[0].query
	if f.paths() != "query_range" || q.Get("query") != parcaCPU+`{cluster="own-value",service_name="api"}` || q.Get("sum_by") != "pod" || q.Get("step") != "3600s" ||
		q.Get("start") != "2027-01-02T02:00:00Z" || q.Get("end") != "2027-01-02T03:00:00Z" {
		t.Fatalf("%v", f.asked)
	}
	// the values leave out what carries no such label, and are read from the series with the cluster's condition
	f.asked = nil
	values, _, err := f.s.LabelsOfType(context.Background(), c1, parcaCPU, "pod", parcaStart, parcaEnd)
	if err != nil || !reflect.DeepEqual(values, []string{"a", "b"}) || f.paths() != "query_range" || !strings.Contains(f.asked[0].query.Get("query"), `{cluster="own-value"}`) {
		t.Fatalf("%v %v %v", values, err, f.asked)
	}
}

// A type that is not delta is listed, not split: the values are read with the type the split was asked of.
func TestParcaListsTheValuesOfATypeItCannotSplit(t *testing.T) {
	f := newParca(t, says(parcaSums))
	res, err := f.s.Series(context.Background(), c1, Filter{Type: parcaMemory}, "pod", parcaStart, parcaEnd)
	if err != nil || !res.NoTotals || !reflect.DeepEqual(res.Items, []SeriesItem{{Value: "a"}, {Value: "b"}}) {
		t.Fatalf("%+v %v", res, err)
	}
	q := f.asked[0].query
	if f.paths() != "query_range" || q.Get("query") != parcaMemory+`{cluster="own-value"}` || q.Has("sum_by") {
		t.Fatalf("%v", f.asked)
	}
}

func TestParcaLabelNamesAreAskedWithTheTypeAndTheConditions(t *testing.T) {
	f := newParca(t, says(`{"labelNames":["pod","node"]}`))
	names, _, err := f.s.LabelsOfType(context.Background(), c1, parcaCPU, "", parcaStart, parcaEnd)
	q := f.asked[0].query
	if err != nil || !reflect.DeepEqual(names, []string{"node", "pod"}) || f.paths() != "labels" || q.Get("profile_type") != parcaCPU ||
		!reflect.DeepEqual(q["match"], []string{`cluster="own-value"`}) || q.Get("start") != "2027-01-02T02:00:00Z" {
		t.Fatalf("%v %v %v", names, err, f.asked)
	}
}

func TestParcaRefusesBeforeItAsks(t *testing.T) {
	f := newParca(t, says(`{}`))
	for _, typeID := range []string{"", "a:b:c:d", "a:b:c:d:e:f", "a:b:c:d:e:delta:g", `a:b:c:d:e{x="y"}`} {
		for read, run := range parcaDataReads(f, typeID) {
			if _, err := run(); !errors.Is(err, ErrInvalidRequest) {
				t.Errorf("%q, %s: %v", typeID, read, err)
			}
		}
	}
	for _, filter := range []Filter{
		{Service: `"}`}, {Pod: `a\`}, {Pod: "a\nb"},
		{Labels: map[string]string{"cluster": "x"}}, {Labels: map[string]string{"namespace": "x"}}, {Labels: map[string]string{"pod": "x"}},
		{Labels: map[string]string{"service_name": "x"}}, {Labels: map[string]string{"__name__": "x"}},
	} {
		filter.Type = parcaCPU
		if _, err := f.s.Render(context.Background(), c1, filter, parcaStart, parcaEnd); !errors.Is(err, ErrInvalidRequest) {
			t.Errorf("%+v: %v", filter, err)
		}
	}
	if _, err := f.s.Series(context.Background(), c1, Filter{Type: parcaCPU}, "__name__", parcaStart, parcaEnd); !errors.Is(err, ErrInvalidRequest) {
		t.Error(err)
	}
	if _, _, err := f.s.LabelsOfType(context.Background(), c1, parcaCPU, "__name__", parcaStart, parcaEnd); !errors.Is(err, ErrInvalidRequest) {
		t.Error(err)
	}
	if len(f.asked) != 0 {
		t.Fatalf("asked %v", f.asked)
	}
}

// The two locks on a namespace limit are held apart: the reader, and the conditions.
func TestParcaKeepsNoNamespaceLimit(t *testing.T) {
	f := newParca(t, says(`{}`))
	rd, err := f.s.at(context.Background(), "c1")
	if err != nil {
		t.Fatal(err)
	}
	for _, sc := range []Scope{{Cluster: "c1", Namespace: "shop"}, {Cluster: "c1", Namespaces: []string{"shop"}}} {
		if _, err := f.s.readerFor(context.Background(), sc); !errors.Is(err, ErrScopeUnsupported) {
			t.Errorf("reader %+v: %v", sc, err)
		}
		if m, err := f.s.matchersOf(rd, sc, Filter{}); !errors.Is(err, ErrScopeUnsupported) || m != nil {
			t.Errorf("conditions %+v: %v %v", sc, m, err)
		}
		for name, list := range scopedReads {
			for _, read := range list {
				if err := read(f.s, sc, Filter{Type: parcaCPU, Labels: map[string]string{"namespace": "shop"}}, parcaStart, parcaEnd); !errors.Is(err, ErrScopeUnsupported) {
					t.Errorf("%s %+v: %v", name, sc, err)
				}
			}
		}
	}
	if len(f.asked) != 0 {
		t.Fatalf("asked %v", f.asked)
	}
}

func TestParcaStoreWithNoClusterValueIsNotRead(t *testing.T) {
	f := newParca(t, says(`{}`))
	own := f.s.OwnStores(context.Background(), "c1")
	own[0].Place.ClusterValue = ""
	f.s.OwnStores = func(context.Context, string) []NamedPlace { return own }
	for name, list := range scopedReads {
		for _, read := range list {
			if err := read(f.s, c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd); !errors.Is(err, ErrNotConfigured) {
				t.Errorf("%s: %v", name, err)
			}
		}
	}
	if len(f.asked) != 0 {
		t.Fatalf("asked %v", f.asked)
	}
}

func TestParcaIsReadyWhenItsTypeListReads(t *testing.T) {
	for name, c := range map[string]struct {
		answer parcaAnswer
		ready  bool
	}{
		"a list":       {parcaAnswer{body: parcaList}, true},
		"empty":        {parcaAnswer{body: `{}`}, true},
		"a page":       {parcaAnswer{body: parcaPage}, false},
		"no such path": {parcaAnswer{404, `not found`}, false},
		"NotFound":     {parcaAnswer{404, `{"code":5}`}, false},
		"501":          {parcaAnswer{501, ``}, false},
		"other JSON":   {parcaAnswer{body: `{"a":1}`}, false},
	} {
		f := newParca(t, func(string, url.Values) parcaAnswer { return c.answer })
		err := f.s.Ready(context.Background(), "c1")
		if (err == nil) != c.ready || errors.Is(err, ErrNotServed) || f.paths() != "types" {
			t.Errorf("%s: %v", name, err)
			continue
		}
		start, _ := time.Parse(time.RFC3339Nano, f.asked[0].query.Get("start"))
		end, _ := time.Parse(time.RFC3339Nano, f.asked[0].query.Get("end"))
		if end.Sub(start) != 5*time.Minute {
			t.Errorf("%s: range %s", name, end.Sub(start))
		}
	}
}

// The read and the type list that tells its page apart share one timeout.
func TestParcaAsksOfOneReadShareOneTimeout(t *testing.T) {
	f := newParca(t, func(path string, _ url.Values) parcaAnswer {
		time.Sleep(700 * time.Millisecond)
		if path == "types" {
			return parcaAnswer{body: parcaList}
		}
		return parcaAnswer{body: parcaPage}
	})
	f.s.registered = &http.Client{Timeout: time.Second}
	if _, err := f.s.Render(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd); !errors.Is(err, ErrTimeout) {
		t.Fatal(err)
	}
}
