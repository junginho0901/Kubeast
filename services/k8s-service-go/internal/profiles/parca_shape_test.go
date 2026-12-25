package profiles

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

// The member names the reads take, by the message of Parca v0.30.1's API that has them, in the gateway's JSON spelling.
var parcaMembers = []string{
	// ProfileTypesResponse, ProfileType
	"types", "name", "sampleType", "sampleUnit", "periodType", "periodUnit", "delta",
	// LabelsResponse
	"labelNames",
	// QueryRangeResponse, MetricsSeries, LabelSet, Label, MetricsSample, ValueType
	"series", "labelset", "labels", "value", "samples", "unit", "timestamp", "type",
	// QueryResponse, Flamegraph, FlamegraphRootNode, FlamegraphNode, FlamegraphNodeMeta
	"flamegraph", "root", "stringTable", "locations", "function", "cumulative", "children", "meta", "locationIndex", "lineIndex",
	// Location, Line, Function
	"address", "lines", "functionIndex", "nameStringIndex",
}

// The answers the tests make up hold only names the API has, so they cannot agree with a read of a name it lacks.
func TestParcaFakeAnswersUseTheNamesOfTheAPI(t *testing.T) {
	var walk func(name string, v interface{})
	walk = func(name string, v interface{}) {
		switch v := v.(type) {
		case map[string]interface{}:
			for k, inner := range v {
				if !slices.Contains(parcaMembers, k) {
					t.Errorf("%s: %q is no member of the API", name, k)
				}
				walk(name, inner)
			}
		case []interface{}:
			for _, inner := range v {
				walk(name, inner)
			}
		}
	}
	for name, body := range map[string]string{"graph": parcaGraph, "list": parcaList, "sums": parcaSums} {
		var v interface{}
		if err := json.Unmarshal([]byte(body), &v); err != nil {
			t.Fatal(err)
		}
		walk(name, v)
	}
	// and what the reads decode into takes no other name
	var check func(typ reflect.Type)
	check = func(typ reflect.Type) {
		switch typ.Kind() {
		case reflect.Pointer, reflect.Slice:
			check(typ.Elem())
		case reflect.Struct:
			for i := range typ.NumField() {
				f := typ.Field(i)
				if tag := f.Tag.Get("json"); !slices.Contains(parcaMembers, tag) {
					t.Errorf("%s.%s reads %q, which is no member of the API", typ, f.Name, tag)
				}
				if f.Type != reflect.TypeOf([]*parcaNode(nil)) {
					check(f.Type)
				}
			}
		}
	}
	for _, v := range []interface{}{parcaTable{}, parcaSeries{}} {
		check(reflect.TypeOf(v))
	}
}

// The values of a type Parca cannot split are those of the read's own conditions, which the answer names.
func TestParcaListsValuesUnderTheReadsConditions(t *testing.T) {
	f := newParca(t, says(parcaSums))
	res, err := f.s.Series(context.Background(), c1, Filter{Type: parcaMemory, Service: "api", Pod: "p-1", Labels: map[string]string{"node": "n1"}}, "pod", parcaStart, parcaEnd)
	want := parcaMemory + `{cluster="own-value",service_name="api",pod="p-1",node="n1"}`
	if err != nil || !res.NoTotals || res.EffectiveQuery != want || len(f.asked) != 1 || f.asked[0].query.Get("query") != want || !reflect.DeepEqual(res.Items, []SeriesItem{{Value: "a"}, {Value: "b"}}) {
		t.Fatalf("%+v %v asked %v", res, err, f.asked)
	}
}

// A type that names no unit is split and listed all the same.
func TestParcaSplitsATypeWithNoUnit(t *testing.T) {
	f := newParca(t, says(strings.ReplaceAll(parcaSums, `"unit":"nanoseconds"`, `"unit":""`)))
	for _, typeID := range []string{"app:events::cpu:nanoseconds:delta", "app:events::cpu:nanoseconds"} {
		res, err := f.s.Series(context.Background(), c1, Filter{Type: typeID}, "pod", parcaStart, parcaEnd)
		if err != nil || len(res.Items) < 2 {
			t.Errorf("series of %s: %+v %v", typeID, res, err)
		}
		values, _, err := f.s.LabelsOfType(context.Background(), c1, typeID, "pod", parcaStart, parcaEnd)
		if err != nil || !reflect.DeepEqual(values, []string{"a", "b"}) {
			t.Errorf("values of %s: %v %v", typeID, values, err)
		}
	}
}

// No value under the read's conditions is an empty list, not a reason to read the values without them.
func TestParcaEmptyValueListIsNotReadAgain(t *testing.T) {
	f := newParca(t, says(`{"series":[]}`))
	res, err := f.s.Series(context.Background(), c1, Filter{Type: parcaMemory, Pod: "p-1"}, "pod", parcaStart, parcaEnd)
	if err != nil || len(res.Items) != 0 || len(f.asked) != 1 || !strings.Contains(f.asked[0].query.Get("query"), `pod="p-1"`) {
		t.Fatalf("%+v %v asked %v", res, err, f.asked)
	}
}

// A type first kept inside the compared range has an empty earlier window; asked alone it is the caller's error.
func TestParcaComparedWithAWindowWithoutTheType(t *testing.T) {
	f := newParca(t, func(path string, q url.Values) parcaAnswer {
		switch {
		case path == "types":
			return parcaAnswer{body: `{"types":[{"name":"memory","sampleType":"inuse_space","sampleUnit":"bytes","periodType":"space","periodUnit":"bytes"}]}`}
		case q.Get("merge.end") == "2027-01-02T03:00:00Z":
			return parcaAnswer{body: parcaGraph}
		}
		return parcaAnswer{body: parcaPage}
	})
	res, err := f.s.TopCompared(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd, 5, 24*time.Hour)
	if err != nil || !res.BeforeEmpty || len(res.Functions) != 5 {
		t.Fatalf("%+v %v", res, err)
	}
	_, err = f.s.Top(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart.Add(-24*time.Hour), parcaEnd.Add(-24*time.Hour), 5)
	if !errors.Is(err, ErrInvalidRequest) || !strings.Contains(err.Error(), "in this range") {
		t.Fatal(err)
	}
	// the type list that tells the page apart is of the same range
	q := f.asked[len(f.asked)-1].query
	if f.asked[len(f.asked)-1].path != "types" || q.Get("start") != "2027-01-01T02:00:00Z" || q.Get("end") != "2027-01-01T03:00:00Z" {
		t.Fatalf("%v", f.asked)
	}
}

func TestParcaNamesNoTypeWhereNoneCanBeNamed(t *testing.T) {
	f := newParca(t, func(path string, _ url.Values) parcaAnswer {
		if path == "types" {
			return parcaAnswer{body: `{"types":[{"name":"a b","sampleType":"c","sampleUnit":"d","periodType":"e","periodUnit":"f"}]}`}
		}
		return parcaAnswer{body: parcaPage}
	})
	_, err := f.s.Render(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd)
	if !errors.Is(err, ErrInvalidRequest) || !strings.HasSuffix(err.Error(), "profile type "+parcaCPU) {
		t.Fatal(err)
	}
	f.asked = nil
	if _, err := f.s.Render(context.Background(), c1, Filter{Type: "::::"}, parcaStart, parcaEnd); !errors.Is(err, ErrInvalidRequest) || len(f.asked) != 0 {
		t.Fatal(err, f.asked)
	}
}

// An answer whose inner names are not the ones read is an error, never an empty answer.
func TestParcaAnswerWithOtherInnerNamesIsAnError(t *testing.T) {
	swap := func(body, old string) string { return strings.ReplaceAll(body, `"`+old+`"`, `"x`+old+`"`) }
	for _, old := range []string{"root", "cumulative", "children", "meta", "locationIndex", "function", "stringTable"} {
		f := newParca(t, says(swap(parcaGraph, old)))
		if res, err := f.s.Render(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd); !errors.Is(err, errParcaShape) {
			t.Errorf("graph without %s: %+v %v", old, res, err)
		}
	}
	for _, old := range []string{"name", "samples", "value", "sampleType"} {
		f := newParca(t, says(swap(parcaSums, old)))
		for _, typeID := range []string{parcaCPU, parcaMemory} {
			if res, err := f.s.Series(context.Background(), c1, Filter{Type: typeID}, "pod", parcaStart, parcaEnd); !errors.Is(err, errParcaShape) {
				t.Errorf("series of %s without %s: %+v %v", typeID, old, res, err)
			}
		}
	}
	f := newParca(t, says(swap(parcaSums, "labelset")))
	if res, err := f.s.Series(context.Background(), c1, Filter{Type: parcaMemory}, "pod", parcaStart, parcaEnd); !errors.Is(err, errParcaShape) {
		t.Errorf("series without labelset: %+v %v", res, err)
	}
	for _, old := range []string{"name", "sampleType"} {
		f := newParca(t, says(swap(parcaList, old)))
		if _, err := f.s.Types(context.Background(), c1, parcaStart, parcaEnd); !errors.Is(err, errParcaShape) {
			t.Errorf("types without %s: %v", old, err)
		}
		if f.s.Ready(context.Background(), "c1") == nil {
			t.Errorf("ready without %s", old)
		}
	}
	// what holds nothing is still nothing
	for _, body := range []string{`{}`, `{"flamegraph":{}}`, `{"flamegraph":{"root":{"cumulative":"0","children":[]},"locations":[],"stringTable":[]}}`} {
		f := newParca(t, says(body))
		if res, err := f.s.Render(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd); err != nil || len(res.Levels) != 0 {
			t.Errorf("%s: %+v %v", body, res, err)
		}
	}
	// one delta series that has no such label is the share the label does not name
	f = newParca(t, says(`{"series":[{"labelset":{"labels":[]},"sampleType":{"unit":"nanoseconds"},"samples":[{"value":"10"}]}]}`))
	if res, err := f.s.Series(context.Background(), c1, Filter{Type: parcaCPU}, "nolabel", parcaStart, parcaEnd); err != nil || !reflect.DeepEqual(res.Items, []SeriesItem{{"", 10, 100}}) {
		t.Errorf("no such label: %+v %v", res, err)
	}
}

// The gateway's JSON passes our limit long before the store's own message limit.
func TestParcaAnswerPastTheBodyLimitIsTooLarge(t *testing.T) {
	huge := `{"flamegraph":"` + strings.Repeat("x", maxBody) + `"}`
	f := newParca(t, func(_ string, q url.Values) parcaAnswer {
		if q.Has("node_trim_threshold") {
			return parcaAnswer{body: parcaGraph}
		}
		return parcaAnswer{body: huge}
	})
	res, err := f.s.Render(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd)
	if err != nil || !res.Cut || len(f.asked) != 2 {
		t.Fatalf("%+v %v", res.Cut, err)
	}
	f.asked = nil
	if _, err := f.s.Top(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd, 5); !errors.Is(err, ErrTooLarge) || len(f.asked) != 1 {
		t.Fatal(err, len(f.asked))
	}
}

// A store's error text names no address of the store.
func TestParcaErrorTextHidesTheStoresAddress(t *testing.T) {
	const address = "parca.monitoring.svc:7070"
	f := newParca(t, func(string, url.Values) parcaAnswer { return parcaAnswer{500, "dial http://" + address + " failed"} })
	errs := map[string]error{"ready": f.s.Ready(context.Background(), "c1")}
	_, errs["types"] = f.s.Types(context.Background(), c1, parcaStart, parcaEnd)
	_, errs["render"] = f.s.Render(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd)
	for name, err := range errs {
		var se *StoreError
		if !errors.As(err, &se) || strings.Contains(err.Error(), address) || !strings.Contains(err.Error(), "failed") {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// What makes an answer a page or "nothing" is its status and type together with its body.
func TestParcaTellsAPageByStatusTypeAndBody(t *testing.T) {
	for name, c := range map[string]struct {
		status      int
		media, body string
		check       func(n int, err error) bool
		asks        int
	}{
		"html by its type":     {200, "text/html", "  welcome", func(_ int, err error) bool { return errors.Is(err, ErrNotServed) }, 2},
		"html by its body":     {200, "application/octet-stream", " <html>", func(_ int, err error) bool { return errors.Is(err, ErrNotServed) }, 2},
		"a gateway's own page": {502, "text/html", "<html>", func(_ int, err error) bool { var se *StoreError; return errors.As(err, &se) && se.Status == 502 }, 1},
		"404 of another code":  {404, "application/json", `{"code":12}`, func(_ int, err error) bool { return errors.Is(err, ErrNotServed) }, 1},
	} {
		asked := 0
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			asked++
			w.Header().Set("Content-Type", c.media)
			w.WriteHeader(c.status)
			_, _ = w.Write([]byte(c.body))
		}))
		t.Cleanup(srv.Close)
		s := newParca(t, says(`{}`)).s
		s.OwnStores = func(context.Context, string) []NamedPlace {
			return []NamedPlace{{Name: "own", Default: true, Place: Place{Kind: KindParca, URL: srv.URL, ClusterValue: "v"}}}
		}
		res, err := s.Render(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd)
		if !c.check(len(res.Levels), err) || asked != c.asks {
			t.Errorf("%s: %v, %d asks", name, err, asked)
		}
	}
}

func TestParcaGraphDetails(t *testing.T) {
	// an address past 2^63, the second of two inlined lines, and a child that is null
	body := `{"flamegraph":{"stringTable":["","outer","inlined"],"function":[{"nameStringIndex":1},{"nameStringIndex":2}],
"locations":[{"address":"18446744071579899904"},{"lines":[{"functionIndex":1},{"functionIndex":2}]}],
"root":{"cumulative":"10","children":[null,{"meta":{"locationIndex":1},"cumulative":"4","children":[null]},{"meta":{"locationIndex":2,"lineIndex":1},"cumulative":"6"}]}}}`
	for _, maxNodes := range []int{16, 3} {
		f := newParca(t, says(body))
		f.s.cfg.MaxNodes = maxNodes
		res, err := f.s.Render(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd)
		if err != nil || !reflect.DeepEqual(res.Names, []string{"total", "0xffffffff81101800", "inlined"}) || !reflect.DeepEqual(res.Levels, [][]int64{{0, 10, 0, 0}, {0, 4, 4, 1, 0, 6, 6, 2}}) {
			t.Fatalf("%d: %+v %v", maxNodes, res, err)
		}
	}
}

// Two series of one value add up, a sum that no series carries the label of is still one.
func TestParcaAddsTheSeriesOfOneValue(t *testing.T) {
	one := `{"labelset":{"labels":[{"name":"pod","value":"a"}]},"sampleType":{"unit":"nanoseconds"},"samples":[{"value":"10"}]}`
	f := newParca(t, says(`{"series":[`+one+`,`+one+`]}`))
	res, err := f.s.Series(context.Background(), c1, Filter{Type: parcaCPU}, "pod", parcaStart, parcaEnd)
	if err != nil || !reflect.DeepEqual(res.Items, []SeriesItem{{"a", 20, 100}}) {
		t.Fatalf("%+v %v", res, err)
	}
}

func TestParcaReadThatCannotBeAskedReportsNoQuery(t *testing.T) {
	f := newParca(t, says(`{}`))
	f.s.OwnStores = func(context.Context, string) []NamedPlace {
		return []NamedPlace{{Name: "own", Default: true, Place: Place{Kind: KindParca, URL: "http://par ca:7070", ClusterValue: "v"}}}
	}
	top, err := f.s.Top(context.Background(), c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd, 5)
	if err == nil || top.EffectiveQuery != "" {
		t.Fatalf("%q %v", top.EffectiveQuery, err)
	}
}

// Every read of several asks shares one timeout.
func TestParcaEveryDataReadSharesOneTimeout(t *testing.T) {
	for _, name := range []string{"label names", "series"} {
		// a store per read: the one timed out on is still answering when the next read asks
		f := newParca(t, func(path string, _ url.Values) parcaAnswer {
			time.Sleep(700 * time.Millisecond)
			if path == "types" {
				return parcaAnswer{body: parcaList}
			}
			return parcaAnswer{body: parcaPage}
		})
		f.s.registered = &http.Client{Timeout: time.Second}
		if _, err := parcaDataReads(f, parcaCPU)[name](); !errors.Is(err, ErrTimeout) {
			t.Errorf("%s: %v", name, err)
		}
	}
}
