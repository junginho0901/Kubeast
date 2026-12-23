package profiles

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"testing"
	"time"
)

// the earlier window holds b at 25 of 100; the later one (flameJSON) holds b at 40 of 100
const flameEarlier = `{"flamebearer":{"names":["total","a","b","c"],"levels":[[0,100,0,0],[0,100,75,1],[0,25,25,2]],"numTicks":100},"metadata":{"units":"samples"}}`

func TestTopComparedGivesEachFunctionItsShareOneShiftEarlier(t *testing.T) {
	end := time.Now().Truncate(time.Second)
	start := end.Add(-time.Hour)
	var froms []int64
	s, _ := newTestStore(t, func(w http.ResponseWriter, r *http.Request) {
		from, _ := strconv.ParseInt(r.URL.Query().Get("from"), 10, 64)
		froms = append(froms, from)
		if from == start.Unix() {
			_, _ = w.Write([]byte(flameJSON))
			return
		}
		_, _ = w.Write([]byte(flameEarlier))
	})
	res, err := s.TopCompared(context.Background(), Scope{Cluster: "c1"}, Filter{Type: seriesType}, start, end, 10, 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if len(froms) != 2 || froms[1] != start.Add(-24*time.Hour).Unix() {
		t.Fatalf("reads %v", froms)
	}
	got := map[string]float64{}
	for _, f := range res.Functions {
		if f.BeforeSelfPct == nil {
			t.Fatalf("%s has no before share", f.Name)
		}
		got[f.Name] = *f.BeforeSelfPct
	}
	if got["b"] != 25 || got["a"] != 75 || got["c"] != 0 {
		t.Fatalf("%v", got)
	}
}

func TestTopComparedSaysSoWhenTheEarlierWindowIsEmptyAndWithoutAShiftIsTop(t *testing.T) {
	end := time.Now().Truncate(time.Second)
	start := end.Add(-time.Hour)
	s, _ := newTestStore(t, func(w http.ResponseWriter, r *http.Request) {
		if from, _ := strconv.ParseInt(r.URL.Query().Get("from"), 10, 64); from == start.Unix() {
			_, _ = w.Write([]byte(flameJSON))
			return
		}
		_, _ = w.Write([]byte(`{"flamebearer":{"names":[],"levels":[],"numTicks":0},"metadata":{}}`))
	})
	res, err := s.TopCompared(context.Background(), Scope{Cluster: "c1"}, Filter{Type: seriesType}, start, end, 10, time.Hour)
	if err != nil || !res.BeforeEmpty || res.Functions[0].BeforeSelfPct != nil {
		t.Fatalf("%+v %v", res, err)
	}
	plain, _ := s.Top(context.Background(), Scope{Cluster: "c1"}, Filter{Type: seriesType}, start, end, 10)
	same, _ := s.TopCompared(context.Background(), Scope{Cluster: "c1"}, Filter{Type: seriesType}, start, end, 10, 0)
	a, _ := json.Marshal(plain)
	b, _ := json.Marshal(same)
	if string(a) != string(b) {
		t.Fatalf("without a shift the answer changed:\n%s\n%s", a, b)
	}
}
