package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"sort"
	"strings"
	"testing"
)

// The answer is read as plain JSON: it is what the screen and the AI's tools are given.
func labelsWithLevels(t *testing.T, f *logSearchFixture, target string) (map[string]interface{}, map[string]interface{}, string) {
	t.Helper()
	w := f.serve(f.h.LogLabelsNamespace, logSearchRequestAs(target, "self", "apps", podReader))
	if w.Code != http.StatusOK {
		t.Fatalf("status %d %s", w.Code, w.Body)
	}
	var out map[string]interface{}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	levels, _ := out["levels"].(map[string]interface{})
	if levels == nil {
		t.Fatalf("no levels: %s", w.Body)
	}
	return out, levels, w.Body.String()
}

func lokiNamesAnd(names []string, read http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/labels") {
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"status": "success", "data": names})
			return
		}
		read(w, r)
	}
}

const levelsPath = "/api/v1/namespaces/apps/logsearch/labels?levels="

func TestLogLabelsLevelsOfARecordedLokiAnswer(t *testing.T) {
	recorded, err := os.ReadFile("../logsearch/testdata/loki-shape/categorized.json")
	if err != nil {
		t.Fatal(err)
	}
	var sent []string
	f := newLogSearchFixture(t, lokiNamesAnd([]string{"k8s_pod_name"}, func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		sent = []string{r.Header.Get("X-Loki-Response-Encoding-Flags"), q.Get("limit"), q.Get("direction")}
		_, _ = w.Write(recorded)
	}))
	_, lv, body := labelsWithLevels(t, f, levelsPath+"true")
	if strings.Join(sent, " ") != "categorize-labels 100 backward" {
		t.Fatalf("sent %q", sent)
	}
	if lv["name"] != "detected_level" || lv["kind"] != "metadata" || lv["failed"] != "" || lv["lines"].(float64) == 0 || lv["with_level"] != lv["lines"] {
		t.Fatalf("%v", lv)
	}
	total := 0.0
	seen := map[string]bool{}
	for _, v := range lv["values"].([]interface{}) {
		m := v.(map[string]interface{})
		seen[m["value"].(string)] = true
		total += m["lines"].(float64)
	}
	if !seen["info"] || !seen["error"] || total != lv["lines"] {
		t.Fatalf("values %v", lv["values"])
	}
	if names := fmt.Sprint(lv["metadata_names"]); !strings.Contains(names, "trace_id") || !strings.Contains(names, "severity_text") {
		t.Fatalf("metadata names %s", names)
	}
	// no line, and no value of any other metadata
	for _, secret := range []string{"POST /pay", "SELECT orders", "747986cdeec8958ca2913908c64dc090", "12132016"} {
		if strings.Contains(body, secret) {
			t.Fatalf("%q is in the answer", secret)
		}
	}
	if len(f.store.rows) != 0 {
		t.Fatalf("a level read wrote %d audit rows", len(f.store.rows))
	}
}

func TestLogLabelsLevelsNoneLabelAndUnread(t *testing.T) {
	streams := func(labels string) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"streams","result":[{"stream":` + labels + `,"values":[["1","a error line"],["2","b"]]}]}}`))
		}
	}
	// a level that is a stream label, under another name
	_, lv, _ := labelsWithLevels(t, newLogSearchFixture(t, lokiNamesAnd([]string{"lvl"}, streams(`{"lvl":"warn"}`))), levelsPath+"true")
	if lv["name"] != "lvl" || lv["kind"] != "label" || lv["with_level"] != float64(2) || !strings.HasPrefix(lv["filters"].(map[string]interface{})["warning"].(string), "| lvl=~") {
		t.Fatalf("%v", lv)
	}
	// lines, none with a level
	_, lv, _ = labelsWithLevels(t, newLogSearchFixture(t, lokiNamesAnd([]string{"app"}, streams(`{"app":"web"}`))), levelsPath+"true")
	if lv["name"] != "" || lv["lines"] != float64(2) || lv["with_level"] != float64(0) || lv["failed"] != "" || len(lv["filters"].(map[string]interface{})) != 0 || lv["text_filters"].(map[string]interface{})["error"] == "" {
		t.Fatalf("%v", lv)
	}
	// the lines could not be read: the names stay, and it says so
	out, lv, _ := labelsWithLevels(t, newLogSearchFixture(t, lokiNamesAnd([]string{"app"}, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	})), levelsPath+"true")
	if lv["failed"] == "" || lv["lines"] != float64(0) || fmt.Sprint(out["values"]) != "[app]" {
		t.Fatalf("%v %v", out, lv)
	}
}

func TestLogLabelsCutKeepsLevelAndNamespace(t *testing.T) {
	names := []string{"level", "k8s_namespace_name", "namespace"}
	for i := 0; i < 250; i++ {
		names = append(names, fmt.Sprintf("a_%03d", i))
	}
	f := newLogSearchFixture(t, lokiNamesAnd(names, lokiAnswers()))
	w := f.serve(f.h.LogLabelsNamespace, logSearchRequestAs("/api/v1/namespaces/apps/logsearch/labels", "self", "apps", podReader))
	var out struct {
		Values    []string
		Truncated bool
	}
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	joined := " " + strings.Join(out.Values, " ") + " "
	if !out.Truncated || len(out.Values) != 200 || !sort.StringsAreSorted(out.Values) || !strings.Contains(joined, " level ") || !strings.Contains(joined, " namespace ") || !strings.Contains(joined, " k8s_namespace_name ") {
		t.Fatalf("%v %d %s", out.Truncated, len(out.Values), joined)
	}
	if strings.Contains(w.Body.String(), `"levels"`) || len(f.queries) != 1 {
		t.Fatalf("levels not asked for: %d reads %s", len(f.queries), w.Body)
	}
}

func TestLogLabelsLevelsOnlySendsNoFilter(t *testing.T) {
	var sent []string
	f := newLogSearchFixture(t, func(w http.ResponseWriter, r *http.Request) {
		sent = append(sent, r.URL.Path+" "+r.URL.RawQuery)
		lokiAnswers("x")(w, r)
	})
	target := logqlTarget("/api/v1/namespaces/apps/logsearch/labels", `{k8s_namespace_name="secret-team"} |= "tok-abc" | json | user="u-9"`, "&levels=only")
	out, _, _ := labelsWithLevels(t, f, target)
	want := `{k8s_cluster_name="kubeast", k8s_namespace_name="apps", k8s_namespace_name="secret-team"}`
	if len(f.queries) != 1 || f.queries[0] != want || out["selector"] != want || strings.Contains(sent[0], "tok-abc") || strings.Contains(sent[0], "u-9") || !strings.Contains(sent[0], "query_range") {
		t.Fatalf("sent %q %v", f.queries, sent)
	}
	w := f.serve(f.h.LogLabelsNamespace, logSearchRequestAs(levelsPath+"only", "self", "apps", podReader))
	if w.Code != http.StatusBadRequest || len(sent) != 1 {
		t.Fatalf("no q: %d %s", w.Code, w.Body)
	}
}

func TestLogLabelsLevelsKeepTheNamesWhenTheStoreIsNotReadAgain(t *testing.T) {
	read := false
	f := newLogSearchFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		read = true
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"status": "success", "data": []string{"app"}})
	})
	f.h.logSearch.NamesUnreadable = func(context.Context, string) bool { return read }
	out, lv, _ := labelsWithLevels(t, f, levelsPath+"true")
	if fmt.Sprint(out["values"]) != "[app]" || lv["failed"] == "" || lv["lines"] != float64(0) {
		t.Fatalf("%v %v", out, lv)
	}
}
