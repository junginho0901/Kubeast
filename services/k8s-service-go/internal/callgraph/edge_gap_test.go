package callgraph

import (
	"encoding/json"
	"fmt"
	"math"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/prometheus/promql/parser"
)

// The four means parse, read the window and the window before it (offset by its length), keep to the namespace where the
// metric has its labels and to the MaxSeries slowest where it has none, and sum by connection_type where it has that label.
func TestBuildGapQueries(t *testing.T) {
	namespaced := []string{"client_k8s_namespace_name", "server_k8s_namespace_name"}
	for _, labels := range [][]string{nil, namespaced, append([]string{"connection_type"}, namespaced...)} {
		s := shapeOf(t, labels...)
		q := BuildGapQueries(s, "shop", 30*time.Minute)
		for name, c := range map[string]struct {
			query, sum, count string
			before            bool
		}{
			"client":        {q.Client, ClientSecondsSum, ClientSecondsCount, false},
			"server":        {q.Server, ServerSecondsSum, ServerSecondsCount, false},
			"client before": {q.ClientBefore, ClientSecondsSum, ClientSecondsCount, true},
			"server before": {q.ServerBefore, ServerSecondsSum, ServerSecondsCount, true},
		} {
			if _, err := parser.NewParser(parser.Options{}).ParseExpr(c.query); err != nil {
				t.Fatalf("%v %s: %s: %v", labels, name, c.query, err)
			}
			if !strings.Contains(c.query, c.sum+"[1800s]") && !strings.Contains(c.query, c.sum+`{`) || !strings.Contains(c.query, c.count) {
				t.Errorf("%v %s: metrics: %s", labels, name, c.query)
			}
			if strings.Contains(c.query, "offset 1800s") != c.before {
				t.Errorf("%v %s: offset: %s", labels, name, c.query)
			}
			if strings.HasPrefix(c.query, fmt.Sprintf("topk(%d,", MaxSeries)) != (labels == nil) ||
				strings.Contains(c.query, `server_k8s_namespace_name="shop"`) != (labels != nil) ||
				strings.Contains(c.query, ", connection_type)") != s.Connection {
				t.Errorf("%v %s: cap, namespace or connection_type: %s", labels, name, c.query)
			}
			if strings.Contains(c.query, "_bucket") {
				t.Errorf("%v %s: reads a histogram's buckets: %s", labels, name, c.query)
			}
		}
	}
}

// means builds the four answers from seconds per edge: client and server now, client and server before (NaN: no series).
func means(rows map[[2]string][4]float64) *Traces {
	tr := &Traces{Shape: Shape{Workloads: map[string]string{}, Connection: true}}
	answers := []*[]Sample{&tr.ClientMean, &tr.ServerMean, &tr.ClientMeanBefore, &tr.ServerMeanBefore}
	for edge, v := range rows {
		for i, into := range answers {
			if !math.IsNaN(v[i]) {
				*into = append(*into, sample(v[i], "client", edge[0], "server", edge[1]))
			}
		}
	}
	return tr
}

var none = math.NaN()

// One call slows between its two ends, as with a delay on the network between them: web waits 705 ms for api's 4 ms,
// against 5 ms for 4 ms before. web's call to cache and the other caller's calls to api are as before, and so are the
// edges that did not grow, which are not listed.
func TestEdgeGapsOneCallBetweenItsEnds(t *testing.T) {
	tr := means(map[[2]string][4]float64{
		{"web-svc", "api"}:   {0.705, 0.004, 0.005, 0.004},
		{"web-svc", "cache"}: {0.012, 0.010, 0.011, 0.010},
		{"frontend", "api"}:  {0.006, 0.004, 0.006, 0.004},
		{"api", "db"}:        {0.020, 0.019, 0.021, 0.019},
	})
	got := EdgeGaps(shopIndex(), tr)
	want := []Gap{{
		From: "Deployment/shop/web", To: "Deployment/shop/api",
		Now: GapSide{ClientMs: 705, ServerMs: 4, GapMs: 701}, Before: &GapSide{ClientMs: 5, ServerMs: 4, GapMs: 1},
		Where: WhereBetween, Scope: ScopeThisCall,
		CallerOtherCalls: &GapPeers{Read: 1}, CalleeOtherCallers: &GapPeers{Read: 1},
	}}
	if len(got) != 1 || !sameGap(got[0], want[0]) {
		t.Fatalf("got %s", show(got))
	}
	raw, err := json.Marshal(got[0])
	if err != nil {
		t.Fatal(err)
	}
	wantJSON := `{"from":"Deployment/shop/web","to":"Deployment/shop/api","now":{"client_ms":705,"server_ms":4,"gap_ms":701},` +
		`"before":{"client_ms":5,"server_ms":4,"gap_ms":1},"where":"between","scope":"this_call",` +
		`"caller_other_calls":{"read":1,"gap_grew":0},"callee_other_callers":{"read":1,"gap_grew":0}}`
	if string(raw) != wantJSON {
		t.Fatalf("json\n%s\nwant\n%s", raw, wantJSON)
	}
}

// Where the time went and how far a gap reaches: the callee working longer, both, the caller's other calls waiting too, the
// callee's other callers waiting too, and an end with no other call to compare.
func TestEdgeGapsWhereAndScope(t *testing.T) {
	for name, c := range map[string]struct {
		rows           map[[2]string][4]float64
		where, scope   string
		caller, callee *GapPeers
	}{
		"the callee works longer": {map[[2]string][4]float64{
			{"web-svc", "api"}: {0.505, 0.500, 0.005, 0.004}, {"web-svc", "cache"}: {0.012, 0.010, 0.011, 0.010},
		}, WhereCallee, "", nil, nil},
		"both": {map[[2]string][4]float64{
			{"web-svc", "api"}: {1.2, 0.5, 0.005, 0.004},
		}, WhereBoth, ScopeNotCompared, &GapPeers{}, &GapPeers{}},
		"the caller's other calls too": {map[[2]string][4]float64{
			{"web-svc", "api"}: {0.705, 0.004, 0.005, 0.004}, {"web-svc", "cache"}: {0.410, 0.010, 0.011, 0.010},
			{"frontend", "api"}: {0.006, 0.004, 0.006, 0.004},
		}, WhereBetween, ScopeCallerSide, &GapPeers{Read: 1, GapGrew: 1}, &GapPeers{Read: 1}},
		"the callee's other callers too": {map[[2]string][4]float64{
			{"web-svc", "api"}: {0.705, 0.004, 0.005, 0.004}, {"frontend", "api"}: {0.506, 0.004, 0.006, 0.004},
			{"web-svc", "cache"}: {0.012, 0.010, 0.011, 0.010},
		}, WhereBetween, ScopeCalleeSide, &GapPeers{Read: 1}, &GapPeers{Read: 1, GapGrew: 1}},
		"both sides": {map[[2]string][4]float64{
			{"web-svc", "api"}: {0.705, 0.004, 0.005, 0.004}, {"frontend", "api"}: {0.506, 0.004, 0.006, 0.004},
			{"web-svc", "cache"}: {0.410, 0.010, 0.011, 0.010},
		}, WhereBetween, ScopeBothSides, &GapPeers{Read: 1, GapGrew: 1}, &GapPeers{Read: 1, GapGrew: 1}},
		"no other call of either end": {map[[2]string][4]float64{
			{"web-svc", "api"}: {0.705, 0.004, 0.005, 0.004},
		}, WhereBetween, ScopeNotCompared, &GapPeers{}, &GapPeers{}},
		"an other call with no window before is not compared": {map[[2]string][4]float64{
			{"web-svc", "api"}: {0.705, 0.004, 0.005, 0.004}, {"web-svc", "cache"}: {0.410, 0.010, none, none},
		}, WhereBetween, ScopeNotCompared, &GapPeers{}, &GapPeers{}},
	} {
		got := EdgeGaps(shopIndex(), means(c.rows))
		var g *Gap
		for i := range got {
			if got[i].To == "Deployment/shop/api" && got[i].From == "Deployment/shop/web" {
				g = &got[i]
			}
		}
		if g == nil || g.Where != c.where || g.Scope != c.scope || !reflect.DeepEqual(g.CallerOtherCalls, c.caller) || !reflect.DeepEqual(g.CalleeOtherCallers, c.callee) {
			t.Errorf("%s: %s", name, show(got))
		}
	}
}

// The caller of a call slowed between its ends takes longer itself: its own row names the call that grew under it, and a
// row of the way between names none.
func TestEdgeGapsNameTheCallsUnderACalleeThatTookLonger(t *testing.T) {
	got := EdgeGaps(shopIndex(), means(map[[2]string][4]float64{
		{"gateway", "web-svc"}: {0.710, 0.708, 0.010, 0.008},
		{"web-svc", "api"}:     {0.705, 0.004, 0.005, 0.004},
	}))
	if len(got) != 2 {
		t.Fatalf("%s", show(got))
	}
	byTo := map[string]Gap{got[0].To: got[0], got[1].To: got[1]}
	if g := byTo["Deployment/shop/web"]; g.Where != WhereCallee || !reflect.DeepEqual(g.CalleeCallsGrew, []string{"Deployment/shop/web → Deployment/shop/api"}) {
		t.Errorf("the gateway's call: %s", show(got))
	}
	if g := byTo["Deployment/shop/api"]; g.Where != WhereBetween || g.CalleeCallsGrew != nil {
		t.Errorf("the way between: %s", show(got))
	}
}

// A side grew only when it is 50 ms above the window before and at least twice it: a call that got slower by less, or by
// a small share of what it took, is not listed.
func TestEdgeGapsThresholds(t *testing.T) {
	for name, c := range map[string]struct {
		v      [4]float64
		listed bool
	}{
		"50 ms on 1 ms":           {[4]float64{0.055, 0.004, 0.005, 0.004}, true},
		"49.9 ms on 1 ms":         {[4]float64{0.0549, 0.004, 0.005, 0.004}, false},
		"100 ms on 200 ms":        {[4]float64{0.304, 0.004, 0.204, 0.004}, false},
		"200 ms on 200 ms":        {[4]float64{0.404, 0.004, 0.204, 0.004}, true},
		"the callee by 40 ms":     {[4]float64{0.045, 0.044, 0.005, 0.004}, false},
		"the callee by 60 ms":     {[4]float64{0.065, 0.064, 0.005, 0.004}, true},
		"faster than before":      {[4]float64{0.005, 0.004, 0.705, 0.004}, false},
		"no window before, small": {[4]float64{0.040, 0.004, none, none}, false},
	} {
		if got := EdgeGaps(shopIndex(), means(map[[2]string][4]float64{{"web-svc", "api"}: c.v})); (len(got) == 1) != c.listed {
			t.Errorf("%s: %s", name, show(got))
		}
	}
}

// An edge with no call in the window before says so (before null) and is listed by the client being far above the server
// now, TimeOutsideCallee's rule.
func TestEdgeGapsWithoutTheWindowBefore(t *testing.T) {
	got := EdgeGaps(shopIndex(), means(map[[2]string][4]float64{{"web-svc", "api"}: {0.705, 0.004, none, none}, {"web-svc", "cache"}: {0.012, 0.010, 0.011, 0.010}}))
	if len(got) != 1 || got[0].Before != nil || got[0].Where != WhereBetween || got[0].Scope != ScopeThisCall {
		t.Fatalf("%s", show(got))
	}
	raw, _ := json.Marshal(got[0])
	if !strings.Contains(string(raw), `"before":null`) {
		t.Fatalf("%s", raw)
	}
}

// What is not the two ends of one call (connection_type set), not read (NaN, infinite, a side missing) or outside the
// namespace is left out; of two series on one edge the one with the larger gap is kept with its own sides.
func TestEdgeGapsLeaveOutWhatIsNotOneCall(t *testing.T) {
	tr := means(map[[2]string][4]float64{
		{"elsewhere", "unrelated"}: {0.9, 0.001, 0.001, 0.001},
		{"web-svc", "shared"}:      {none, 0.004, 0.005, 0.004},
	})
	tr.ClientMean = append(tr.ClientMean, sample(0.9, "client", "api", "server", "db", "connection_type", "database"),
		sample(math.Inf(1), "client", "api", "server", "cache"), sample(math.NaN(), "client", "web-svc", "server", "cache"))
	tr.ServerMean = append(tr.ServerMean, sample(0.001, "client", "api", "server", "db", "connection_type", "database"),
		sample(0.001, "client", "api", "server", "cache"), sample(0.001, "client", "web-svc", "server", "cache"))
	if got := EdgeGaps(shopIndex(), tr); got != nil {
		t.Fatalf("listed: %s", show(got))
	}
	// web (by its workload name) and web-svc (by its Service) are one end
	two := means(map[[2]string][4]float64{{"web", "api"}: {0.305, 0.004, 0.005, 0.004}, {"web-svc", "api"}: {0.705, 0.004, 0.005, 0.004}})
	got := EdgeGaps(shopIndex(), two)
	if len(got) != 1 || got[0].Now.ClientMs != 705 || got[0].Now.GapMs != 701 {
		t.Fatalf("two series: %s", show(got))
	}
	if EdgeGaps(shopIndex(), &Traces{}) != nil || EdgeGaps(shopIndex(), nil) != nil {
		t.Fatal("nothing asked")
	}
}

// The largest growth first, at most MaxGaps; a tie is ordered by the ends.
func TestEdgeGapsOrderAndCap(t *testing.T) {
	rows := map[[2]string][4]float64{}
	for i := 0; i < MaxGaps+3; i++ {
		rows[[2]string{fmt.Sprintf("caller-%d", i), "api"}] = [4]float64{0.1 + float64(i)/10, 0.004, 0.005, 0.004}
	}
	rows[[2]string{"caller-tie", "api"}] = rows[[2]string{fmt.Sprintf("caller-%d", MaxGaps+2), "api"}]
	got := EdgeGaps(shopIndex(), means(rows))
	if len(got) != MaxGaps || got[0].From != "service caller-7" || got[1].From != "service caller-tie" || got[2].From != "service caller-6" {
		t.Fatalf("%s", show(got))
	}
	for _, g := range got {
		if g.Scope != ScopeCalleeSide || g.CalleeOtherCallers.Read != MaxGaps+3 {
			t.Fatalf("every caller's gap grew: %s", show(got))
		}
	}
}

// A full answer of one of the means is their own cut; it does not mark the traces as cut.
func TestAFullMeansAnswerIsItsOwnCut(t *testing.T) {
	var full []Sample
	for i := 0; i < MaxSeries; i++ {
		full = append(full, sample(1, "client", fmt.Sprintf("c%d", i), "server", "s"))
	}
	for i := 0; i < 4; i++ {
		tr := &Traces{}
		*[]*[]Sample{&tr.ClientMean, &tr.ServerMean, &tr.ClientMeanBefore, &tr.ServerMeanBefore}[i] = full
		if !tr.GapCut() || tr.Cut() || tr.ClientCut() {
			t.Errorf("answer %d: gap cut %v, cut %v", i, tr.GapCut(), tr.Cut())
		}
	}
	if (&Traces{Shape: Shape{Namespace: "k8s_namespace_name"}, ClientMean: full}).GapCut() {
		t.Error("namespace labels: no cap")
	}
}

func sameGap(a, b Gap) bool {
	a.from, a.to, a.grew = "", "", 0
	return reflect.DeepEqual(a, b)
}

func show(gaps []Gap) string {
	raw, _ := json.Marshal(gaps)
	return string(raw)
}
