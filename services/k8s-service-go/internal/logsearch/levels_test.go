package logsearch

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"
)

func readCases(t *testing.T, path string, into any) {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(b, into); err != nil {
		t.Fatal(err)
	}
}

func TestLevelNameCases(t *testing.T) {
	var cases []struct {
		Name  string
		Level bool
	}
	readCases(t, "../../../../frontend/src/utils/logLines/levelField.cases.json", &cases)
	for _, c := range cases {
		if got := levelName.MatchString(c.Name); got != c.Level {
			t.Errorf("%q: level name = %v, want %v", c.Name, got, c.Level)
		}
	}
}

// The text filters find what a line writes as its own level and nothing it merely says (the cases of the log view's rule).
func TestTextFiltersOnTheLogLevelCases(t *testing.T) {
	var cases []struct{ Line, Level string }
	readCases(t, "../../../../frontend/src/utils/logLines/logLevel.cases.json", &cases)
	errRe, warnRe := regexp.MustCompile(textPattern(errorWords)), regexp.MustCompile(textPattern(warnWords))
	var hits []string
	for _, c := range cases {
		e, w := errRe.MatchString(c.Line), warnRe.MatchString(c.Line)
		if e && c.Level != "error" || w && c.Level != "warn" {
			t.Errorf("%q is %s: error filter %v, warning filter %v", c.Line, c.Level, e, w)
		}
		if e || w {
			hits = append(hits, c.Line)
		}
	}
	for _, line := range []string{
		`level=warn msg="disk 91% full"`, `{"level":"error","msg":"boom"}`, "[ERROR] boom", "FATAL: could not open file",
		"severity: WARNING quota nearly used", "E1209 10:31:05.123456 4 main.go:77] connection lost", "W1209 10:31:05.123456 4 main.go:77] slow",
	} {
		if !strings.Contains(strings.Join(hits, "\n"), line) {
			t.Errorf("not found by either filter: %q", line)
		}
	}
	for line, want := range map[string]bool{
		"2026-12-27T01:02:03.000Z ERROR boom": true, "2026-12-27 01:02:03,123 ERROR boom": true, "no error": false,
		"the request ended with no ERROR": true, "E_ERRORS=0": false, "TERROR": false, "log_level=info msg=ok": false, "level=ERR x": true,
	} {
		if errRe.MatchString(line) != want {
			t.Errorf("%q: error filter = %v", line, !want)
		}
	}
}

func TestTextFiltersReadTheCommonShapes(t *testing.T) {
	errRe := regexp.MustCompile(textPattern(errorWords))
	for _, line := range []string{
		"12:00:00.000 [main] ERROR c.e.Foo - boom",
		"2026-12-27 01:02:03,123 - root - ERROR - boom",
		"\x1b[31mERROR\x1b[0m boom",
		"[2026-12-27 01:02:03] production.ERROR: boom",
	} {
		if !errRe.MatchString(line) {
			t.Errorf("not found: %q", line)
		}
	}
}

func lines(n int, l levelLine) []levelLine {
	out := make([]levelLine, n)
	for i := range out {
		out[i] = l
	}
	return out
}

func TestLevelNameIsTheOneMostLinesHave(t *testing.T) {
	// the names are the store's, whatever they are called
	for _, c := range []struct{ a, b string }{{"severity_text", "app_level"}, {"lvl", "detected_level"}, {"zz_severity", "aa_level"}} {
		sample := append(lines(3, levelLine{meta: map[string]string{c.a: "warn"}}), lines(7, levelLine{meta: map[string]string{c.b: "info", "trace_id": "x"}})...)
		got, _ := levelsOf(sample, false, labelName)
		if got.Name != c.b || got.WithLevel != 7 || got.Lines != 10 || got.Kind != "metadata" || got.Filters["error"] != "| "+c.b+`=~"(?i)(error|err|fatal|panic|critical|crit|emerg|alert)"` {
			t.Errorf("%v: %+v", c, got)
		}
		if want := []string{c.a, c.b, "trace_id"}; len(got.MetadataNames) != len(want) {
			t.Errorf("%v: metadata names %v", c, got.MetadataNames)
		}
	}
	// the same count: a label before metadata
	got, _ := levelsOf(lines(4, levelLine{label: map[string]string{"level": "info"}, meta: map[string]string{"detected_level": "info"}}), false, labelName)
	if got.Name != "level" || got.Kind != "label" {
		t.Errorf("tie: %+v", got)
	}
}

// A numbered level, or the level of something else, on every line does not hide the name that holds level words.
func TestLevelNameIsTheOneWithLevelWords(t *testing.T) {
	for _, c := range []struct {
		other levelLine
		lines int
	}{
		{levelLine{label: map[string]string{"level": "50"}}, 100},
		{levelLine{label: map[string]string{"compression_level": "6"}}, 88},
	} {
		var sample []levelLine
		for i := 0; i < 100; i++ {
			l := levelLine{label: c.other.label}
			if i < c.lines {
				l.meta = map[string]string{"zz_severity": "error"}
			}
			sample = append(sample, l)
		}
		got, _ := levelsOf(sample, false, labelName)
		if got.Name != "zz_severity" || got.WithLevel != c.lines || len(got.Unclassified) != 0 {
			t.Errorf("%v: %+v", c.other.label, got)
		}
	}
	// no name holds a level word: the one most lines have, its values unclassified
	got, _ := levelsOf(append(lines(2, levelLine{label: map[string]string{"level": "30"}}), levelLine{label: map[string]string{"a_level": "3"}}), false, labelName)
	if got.Name != "level" || !reflect.DeepEqual(got.Unclassified, []string{"30"}) {
		t.Errorf("%+v", got)
	}
}

// No line in an answer the store says may not be whole is not "no line": the level was not read.
func TestLevelsOfAnAnswerThatIsNotWhole(t *testing.T) {
	now := time.Now()
	req := LevelsRequest{LabelsRequest: LabelsRequest{Cluster: "self", Start: now.Add(-time.Hour), End: now}}
	v := newVLStandIn(t, func(w http.ResponseWriter, _ *http.Request) { w.Header().Set("VL-Partial-Response", "true") })
	if got, _, _, err := v.searcher(t, nil).Levels(context.Background(), req); err == nil || got == nil {
		t.Errorf("VictoriaLogs: %+v %v", got, err)
	}
	l := newVLStandIn(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"status":"success","warnings":["an ingester did not answer"],"data":{"resultType":"streams","result":[]}}`))
	})
	s, err := New(Config{Enabled: true, Backend: "loki", URL: l.srv.URL, Labels: Labels{Namespace: "ns", Pod: "p", Container: "c"},
		Clusters: map[string]string{"self": ""}, DefaultRange: time.Hour, MaxRange: time.Hour, MaxLines: 100, Timeout: time.Second, PerUserPerMinute: 9})
	if err != nil {
		t.Fatal(err)
	}
	if got, _, _, err := s.Levels(context.Background(), req); err == nil || got == nil {
		t.Errorf("Loki: %+v %v", got, err)
	}
}

func TestLevelValuesAndWhatCountsAsNone(t *testing.T) {
	var sample []levelLine
	for _, v := range []string{"30", "INFO", "info", "info", "unknown", "", strings.Repeat("x", maxLevelValue+1), "Error"} {
		sample = append(sample, levelLine{label: map[string]string{"level": v}})
	}
	got, _ := levelsOf(sample, false, labelName)
	want := []LevelValue{{"info", 2}, {"30", 1}, {"Error", 1}, {"INFO", 1}}
	if got.Lines != 8 || got.WithLevel != 5 || !reflect.DeepEqual(got.Values, want) || !reflect.DeepEqual(got.Unclassified, []string{"30"}) {
		t.Fatalf("%+v", got)
	}
	none, _ := levelsOf(lines(3, levelLine{label: map[string]string{"level": "unknown"}}), false, labelName)
	if none.Name != "" || none.Kind != "" || none.WithLevel != 0 || len(none.Filters) != 0 || none.TextFilters["error"] == "" || none.Values == nil || none.Unclassified == nil {
		t.Fatalf("%+v", none)
	}
}

// One level written in several ways is one filter: the pattern it holds takes every way.
func TestTheLevelFilterTakesEveryWayOfWritingTheLevel(t *testing.T) {
	var sample []levelLine
	for _, v := range []string{"error", "ERROR", "Err", "info"} {
		sample = append(sample, levelLine{label: map[string]string{"severity": v}})
	}
	got, _ := levelsOf(sample, false, labelName)
	_, quoted, _ := strings.Cut(got.Filters["error"], "=~")
	pattern, err := strconv.Unquote(quoted)
	if err != nil {
		t.Fatalf("%q: %v", got.Filters["error"], err)
	}
	// a label matcher takes the whole value
	whole := regexp.MustCompile("^(?:" + pattern + ")$")
	for v, want := range map[string]bool{"error": true, "ERROR": true, "Err": true, "info": false} {
		if whole.MatchString(v) != want {
			t.Errorf("%s: %q matches = %v, want %v", got.Filters["error"], v, !want, want)
		}
	}
}

func TestKeepNamesKeepsTheFilterNamesAndSaysCut(t *testing.T) {
	var names []string
	for i := 0; i < MaxLabelValues+40; i++ {
		names = append(names, fmt.Sprintf("a_%03d", i))
	}
	want := []string{"app", "k8s_namespace_name", "level", "lvl", "pod", "team_id_of_ours"}
	got, cut := keepNames(append(names, want...), Labels{Cluster: "team_id_of_ours"})
	if !cut || len(got) != MaxLabelValues {
		t.Fatalf("cut=%v len=%d", cut, len(got))
	}
	joined := " " + strings.Join(got, " ") + " "
	for _, n := range want {
		if !strings.Contains(joined, " "+n+" ") {
			t.Errorf("%s was cut", n)
		}
	}
	if !strings.Contains(joined, " a_000 ") || strings.Contains(joined, " a_239 ") {
		t.Errorf("the rest is cut from its end in name order")
	}
}

func TestSelectingPart(t *testing.T) {
	loki := Config{Backend: "loki"}
	for q, want := range map[string]string{
		`{app="web"} |= "secret" | json | user="a"`:                       `{app="web"}`,
		`sum(rate({app="web"} |= "x" [5m])) / sum(rate({app="web"}[5m]))`: `{app="web"}`,
	} {
		if got, err := loki.SelectingPart(q); err != nil || got != want {
			t.Errorf("%s: %q %v", q, got, err)
		}
	}
	if _, err := loki.SelectingPart(`rate({a="1"}[1m]) / rate({a="2"}[1m])`); err == nil {
		t.Error("two selectors were taken")
	}
	vl := vlConfig("http://x")
	for q, want := range map[string]string{
		`{k8s.namespace.name="web"} secret`:                             `{k8s.namespace.name="web"}`,
		`_stream:{app="web"} severity:~"(?i)^(error)$" | stats count()`: `_stream:{app="web"}`,
		`k8s.pod.name:="web-0" user.id:="7" "secret words" _msg:~"tok"`: `k8s.pod.name:="web-0"`,
		`"k8s.namespace.name": web AND error`:                           `"k8s.namespace.name":web`,
		`not {app="web"} -k8s.pod.name:x !{a="b"} secret`:               `-k8s.pod.name:x`,
		`not k8s.pod.name:="web-0" !k8s.namespace.name:web -user.id:7`:  `not k8s.pod.name:="web-0" !k8s.namespace.name:web`,
		`-k8s.pod.name:in(secret | fields k8s.pod.name) not secret`:     `*`,
		`not not k8s.pod.name:x`:                                        `not not k8s.pod.name:x`,
		`not ! k8s.pod.name:x`:                                          `not ! k8s.pod.name:x`,
		`{app="web"}{env="a b|c"} # or {x="y"}` + "\n" + `boom`:         `{app="web"} {env="a b|c"}`,
		`{app="web"} (error or warn)`:                                   `{app="web"}`,
		`k8s.pod.name:in(secret | fields k8s.pod.name)`:                 `*`,
		`{k8s.pod.name in (secret | fields k8s.pod.name)} {app="web"}`:  `{app="web"}`,
		`k8s.pod.name:(secret)`:                                         `*`,
		// a code panel's error filter, its words in front of the pattern
		`k8s.pod.name:="web-0" (severity:~"error" or (_msg:i("severity") (_msg:0 or _msg:3) _msg:~"x"))`: `k8s.pod.name:="web-0"`,
	} {
		if got, err := vl.SelectingPart(q); err != nil || got != want {
			t.Errorf("%s: %q %v, want %q", q, got, err, want)
		}
	}
	for _, q := range []string{`{a="1"} or {b="2"}`, `{a="1"}or{b="2"}`, `secret OR {a="1"}`, `options(x=1) *`, `{a="unterminated`} {
		if got, err := vl.SelectingPart(q); err == nil {
			t.Errorf("%s: taken as %q", q, got)
		}
	}
}

func TestLevelsOfAVictoriaLogsStore(t *testing.T) {
	now := time.Now()
	v := newVLStandIn(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(lineJSON(now, "password=hunter2", "severity", "Error") + lineJSON(now, "ok", "severity", "info") + lineJSON(now, "no level here")))
	})
	s := v.searcher(t, nil)
	req := LevelsRequest{LabelsRequest: LabelsRequest{Cluster: "self", Start: now.Add(-time.Hour), End: now, Namespaces: []string{"apps", "web"}}}
	got, selector, cut, err := s.Levels(context.Background(), req)
	if err != nil || cut {
		t.Fatal(cut, err)
	}
	if got.Lines != 3 || got.WithLevel != 2 || got.Name != "severity" || got.Kind != "field" || len(got.MetadataNames) != 0 ||
		got.Filters["error"] != `severity:~"(?i)^(error|err|fatal|panic|critical|crit|emerg|alert)$"` || !strings.HasPrefix(got.TextFilters["error"], `_msg:~"`) {
		t.Fatalf("%+v", got)
	}
	if b, _ := json.Marshal(got); strings.Contains(string(b), "hunter2") {
		t.Fatalf("a line's text is in the answer: %s", b)
	}
	req.Query = `{app="web"} hunter2 | stats count()`
	if _, selector, _, err = s.Levels(context.Background(), req); err != nil {
		t.Fatal(err)
	}
	sent := v.requests()
	q := sent[len(sent)-1].URL.Query()
	if q.Get("query") != `{app="web"}` || q.Get("limit") != "100" || !strings.Contains(q.Get("extra_stream_filters"), "apps|web") || !strings.Contains(selector, "apps|web") {
		t.Fatalf("sent %v, selector %s", q, selector)
	}
}

// The selector answered is what was read: the grant and the query's selecting part, no filter that was not sent.
func TestVictoriaLogsLevelsAnswerTheSelectorTheyRead(t *testing.T) {
	now := time.Now()
	v := newVLStandIn(t, func(w http.ResponseWriter, _ *http.Request) {})
	s := v.searcher(t, nil)
	req := LevelsRequest{LabelsRequest: LabelsRequest{Cluster: "self", Start: now.Add(-time.Hour), End: now, Namespaces: []string{"apps", "web"}}}
	_, grant, _, err := s.Levels(context.Background(), req)
	if err != nil {
		t.Fatal(err)
	}
	for q, read := range map[string]string{
		`{app="web"} k8s.pod.name:="web-0" severity:="error" secret not k8s.pod.name:x`: `{app="web"} k8s.pod.name:="web-0" not k8s.pod.name:x`,
		`k8s.pod.name:web-0 severity:error`:                                             `k8s.pod.name:web-0`,
		`severity:error secret`:                                                         ``,
	} {
		req.Query = q
		_, selector, _, err := s.Levels(context.Background(), req)
		if err != nil {
			t.Fatal(err)
		}
		sent := v.requests()
		asked := sent[len(sent)-1].URL.Query().Get("query")
		if want := strings.TrimSpace(grant + " " + read); selector != want || read != "" && asked != read {
			t.Errorf("%s: selector %q, want %q; sent %q", q, selector, want, asked)
		}
	}
}

func TestLevelsOfALokiStoreStayInTheGrant(t *testing.T) {
	var sent []string
	v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) {
		sent = append(sent, r.URL.Query().Get("query"))
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"streams","result":[]}}`))
	})
	s, err := New(Config{Enabled: true, Backend: "loki", URL: v.srv.URL, Labels: Labels{Namespace: "ns_of_ours", Pod: "p", Container: "c"},
		Clusters: map[string]string{"self": ""}, DefaultRange: time.Hour, MaxRange: time.Hour, MaxLines: 100, Timeout: time.Second, PerUserPerMinute: 9})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	req := LevelsRequest{LabelsRequest: LabelsRequest{Cluster: "self", Start: now.Add(-time.Hour), End: now, Namespaces: []string{"apps", "web"}}, Query: `{ns_of_ours="secret"} |= "x"`}
	got, selector, _, err := s.Levels(context.Background(), req)
	want := `{ns_of_ours=~"apps|web", ns_of_ours="secret"}`
	if err != nil || got.Lines != 0 || got.Name != "" || selector != want || len(sent) != 1 || sent[0] != want {
		t.Fatalf("%+v %q sent %q %v", got, selector, sent, err)
	}
}
