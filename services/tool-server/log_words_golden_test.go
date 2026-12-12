package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
	"testing"
)

// The words of the log tools, recorded at the commit before the log store kind was read (UPDATE_LOG_WORDS=1 writes
// testdata/log-words-golden/ there): with LOG_SEARCH_BACKEND unset or loki each is the same bytes.

const logWordsDir = "testdata/log-words-golden/"

func logWordsSnapshot(t *testing.T) map[string]string {
	t.Helper()
	out := map[string]string{}
	hint := func(name, body string, args map[string]interface{}, call func(map[string]interface{}) (string, error), key string) {
		fakeK8sService(t, func(r *http.Request) (int, string) { return 200, body })
		raw, err := call(args)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		v, _ := decode(t, raw)[key].(string)
		out[name] = v
	}
	query := func(args map[string]interface{}) (string, error) {
		return handleLokiQuery(ctxFor("c1"), args, bearer())
	}
	labels := func(args map[string]interface{}) (string, error) {
		return handleLokiLabels(ctxFor("c1"), args, bearer())
	}
	patterns := func(args map[string]interface{}) (string, error) {
		return handleLokiPatterns(ctxFor("c1"), args, bearer())
	}

	lines := make([]string, 120)
	for i := range lines {
		lines[i] = fmt.Sprintf(`{"line":"l%d"}`, i)
	}
	hint("query_cut", `{"resultType":"streams","lines":[`+strings.Join(lines, ",")+`]}`, map[string]interface{}{"logql": `{app="web"}`, "limit": 50}, query, "hint")
	hint("query_no_line", `{"resultType":"streams","lines":[]}`, map[string]interface{}{"logql": `{app="nope"}`}, query, "hint")
	hint("query_no_series", `{"resultType":"matrix","series":[]}`, map[string]interface{}{"logql": `count_over_time({app="nope"}[5m])`}, query, "hint")
	hint("labels_cut", `{"label":"k8s_pod_name","values":["a"],"truncated":true}`, map[string]interface{}{"label": "k8s_pod_name"}, labels, "hint")
	hint("labels_none", `{"values":[]}`, map[string]interface{}{}, labels, "hint")
	hint("patterns_none", `{"patterns":[],"total":0}`, map[string]interface{}{"selector": `{app="web"}`}, patterns, "hint")
	var many []string
	for i := 0; i < 25; i++ {
		many = append(many, fmt.Sprintf(`{"pattern":"p%d","samples":[],"count":%d}`, i, 100-i))
	}
	hint("patterns_cut", `{"patterns":[`+strings.Join(many, ",")+`],"total":25}`, map[string]interface{}{"selector": `{app="web"}`}, patterns, "hint")

	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 404, `{"detail":"log patterns not served by this log store"}`
	})
	raw, err := patterns(map[string]interface{}{"selector": `{app="web"}`})
	if err != nil {
		t.Fatal(err)
	}
	out["patterns_alternative"], _ = decode(t, raw)["alternative"].(string)

	out["past_reads_shop"], out["past_reads_all"], out["past_reads_bad"] = pastReads("shop"), pastReads(""), pastReads("Bad_NS")
	out["check_logql_error"] = checkLogQL("logql", strings.Repeat("x", 5000)).Error()
	for _, name := range []string{"logsearch", "loki_query", "loki_labels", "loki_patterns"} {
		out["mcp_"+name] = buildToolRegistry()[name].Description
	}
	return out
}

func logWordsRun(t *testing.T, file string, env map[string]string) {
	t.Helper()
	for k, v := range env {
		t.Setenv(k, v)
	}
	got, err := json.MarshalIndent(logWordsSnapshot(t), "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	got = append(got, '\n')
	if os.Getenv("UPDATE_LOG_WORDS") == "1" {
		if err := os.MkdirAll(logWordsDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(logWordsDir+file, got, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(logWordsDir + file)
	if err != nil {
		t.Fatal(err)
	}
	if string(want) != string(got) {
		t.Fatalf("%s changed:\n%s", file, got)
	}
}

func TestLogWordsGolden_BackendUnset(t *testing.T) {
	t.Setenv("LOG_SEARCH_BACKEND", "")
	logWordsRun(t, "unset.json", nil)
}

func TestLogWordsGolden_Loki(t *testing.T) {
	logWordsRun(t, "loki.json", map[string]string{"LOG_SEARCH_BACKEND": "loki"})
}
