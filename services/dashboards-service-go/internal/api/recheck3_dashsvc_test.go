package api

import (
	"context"
	"encoding/json"
	"net/http"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

// patchCopies adds one panel and copies it 33 times: 62 KB that would make a document of some 400 000 values.
func patchCopies(panel string) string {
	ops := []string{`{"op":"add","path":"/spec/panels/a","value":` + panel + `}`}
	for i := range 33 {
		ops = append(ops, `{"op":"copy","from":"/spec/panels/a","path":"/spec/panels/b`+strconv.Itoa(i)+`"}`)
	}
	return `{"version":1,"operations":[` + strings.Join(ops, ",") + `]}`
}

// A patch whose copies would make more values than a body holds is refused before they are made.
func TestAPatchThatCopiesPastTheValuesIsRefused(t *testing.T) {
	for _, panel := range []string{
		`{"kind":"timeseries","queries":[` + strings.Repeat("null,", 11_999) + `null]}`,
		`{"kind":"timeseries","options":{"x":[` + strings.Repeat("{},", 19_999) + `{}]}}`,
	} {
		hs := newHarness(t)
		id := hs.create(writer, doc("web"), "private").Dashboard.Metadata.ID
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)
		rec := hs.do(writer, http.MethodPatch, "/"+id, patchCopies(panel))
		runtime.ReadMemStats(&after)
		if rec.Code != http.StatusRequestEntityTooLarge || !strings.Contains(rec.Body.String(), "more than 100000 JSON values") {
			t.Fatalf("patch = %d %.300s", rec.Code, rec.Body.String())
		}
		if got := (after.TotalAlloc - before.TotalAlloc) >> 20; got > 60 {
			t.Errorf("a refused patch allocated %d MiB", got)
		}
	}
}

// A patch, a restore and an import from grafana.com wait for their place before they hold any value turn, so none of
// them keeps the values a large body with a place is waiting for.
func TestEveryHeavyRouteTakesItsPlaceFirst(t *testing.T) {
	hs := harnessWith(t, &fakeGrafanaCom{raw: `{"title":"n"}`})
	id := hs.create(writer, doc("web"), "private").Dashboard.Metadata.ID
	if !heavyPlaces.TryAcquire(8) {
		t.Fatal("a request kept its place")
	}
	if heavyPlaces.TryAcquire(1) {
		t.Fatal("more than 8 places")
	}
	done := make(chan int, 3)
	for _, c := range []struct{ method, path, body string }{
		{http.MethodPatch, "/" + id, `{"version":1,"operations":[{"op":"replace","path":"/metadata/title","value":"t"}]}`},
		{http.MethodPost, "/" + id + "/versions/1/restore", ""},
		{http.MethodPost, "/import/grafana-com", `{"gnet_id":1,"cluster":"c1"}`},
	} {
		go func() { done <- hs.do(writer, c.method, c.path, c.body).Code }()
	}
	time.Sleep(100 * time.Millisecond)
	if len(done) != 0 {
		t.Errorf("%d requests did not wait for a place", len(done))
	}
	if !valueTurns.TryAcquire(100_000) {
		t.Error("a request without a place holds value turns")
	} else {
		if valueTurns.TryAcquire(1) {
			t.Error("more than 100 000 value turns")
		}
		valueTurns.Release(100_000)
	}
	heavyPlaces.Release(8)
	for range 3 {
		if code := <-done; code >= http.StatusInternalServerError {
			t.Errorf("answered %d", code)
		}
	}
}

// A request's waits add up to valuesWait, and a request that got no turn writes no audit row.
func TestARequestWaitsOnceForAllItsTurns(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "private").Dashboard.Metadata.ID
	wait := valuesWait
	valuesWait = 400 * time.Millisecond
	defer func() { valuesWait = wait }()
	if !heavyPlaces.TryAcquire(8) || !storedTurns.TryAcquire(maxValuesAtOnce) {
		t.Fatal("a request kept a turn")
	}
	defer storedTurns.Release(maxValuesAtOnce)
	time.AfterFunc(300*time.Millisecond, func() { heavyPlaces.Release(8) })
	hs.rows.take()
	start := time.Now()
	req := newRequest(context.Background(), writer, http.MethodPost, "/"+id+"/versions/1/restore", "")
	rec := serve(hs, req)
	if took := time.Since(start); rec.Code != http.StatusServiceUnavailable || took > 600*time.Millisecond {
		t.Fatalf("restore = %d after %s", rec.Code, took)
	}
	if got := hs.rows.take(); len(got) != 0 {
		t.Errorf("a request that got no turn wrote %d rows", len(got))
	}
}

// A linked panel's number compares the same however it is written.
func TestALargeNumberComparesByItsValue(t *testing.T) {
	for _, c := range []struct {
		a, b string
		same bool
	}{
		{"1e100", "1" + strings.Repeat("0", 100), true},
		{"1.50e+2", "150", true},
		{"-0.0", "0", true},
		{"12E-1", "1.2", true},
		{"9007199254740993", "9007199254740992", false},
		{"-1", "1", false},
	} {
		if got := sameNumber(json.Number(c.a)) == sameNumber(json.Number(c.b)); got != c.same {
			t.Errorf("%.20s and %.20s same = %v", c.a, c.b, got)
		}
	}
}
