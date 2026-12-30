package logsearch

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

var labelBase = time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)

type lokiStream struct {
	labels map[string]string
	values [][]any
}

// value is a categorized value at second i after labelBase; meta and parsed may be nil.
func value(i int, line string, meta, parsed map[string]string) []any {
	v := []any{fmt.Sprint(labelBase.Add(time.Duration(i) * time.Second).UnixNano()), line}
	if meta != nil || parsed != nil {
		v = append(v, map[string]any{"structuredMetadata": meta, "parsed": parsed})
	}
	return v
}

func lokiBody(tb testing.TB, categorized bool, streams ...lokiStream) []byte {
	tb.Helper()
	result := []map[string]any{}
	for _, s := range streams {
		result = append(result, map[string]any{"stream": s.labels, "values": s.values})
	}
	data := map[string]any{"resultType": "streams", "result": result}
	if categorized {
		data["encodingFlags"] = []string{categorizeFlag}
	}
	b, err := json.Marshal(map[string]any{"status": "success", "data": data})
	if err != nil {
		tb.Fatal(err)
	}
	return b
}

// a store that answers body and counts what it was asked
func labelStore(tb testing.TB, body []byte) (*httptest.Server, *atomic.Int32) {
	tb.Helper()
	var asked atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		asked.Add(1)
		_, _ = w.Write(body)
	}))
	tb.Cleanup(srv.Close)
	return srv, &asked
}

func readLabels(tb testing.TB, cfg Config, query string, limit int, sources bool) Result {
	tb.Helper()
	s, err := New(cfg)
	if err != nil {
		tb.Fatal(err)
	}
	res, err := s.Query(context.Background(), QueryRequest{Cluster: "self", Query: query, Start: labelBase.Add(-time.Hour), End: labelBase.Add(time.Hour), Limit: limit, Forward: true, Sources: sources})
	if err != nil {
		tb.Fatal(err)
	}
	return res
}

func readLoki(tb testing.TB, body []byte, limit int, sources bool) (Result, int32) {
	tb.Helper()
	srv, asked := labelStore(tb, body)
	res := readLabels(tb, testConfig(srv.URL), `{app="web"}`, limit, sources)
	return res, asked.Load()
}

func readVL(tb testing.TB, body string, sources bool) (Result, int32) {
	tb.Helper()
	srv, asked := labelStore(tb, []byte(body))
	res := readLabels(tb, vlConfig(srv.URL), "error", 100, sources)
	return res, asked.Load()
}

func TestSourcesGiveEachLineItsLevelStreamAndFields(t *testing.T) {
	a := map[string]string{"k8s_namespace_name": "shop", "app": "web"}
	b := map[string]string{"k8s_namespace_name": "shop", "app": "worker", "level": "warn"}
	body := lokiBody(t, true,
		lokiStream{a, [][]any{value(0, "one", map[string]string{"detected_level": "info", "app": "meta-app"}, map[string]string{"msg": "hi"})}},
		lokiStream{b, [][]any{value(1, "two", nil, nil), value(3, "four", nil, map[string]string{"level": "error"})}},
		// the same set again in another stream of the answer
		lokiStream{a, [][]any{value(2, "three", nil, map[string]string{"severity": "Informational"})}},
	)
	res, asked := readLoki(t, body, 100, true)
	if asked != 1 {
		t.Fatalf("store asked %d times", asked)
	}
	if !reflect.DeepEqual(res.Streams, []map[string]string{a, b}) || res.LabelsCut {
		t.Fatalf("streams %v cut %v", res.Streams, res.LabelsCut)
	}
	type got struct {
		line, level string
		stream      int
		fields      map[string]string
	}
	var lines []got
	for _, l := range res.Lines {
		lines = append(lines, got{l.Line, l.Level, *l.Stream, l.Fields})
	}
	want := []got{
		// app is the stream's, so the metadata's is not a field
		{"one", "info", 0, map[string]string{"detected_level": "info", "msg": "hi"}},
		{"two", "warn", 1, nil},
		{"three", "Informational", 0, map[string]string{"severity": "Informational"}},
		// the stream's label comes before the parsed field of the same name
		{"four", "warn", 1, nil},
	}
	if !reflect.DeepEqual(lines, want) {
		t.Fatalf("lines %+v", lines)
	}
}

func TestLineLevelOrder(t *testing.T) {
	long := strings.Repeat("x", maxLevelValue+1)
	for _, c := range []struct {
		name string
		l    levelLine
		want string
	}{
		{"detected_level before level", levelLine{label: map[string]string{"level": "info"}, meta: map[string]string{"detected_level": "error"}}, "error"},
		{"level before lvl", levelLine{label: map[string]string{"lvl": "info"}, field: map[string]string{"level": "error"}}, "error"},
		{"detected_level before lvl", levelLine{label: map[string]string{"lvl": "info"}, meta: map[string]string{"detected_level": "warn"}}, "warn"},
		{"loglevel", levelLine{field: map[string]string{"loglevel": "3"}}, "3"},
		{"lvl before loglevel", levelLine{field: map[string]string{"loglevel": "info", "lvl": "warn"}}, "warn"},
		{"metadata before field", levelLine{meta: map[string]string{"level": "warn"}, field: map[string]string{"level": "info"}}, "warn"},
		{"emergency", levelLine{field: map[string]string{"severity": "Emergency"}}, "Emergency"},
		{"eror", levelLine{field: map[string]string{"severity": "eror"}}, "eror"},
		{"dbug", levelLine{field: map[string]string{"severity": "dbug"}}, "dbug"},
		{"information", levelLine{field: map[string]string{"severity": "Information"}}, "Information"},
		{"informational", levelLine{field: map[string]string{"Level": "informational"}}, "informational"},
		{"label before metadata", levelLine{label: map[string]string{"level": "warn"}, meta: map[string]string{"level": "info"}}, "warn"},
		{"unknown passes", levelLine{meta: map[string]string{"detected_level": "unknown", "level": "debug"}}, "debug"},
		{"empty passes", levelLine{label: map[string]string{"level": ""}, meta: map[string]string{"lvl": "trace"}}, "trace"},
		{"long passes", levelLine{label: map[string]string{"level": long}, meta: map[string]string{"lvl": "trace"}}, "trace"},
		{"another name", levelLine{field: map[string]string{"log.severity": "CRIT"}}, "CRIT"},
		{"another name with no level word", levelLine{field: map[string]string{"compression_level": "9", "severity": "high"}}, ""},
		{"none", levelLine{field: map[string]string{"msg": "error"}}, ""},
		{"severity number", levelLine{field: map[string]string{"severity": "3"}}, "3"},
		{"severity text number", levelLine{meta: map[string]string{"x.Severity_text": "0"}}, "0"},
		{"severity 8", levelLine{field: map[string]string{"severity": "8"}}, ""},
		{"severity 03", levelLine{field: map[string]string{"severity": "03"}}, ""},
		{"number of another name", levelLine{field: map[string]string{"compression_level": "1"}}, ""},
		{"level before a severity number", levelLine{label: map[string]string{"severity": "3"}, field: map[string]string{"level": "warn"}}, "warn"},
		{"a word of an earlier name", levelLine{field: map[string]string{"severity": "3", "app_level": "info"}}, "info"},
		{"a number of an earlier name", levelLine{field: map[string]string{"severity": "3", "x_level": "info"}}, "3"},
	} {
		if got := lineLevel(c.l); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

// What a line holds until the answer is made is at the caps, and its level was read before them.
func TestAKeptLineIsAtTheCaps(t *testing.T) {
	fields := numbered(100, "a", strings.Repeat("v", 10*maxLineValue))
	fields["level"] = "warn" // past the first 60 names
	src := keptLine(levelLine{field: fields}, keptSet(map[string]string{"app": strings.Repeat("w", 10*maxLineValue)}))
	if src.level != "warn" || len(src.fields) != maxLineNames || !src.cut || len(src.fields["a000"]) != maxLineValue+len("…") || len(src.set.labels["app"]) != maxLineValue+len("…") {
		t.Fatalf("level %q, %d fields, cut %v", src.level, len(src.fields), src.cut)
	}
}

// Metadata comes before a parsed field of the same name.
func TestAFieldIsTheMetadatasBeforeTheParsers(t *testing.T) {
	res, _ := readLoki(t, lokiBody(t, true, lokiStream{map[string]string{"app": "web"}, [][]any{value(0, "x", map[string]string{"k": "meta"}, map[string]string{"k": "parsed"})}}), 100, true)
	if !reflect.DeepEqual(res.Lines[0].Fields, map[string]string{"k": "meta"}) {
		t.Fatalf("%+v", res.Lines[0].Fields)
	}
}

// The _stream values of the answers a real VictoriaLogs gave (testdata/victorialogs) are all read.
func TestRecordedVictoriaLogsStreamsAreRead(t *testing.T) {
	files, err := filepath.Glob("testdata/victorialogs/*.json")
	if err != nil {
		t.Fatal(err)
	}
	read := 0
	for _, path := range files {
		b, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var file vlCaseFile
		if json.Unmarshal(b, &file) != nil {
			continue
		}
		for _, ex := range file.Exchanges {
			for _, raw := range strings.Split(ex.Body, "\n") {
				var f map[string]string
				if json.Unmarshal([]byte(raw), &f) != nil || f["_stream"] == "" || f["_stream"] == "{}" {
					continue
				}
				names, ok := vlStreamNames(f["_stream"], f)
				if !ok || len(names) == 0 {
					t.Errorf("%s: %q not read", path, f["_stream"])
				}
				read++
			}
		}
	}
	if read == 0 {
		t.Fatal("no recorded _stream")
	}
}

// VictoriaLogs' labels are made after the limit too.
func TestVictoriaLogsLabelsAreMadeAfterTheLimit(t *testing.T) {
	body := `{"_time":"2026-01-02T03:04:05Z","_msg":"late","_stream":"{app=\"late\"}","app":"late"}
{"_time":"2026-01-02T03:04:01Z","_msg":"early","_stream":"{app=\"early\"}","app":"early"}
`
	srv, _ := labelStore(t, []byte(body))
	res := readLabels(t, vlConfig(srv.URL), "error", 1, true)
	if len(res.Lines) != 1 || res.Lines[0].Line != "early" || !reflect.DeepEqual(res.Streams, []map[string]string{{"app": "early"}}) {
		t.Fatalf("%+v %+v", res.Lines, res.Streams)
	}
}

// A Loki without categorized labels: its one set is the stream's and there are no fields.
func TestSourcesOfAnUncategorizedAnswerKeepTheSetWhole(t *testing.T) {
	labels := map[string]string{"k8s_namespace_name": "shop", "detected_level": "error", "trace_id": "abc"}
	res, _ := readLoki(t, lokiBody(t, false, lokiStream{labels, [][]any{value(0, "x", nil, nil)}}), 100, true)
	if !reflect.DeepEqual(res.Streams, []map[string]string{labels}) || res.Lines[0].Level != "error" || *res.Lines[0].Stream != 0 || res.Lines[0].Fields != nil {
		t.Fatalf("%+v %+v", res.Streams, res.Lines)
	}
}

// Without sources the answer is byte for byte what it was.
func TestAnswerWithoutSourcesIsUnchanged(t *testing.T) {
	stream := map[string]string{"k8s_namespace_name": "shop", "k8s_pod_name": "web-0", "k8s_container_name": "api", "level": "warn", "app": "web"}
	res, _ := readLoki(t, lokiBody(t, false, lokiStream{stream, [][]any{value(0, "boom", nil, nil)}}), 100, false)
	b, _ := json.Marshal(res)
	want := `{"lines":[{"ts":"2026-01-02T03:04:05Z","namespace":"shop","pod":"web-0","container":"api","line":"boom"}],"truncated":false,"oldest":"2026-01-02T03:04:05Z","newest":"2026-01-02T03:04:05Z","bytes":0,"effectiveQuery":"{k8s_cluster_name=\"kubeast\", k8s_namespace_name=~\".+\", app=\"web\"}"}`
	if string(b) != want {
		t.Errorf("loki:\n%s", b)
	}
	body := `{"_time":"2026-01-02T03:04:05Z","_msg":"boom","_stream":"{app=\"web\"}","app":"web","level":"warn","k8s.namespace.name":"shop","k8s.pod.name":"web-0","k8s.container.name":"api"}` + "\n"
	res, _ = readVL(t, body, false)
	b, _ = json.Marshal(res)
	want = `{"lines":[{"ts":"2026-01-02T03:04:05Z","namespace":"shop","pod":"web-0","container":"api","line":"boom"}],"truncated":false,"oldest":"2026-01-02T03:04:05Z","newest":"2026-01-02T03:04:05Z","bytes":0,"effectiveQuery":"extra_stream_filters=_stream:{\"k8s.cluster.name\"=\"kubeast\",\"k8s.namespace.name\"=~\".+\"} query=error","backend":"victorialogs"}`
	if string(b) != want {
		t.Errorf("victorialogs:\n%s", b)
	}
}

func numbered(n int, prefix, value string) map[string]string {
	m := map[string]string{}
	for i := range n {
		m[fmt.Sprintf("%s%03d", prefix, i)] = value
	}
	return m
}

func TestLineLabelNamesAndValuesAreCapped(t *testing.T) {
	long := strings.Repeat("가", maxLineValue+100)
	stream := numbered(80, "l", long)
	res, _ := readLoki(t, lokiBody(t, true, lokiStream{stream, [][]any{value(0, "x", map[string]string{"level": "warn"}, nil)}}), 100, true)
	got := res.Streams[0]
	if len(got) != maxLineNames || got["l000"] != strings.Repeat("가", maxLineValue)+"…" || got["l059"] == "" || got["l060"] != "" || !res.LabelsCut {
		t.Fatalf("%d names, cut %v", len(got), res.LabelsCut)
	}
	// the stream took every name; the level is written all the same
	if res.Lines[0].Fields != nil || res.Lines[0].Level != "warn" {
		t.Fatalf("%+v", res.Lines[0])
	}
	// stream and fields together
	res, _ = readLoki(t, lokiBody(t, true, lokiStream{numbered(50, "l", "v"), [][]any{value(0, "x", nil, numbered(20, "f", "v"))}}), 100, true)
	if n := len(res.Lines[0].Fields); n != 10 || !res.LabelsCut {
		t.Fatalf("%d fields, cut %v", n, res.LabelsCut)
	}
	// nothing left out: a long value alone does not say so
	res, _ = readLoki(t, lokiBody(t, true, lokiStream{map[string]string{"a": long}, [][]any{value(0, "x", nil, nil)}}), 100, true)
	if res.LabelsCut {
		t.Fatal("a cut value is not a label left out")
	}
}

// added is what sources added to the answer, in bytes.
func added(tb testing.TB, res Result) int {
	tb.Helper()
	bare := res
	bare.Streams, bare.LabelsCut, bare.Lines = nil, false, slices.Clone(res.Lines)
	for i := range bare.Lines {
		bare.Lines[i].Level, bare.Lines[i].Stream, bare.Lines[i].Fields = "", nil, nil
	}
	return jsonSize(res) - jsonSize(bare)
}

func TestAddedMembersStayUnderTheirBytes(t *testing.T) {
	wide := numbered(40, "l", strings.Repeat("v", 400))
	var streams []lokiStream
	for i := range 300 {
		own := maps.Clone(wide)
		own["n"] = fmt.Sprint(i)
		streams = append(streams, lokiStream{own, [][]any{value(i, "x", map[string]string{"level": "info"}, numbered(15, "f", strings.Repeat("w", 400)))}})
	}
	res, _ := readLoki(t, lokiBody(t, true, streams...), 1000, true)
	if n := added(t, res); n > maxAddedBytes || n < maxAddedBytes-20<<10 {
		t.Fatalf("added %d bytes", n)
	}
	if n := jsonSize(res.Streams); n > maxStreams || n < maxStreams-20<<10 || !res.LabelsCut {
		t.Fatalf("streams %d bytes, cut %v", n, res.LabelsCut)
	}
	// once a kind is full nothing later of that kind is written, and every line keeps its level
	noStream, noFields := false, false
	for i, l := range res.Lines {
		if l.Level != "info" || noStream && l.Stream != nil || noFields && l.Fields != nil {
			t.Fatalf("line %d: %q %v %d", i, l.Level, l.Stream, len(l.Fields))
		}
		noStream, noFields = l.Stream == nil, l.Fields == nil
	}
	if !noStream || !noFields {
		t.Fatal("nothing was left out")
	}
}

// The labels are those of the lines the answer keeps, not of the ones past the limit.
func TestLabelsAreMadeAfterTheLimit(t *testing.T) {
	body := lokiBody(t, true,
		lokiStream{map[string]string{"app": "late"}, [][]any{value(5, "late", nil, nil)}},
		lokiStream{map[string]string{"app": "early"}, [][]any{value(1, "early", nil, nil)}},
	)
	res, _ := readLoki(t, body, 1, true)
	if len(res.Lines) != 1 || res.Lines[0].Line != "early" || !reflect.DeepEqual(res.Streams, []map[string]string{{"app": "early"}}) || *res.Lines[0].Stream != 0 {
		t.Fatalf("%+v %+v", res.Lines, res.Streams)
	}
}

func TestVictoriaLogsSourcesSplitTheStreamFromTheFields(t *testing.T) {
	line := func(sec int, stream string) string {
		s := fmt.Sprintf(`{"_time":"2026-01-02T03:04:%02dZ","_msg":"m","_stream_id":"0","app":"web","k8s.pod.name":"web-0","user":"a\"b,c","severity":"error"`, sec)
		if stream != "" {
			b, _ := json.Marshal(stream)
			s += `,"_stream":` + string(b)
		}
		return s + "}\n"
	}
	all := map[string]string{"app": "web", "k8s.pod.name": "web-0", "user": `a"b,c`, "severity": "error"}
	res, asked := readVL(t, line(1, `{app="web",k8s.pod.name="web-0"}`)+line(2, `{"app"="web",user="a\"b,c"}`), true)
	if asked != 1 {
		t.Fatalf("store asked %d times", asked)
	}
	want := []map[string]string{{"app": "web", "k8s.pod.name": "web-0"}, {"app": "web", "user": `a"b,c`}}
	if !reflect.DeepEqual(res.Streams, want) {
		t.Fatalf("streams %v", res.Streams)
	}
	if f := res.Lines[0].Fields; !reflect.DeepEqual(f, map[string]string{"user": `a"b,c`, "severity": "error"}) || res.Lines[0].Level != "error" {
		t.Fatalf("%+v", res.Lines[0])
	}
	// no _stream, an empty one, and ones that are not read: no streams, every field not starting with "_"
	for _, bad := range []string{"", "{}", "web", `{app=web}`, `{app="other"}`, `{gone="x"}`, `{app="web" user="x"}`, `{app="web"`} {
		res, _ := readVL(t, line(1, bad), true)
		if res.Streams != nil || res.Lines[0].Stream != nil || !reflect.DeepEqual(res.Lines[0].Fields, all) || res.Lines[0].Level != "error" {
			t.Errorf("%q: %v %+v", bad, res.Streams, res.Lines[0])
		}
	}
}

func TestAVictoriaLogsReadKeepsNoStreamItCut(t *testing.T) {
	const n, size = 50, 100_000
	var b strings.Builder
	for i := range n {
		url := fmt.Sprintf("%d-%s", i, strings.Repeat("v", size))
		line, err := json.Marshal(map[string]string{"_time": labelBase.Add(time.Duration(i) * time.Microsecond).Format(time.RFC3339Nano), "_msg": "x",
			"app": "a", "url": url, "_stream": fmt.Sprintf(`{app="a",url="%s"}`, url)})
		if err != nil {
			t.Fatal(err)
		}
		b.Write(line)
		b.WriteByte('\n')
	}
	srv, _ := labelStore(t, []byte(b.String()))
	heap := func() int64 {
		runtime.GC()
		runtime.GC()
		var m runtime.MemStats
		runtime.ReadMemStats(&m)
		return int64(m.HeapAlloc)
	}
	before := heap()
	res := readLabels(t, vlConfig(srv.URL), "x", n, true)
	held := heap() - before
	if len(res.Lines) != n || len(res.Streams) != n || res.Streams[0]["app"] != "a" {
		t.Fatalf("lines %d streams %d", len(res.Lines), len(res.Streams))
	}
	// the streams hold 5 MB; what is kept of them is under 100 KB
	if held > 1<<20 {
		t.Errorf("the result holds %d bytes", held)
	}
	runtime.KeepAlive(res)
}
