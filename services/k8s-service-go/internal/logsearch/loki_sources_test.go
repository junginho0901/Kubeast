package logsearch

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/tracing"
)

// Answers a Loki 3.7 gave to the same query, with and without the categorize-labels header (testdata/loki-shape).
type shapeCase struct {
	name        string
	plain, cat  []byte
	podMetadata bool
}

func shapeCases(t *testing.T) []shapeCase {
	read := func(n string) []byte {
		b, err := os.ReadFile("testdata/loki-shape/" + n)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	return []shapeCase{
		{name: "loki-3.7", plain: read("plain.json"), cat: read("categorized.json")},
		// the pod is structured metadata (podInMetadata): the plain answer has it on the stream, the categorized one on the value
		{name: "pod-in-metadata", podMetadata: true,
			plain: []byte(`{"status":"success","data":{"resultType":"streams","result":[{"stream":{"k8s_namespace_name":"shop","k8s_pod_name":"web-0","k8s_container_name":"api","service_name":"web","trace_id":"0123456789abcdef0123456789abcdef"},"values":[["1797160527297805597","GET / 200"]]}]}}`),
			cat:   []byte(`{"status":"success","data":{"resultType":"streams","encodingFlags":["categorize-labels"],"result":[{"stream":{"k8s_namespace_name":"shop","k8s_container_name":"api","service_name":"web"},"values":[["1797160527297805597","GET / 200",{"structuredMetadata":{"k8s_pod_name":"web-0","trace_id":"0123456789abcdef0123456789abcdef"},"parsed":{}}]]}]}}`)},
		// json parser: a parsed key, and a trace id kept from metadata
		{name: "parsed", plain: []byte(`{"status":"success","data":{"resultType":"streams","result":[{"stream":{"k8s_namespace_name":"shop","k8s_pod_name":"web-0","k8s_container_name":"api","service_name":"web","trace_id":"0123456789abcdef0123456789abcdef","msg":"hi"},"values":[["1797160527297805597","{\"msg\":\"hi\"}"]]}]}}`),
			cat: []byte(`{"status":"success","data":{"resultType":"streams","encodingFlags":["categorize-labels"],"result":[{"stream":{"k8s_namespace_name":"shop","k8s_pod_name":"web-0","k8s_container_name":"api","service_name":"web"},"values":[["1797160527297805597","{\"msg\":\"hi\"}",{"structuredMetadata":{"trace_id":"0123456789abcdef0123456789abcdef"},"parsed":{"msg":"hi"}}]]}]}}`)},
		// the same key on the stream and in the metadata and the parsed fields with other values: the stream's is the line's
		{name: "precedence",
			plain: []byte(`{"status":"success","data":{"resultType":"streams","result":[{"stream":{"k8s_namespace_name":"shop","k8s_pod_name":"from-stream","k8s_container_name":"api"},"values":[["1797160527297805597","x"]]}]}}`),
			cat:   []byte(`{"status":"success","data":{"resultType":"streams","encodingFlags":["categorize-labels"],"result":[{"stream":{"k8s_namespace_name":"shop","k8s_pod_name":"from-stream","k8s_container_name":"api"},"values":[["1797160527297805597","x",{"structuredMetadata":{"k8s_pod_name":"from-meta"},"parsed":{"k8s_pod_name":"from-parsed"}}]]}]}}`)},
		// no line: no table
		{name: "empty", plain: []byte(`{"status":"success","data":{"resultType":"streams","result":[]}}`),
			cat: []byte(`{"status":"success","data":{"resultType":"streams","encodingFlags":["categorize-labels"],"result":[]}}`)},
	}
}

// the answer of a Loki: the categorized one for a read that sent the header (unless old), the plain one otherwise
func lokiShapeServer(t *testing.T, c shapeCase, old bool) (*httptest.Server, func() []string) {
	t.Helper()
	var mu sync.Mutex
	var seen []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := r.Header.Get("X-Loki-Response-Encoding-Flags")
		mu.Lock()
		seen = append(seen, h)
		mu.Unlock()
		if h == "categorize-labels" && !old {
			_, _ = w.Write(c.cat)
			return
		}
		_, _ = w.Write(c.plain)
	}))
	t.Cleanup(srv.Close)
	return srv, func() []string { mu.Lock(); defer mu.Unlock(); return append([]string(nil), seen...) }
}

// the trace reader the console runs with (features.tracing defaults), told its labels or not
func traceCfg(tb testing.TB, cfg *Config, withLabels bool) {
	// the defaults, whatever the shell holds
	tb.Setenv("TRACING_TRACE_ID_LABELS", "trace_id,traceid,traceID,traceId")
	tb.Setenv("TRACING_TRACE_ID_PATTERN", "")
	tr := tracing.LoadConfig()
	cfg.TraceID = tr.TraceID
	if withLabels {
		cfg.TraceLabels = tr.Labels
	}
}

func runShape(t *testing.T, c shapeCase, sources, old bool) (Result, []string) {
	return runShapeWith(t, c, sources, old, true)
}

func runShapeWith(t *testing.T, c shapeCase, sources, old, withLabels bool) (Result, []string) {
	srv, seen := lokiShapeServer(t, c, old)
	cfg := testConfig(srv.URL)
	traceCfg(t, &cfg, withLabels)
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	res, err := s.Query(context.Background(), QueryRequest{Cluster: "self", Query: `{service_name=~".+"}`, Start: now.Add(-time.Hour), End: now, Limit: 100, Sources: sources})
	if err != nil {
		t.Fatal(err)
	}
	return res, seen()
}

// What the panel reads must not change with sources: the lines are the same (the trace link, Context, Follow and the pod
// link read the same rows), only the answer's FieldSources is added. The answers go to testdata/loki-shape/cases.json
// for the frontend's test (go test ./internal/logsearch -run Sources -update).
func TestSourcesOnAndOffGiveTheSameLinesAndOnlyAddFieldSources(t *testing.T) {
	type out struct {
		Name         string        `json:"name"`
		Lines        []Line        `json:"lines"`
		FieldSources *FieldSources `json:"fieldSources"`
	}
	var cases []out
	for _, c := range shapeCases(t) {
		off, seenOff := runShape(t, c, false, false)
		on, seenOn := runShape(t, c, true, false)
		// a reader not told its labels reads the same lines and names the same sources
		if bare, _ := runShapeWith(t, c, true, false, false); !reflect.DeepEqual(bare.Lines, on.Lines) || !reflect.DeepEqual(bare.FieldSources, on.FieldSources) {
			t.Fatalf("%s: without TraceLabels %+v %+v, with %+v %+v", c.name, bare.Lines, bare.FieldSources, on.Lines, on.FieldSources)
		}
		if len(off.Lines) == 0 {
			if on.FieldSources != nil || len(on.Lines) != 0 {
				t.Fatalf("%s: an answer with no line has no table: %+v", c.name, on.FieldSources)
			}
			cases = append(cases, out{c.name, on.Lines, nil})
			continue
		}
		if len(seenOff) != 1 || seenOff[0] != "" || len(seenOn) != 1 || seenOn[0] != "categorize-labels" {
			t.Fatalf("%s: headers off %q on %q", c.name, seenOff, seenOn)
		}
		// what sources adds to a line (linelabels_test.go) apart, the lines are the same
		for i := range on.Lines {
			on.Lines[i].Level, on.Lines[i].Stream, on.Lines[i].Fields = "", nil, nil
		}
		if len(on.Lines) == 0 || !reflect.DeepEqual(off.Lines, on.Lines) {
			t.Fatalf("%s: lines differ\noff %+v\non  %+v", c.name, off.Lines, on.Lines)
		}
		if off.FieldSources != nil || on.FieldSources == nil {
			t.Fatalf("%s: fieldSources off %+v on %+v", c.name, off.FieldSources, on.FieldSources)
		}
		cases = append(cases, out{c.name, on.Lines, on.FieldSources})
	}
	b, _ := json.MarshalIndent(cases, "", "  ")
	b = append(b, '\n')
	path := "testdata/loki-shape/cases.json"
	if *updateLokiGolden {
		if err := os.WriteFile(path, b, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	got, err := os.ReadFile(path)
	if err != nil || string(got) != string(b) {
		t.Fatalf("%s is not what the read gives: run with -update", path)
	}
	by := map[string]*FieldSources{}
	for _, c := range cases {
		by[c.Name] = c.FieldSources
	}
	if r := by["loki-3.7"].Rows; r["namespace"] != "label" || r["pod"] != "label" || r["traceId"] != "metadata" {
		t.Fatalf("loki-3.7 rows %+v", r)
	}
	if r := by["pod-in-metadata"].Rows; r["pod"] != "metadata" || r["namespace"] != "label" {
		t.Fatalf("pod-in-metadata rows %+v", r)
	}
	if r := by["parsed"].Rows; r["traceId"] != "metadata" {
		t.Fatalf("parsed rows %+v", r)
	}
	if r := by["precedence"].Rows; r["pod"] != "" || r["namespace"] != "label" {
		t.Fatalf("a key two sources carry is left out: %+v", r)
	}
	if by["empty"] != nil {
		t.Fatalf("empty has a table: %+v", by["empty"])
	}
	if p := by["parsed"].Parsed; len(p) != 1 || p[0] != "msg" {
		t.Fatalf("parsed keys %+v", p)
	}
}

func TestSourcesNotAskedSendsNoHeaderAndAnswersWithoutFieldSources(t *testing.T) {
	res, seen := runShape(t, shapeCases(t)[0], false, false)
	if len(seen) != 1 || seen[0] != "" || res.FieldSources != nil {
		t.Fatalf("seen %q sources %+v", seen, res.FieldSources)
	}
}

// an older Loki ignores the header and answers [ts, line] with every label on the stream: the lines read, no badges
func TestSourcesAskedOfALokiThatAnswersTwoElementsGivesNoFields(t *testing.T) {
	res, seen := runShape(t, shapeCases(t)[0], true, true)
	lines := res.Lines
	if len(seen) != 1 || seen[0] != "categorize-labels" || len(lines) == 0 {
		t.Fatalf("seen %q, %d lines", seen, len(lines))
	}
	if res.FieldSources != nil {
		t.Fatalf("sources %+v", res.FieldSources)
	}
	for _, l := range lines {
		if l.Namespace == "" || l.Line == "" {
			t.Fatalf("line %+v", l)
		}
	}
}

// the two readings of a value: by hand (lokiValue.UnmarshalJSON and categorizedOf) and by the general decoder
func referenceValue(b []byte) (ts, line string, meta, parsed map[string]string, err error) {
	var parts []json.RawMessage
	if err = json.Unmarshal(b, &parts); err != nil {
		return
	}
	if len(parts) > 0 {
		if err = json.Unmarshal(parts[0], &ts); err != nil {
			return
		}
	}
	if len(parts) > 1 {
		if err = json.Unmarshal(parts[1], &line); err != nil {
			return
		}
	}
	if len(parts) > 2 {
		var extra categorizedExtra
		if json.Unmarshal(parts[2], &extra) == nil {
			meta, parsed = extra.Meta, extra.Parsed
		}
	}
	return
}

func TestLokiValueByHandReadsAsTheGeneralDecoderDoes(t *testing.T) {
	cases := []string{
		`["1","a"]`,
		`["1","a",{"structuredMetadata":{"k":"v"},"parsed":{"p":"q"}}]`,
		`["1","a",{"parsed":{"p":"q"},"structuredMetadata":{"k":"v"}}]`,
		`["1","a",{"structuredMetadata":{},"parsed":{}}]`,
		`["1","a",{}]`,
		`["1","a",{"structuredMetadata":{"k":"v"}}]`,
		`["1","a",{"other":{"k":"v"},"parsed":{"p":"q"}}]`,
		`["1","a",{"structuredMetadata":{"k":"v"},"parsed":{"p":"q"},"extra":1}]`,
		`["1","a",null]`,
		`["1","a",5]`,
		`["1","a","x"]`,
		`["1","a",[1,2]]`,
		`["1","a",{"structuredMetadata":{"n":5},"parsed":{"p":"q"}}]`,
		`["1","a",{"structuredMetadata":null,"parsed":{"p":"q"}}]`,
		`[ "1" , "a" , { "structuredMetadata" : { "k" : "v" } , "parsed" : { } } ]`,
		`["1","a \"quoted\" \u00e9\n",{"structuredMetadata":{"k\"x":"v\\w"},"parsed":{}}]`,
		`["1","a",{"structuredMetadata":{"k":"v"},"parsed":{"p":"q"}},"fourth"]`,
		`["1"]`,
		`[]`,
	}
	for _, in := range cases {
		var v lokiValue
		err := v.UnmarshalJSON([]byte(in))
		ts, line, meta, parsed, rerr := referenceValue([]byte(in))
		if (err != nil) != (rerr != nil) {
			t.Fatalf("%s: error %v, reference %v", in, err, rerr)
		}
		if err != nil {
			continue
		}
		var gm, gp map[string]string
		if len(v.Extra) > 0 {
			gm, gp = categorizedOf(v.Extra, map[string]string{})
		}
		if v.TS != ts || v.Line != line || !reflect.DeepEqual(gm, meta) || !reflect.DeepEqual(gp, parsed) {
			t.Fatalf("%s: by hand %q %q %v %v, reference %q %q %v %v", in, v.TS, v.Line, gm, gp, ts, line, meta, parsed)
		}
	}
}

// What a read keeps of the names it saw is its own: a thousand different 16 KiB parsed keys leave nothing behind once the
// read is over (the names were once kept for the whole process).
func TestReadCategorizedKeepsNoFieldNameAfterTheRead(t *testing.T) {
	pad := strings.Repeat("k", 16<<10)
	// other names in each read, so a name kept from the first would show
	bodyOf := func(read int) []byte {
		var b strings.Builder
		b.WriteString(`{"status":"success","data":{"resultType":"streams","encodingFlags":["categorize-labels"],"result":[`)
		for i := 0; i < 1000; i++ {
			if i > 0 {
				b.WriteString(",")
			}
			fmt.Fprintf(&b, `{"stream":{"k8s_namespace_name":"shop"},"values":[["%d","x",{"structuredMetadata":{},"parsed":{"%s%d_%d":"v"}}]]}`, 1797160527297805597+i, pad, read, i)
		}
		b.WriteString(`]}}`)
		return []byte(b.String())
	}
	bodies := [][]byte{bodyOf(1), bodyOf(2)}
	heap := func() uint64 {
		runtime.GC()
		runtime.GC()
		var m runtime.MemStats
		runtime.ReadMemStats(&m)
		return m.HeapAlloc
	}
	read := func(n int) int {
		var lr lokiAnswer[lokiValue]
		if err := json.Unmarshal(bodies[n], &lr); err != nil {
			t.Fatal(err)
		}
		var res Result
		(&loki{cfg: testConfig("x")}).readCategorized(&res, lr)
		return len(res.FieldSources.Parsed)
	}
	read(0) // the first read warms what the runtime keeps for itself
	before := heap()
	if n := read(1); n != MaxSourceKeys {
		t.Fatalf("parsed keys %d, want the %d most", n, MaxSourceKeys)
	}
	after := heap()
	runtime.KeepAlive(bodies)
	if after > before+(2<<20) {
		t.Fatalf("heap %d B before the read, %d B after: %d B kept", before, after, after-before)
	}
}

// The cost of a panel's read of Loki, 1,000 lines of the real shape (a trace ID in the metadata): the reading as it was
// before sources (BenchmarkLokiReadPlain) and the one that asks for them (BenchmarkLokiReadSources).
func benchBody(cat bool) []byte {
	var b strings.Builder
	b.WriteString(`{"status":"success","data":{"resultType":"streams",`)
	if cat {
		b.WriteString(`"encodingFlags":["categorize-labels"],`)
	}
	b.WriteString(`"result":[`)
	// as the real answer: a stream a pod, a line or a few in each
	for i := 0; i < 1000; i++ {
		if i > 0 {
			b.WriteString(",")
		}
		stream := fmt.Sprintf(`"k8s_cluster_name":"kubeast","k8s_namespace_name":"shop","k8s_pod_name":"web-%d","k8s_container_name":"api","service_name":"web"`, i)
		meta := fmt.Sprintf(`"detected_level":"error","scope_name":"shop","severity_text":"ERROR","trace_id":"%032x","span_id":"%016x"`, i+1, i+1)
		if cat {
			fmt.Fprintf(&b, `{"stream":{%s},"values":[["%d","GET /orders/%d 200",{"structuredMetadata":{%s},"parsed":{}}]]}`, stream, 1797160527297805597+i, i, meta)
		} else {
			fmt.Fprintf(&b, `{"stream":{%s,%s},"values":[["%d","GET /orders/%d 200"]]}`, stream, meta, 1797160527297805597+i, i)
		}
	}
	b.WriteString(`]}}`)
	return []byte(b.String())
}

func benchLoki(b *testing.B, cfg Config) *loki { traceCfg(b, &cfg, true); return &loki{cfg: cfg} }

func BenchmarkLokiReadPlain(b *testing.B) {
	body, l := benchBody(false), benchLoki(b, testConfig("x"))
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		var lr lokiAnswer[[2]string]
		if err := json.Unmarshal(body, &lr); err != nil {
			b.Fatal(err)
		}
		res := Result{Lines: []Line{}}
		for _, s := range lr.Data.Result {
			for _, v := range s.Values {
				res.Lines = append(res.Lines, l.line(1, v[1], s.Stream))
			}
		}
		if len(res.Lines) != 1000 {
			b.Fatalf("%d lines", len(res.Lines))
		}
	}
}

func BenchmarkLokiReadSources(b *testing.B) {
	body, l := benchBody(true), benchLoki(b, testConfig("x"))
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		var lr lokiAnswer[lokiValue]
		if err := json.Unmarshal(body, &lr); err != nil {
			b.Fatal(err)
		}
		res := Result{Lines: []Line{}}
		l.readCategorized(&res, lr)
		if len(res.Lines) != 1000 {
			b.Fatalf("%d lines", len(res.Lines))
		}
	}
}
