package main

import (
	"net/http"
	"strings"
	"testing"
)

const textF = `"text_filters":{"error":"|~ \"E\"","warning":"|~ \"W\""}`

func labelsAnswer(t *testing.T, levels string, args map[string]interface{}) (map[string]interface{}, []*http.Request) {
	t.Helper()
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"values":["app","tier"],"truncated":false` + levels + `}`
	})
	out, err := handleLokiLabels(ctxFor("c1"), args, bearer())
	if err != nil {
		t.Fatal(err)
	}
	return decode(t, out), *seen
}

func note(m map[string]interface{}) string {
	lv, _ := m["level"].(map[string]interface{})
	s, _ := lv["note"].(string)
	return s
}

func TestLokiLabelsSaysTheLevelOfTheLines(t *testing.T) {
	m, seen := labelsAnswer(t, `,"levels":{"lines":100,"with_level":88,"name":"sev_text","kind":"metadata","values":[{"value":"info","lines":76}],"metadata_names":["sev_text","trace_id"],"filters":{"error":"| sev_text=~\"x\""},`+textF+`,"unclassified":["30"],"failed":""}`, map[string]interface{}{})
	if len(seen) != 1 || seen[0].URL.Query().Get("levels") != "true" {
		t.Fatalf("asked %v", seen)
	}
	lv := m["level"].(map[string]interface{})
	if lv["name"] != "sev_text" || lv["filters"] == nil || lv["text_filters"] == nil || lv["unclassified"] == nil || !strings.Contains(note(m), "88 of the 100") || !strings.Contains(note(m), "other lines have no such field") || m["metadata_names"] == nil || !strings.Contains(m["metadata_note"].(string), "never write them inside {}") {
		t.Fatalf("%v", m)
	}
	// every line has one: no text filters to carry
	m, _ = labelsAnswer(t, `,"levels":{"lines":2,"with_level":2,"name":"lvl","filters":{"error":"e"},`+textF+`,"failed":""}`, map[string]interface{}{})
	if m["level"].(map[string]interface{})["text_filters"] != nil {
		t.Fatalf("%v", m["level"])
	}
	for levels, want := range map[string]string{
		`{"lines":100,"name":"",` + textF + `,"failed":""}`:                   "None of the 100 newest lines read has a level field",
		`{"lines":0,"name":"",` + textF + `,"failed":""}`:                     "nothing is known about levels",
		`{"lines":0,"name":"",` + textF + `,"failed":"log store: timed out"}`: "not read: log store: timed out",
	} {
		m, _ = labelsAnswer(t, `,"levels":`+levels, map[string]interface{}{})
		if !strings.Contains(note(m), want) || m["level"].(map[string]interface{})["filters"] != nil {
			t.Errorf("%s: %v", levels, m["level"])
		}
	}
	// an older k8s-service, and a label's values: nothing about levels
	if m, _ = labelsAnswer(t, "", map[string]interface{}{}); m["level"] != nil {
		t.Fatalf("%v", m)
	}
	if _, seen = labelsAnswer(t, "", map[string]interface{}{"label": "app"}); seen[0].URL.Query().Has("levels") {
		t.Fatalf("asked %s", seen[0].URL.RawQuery)
	}
}

func TestLokiLabelsCutNamesAreNotValues(t *testing.T) {
	fakeK8sService(t, func(*http.Request) (int, string) { return 200, `{"values":["app"],"truncated":true}` })
	out, err := handleLokiLabels(ctxFor("c1"), map[string]interface{}{}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if hint := decode(t, out)["hint"].(string); !strings.Contains(hint, "may still exist") {
		t.Fatal(hint)
	}
}

func TestLokiQueryEmptyOnALevelSaysWhatTheLinesHave(t *testing.T) {
	cases := []struct{ name, query, reply, want string }{
		{"no level field", `{app="a"} | severity="error"`, `{"levels":{"lines":40,"name":"",` + textF + `}}`, `None of 40 of the selector's newest lines`},
		{"another field holds the level", `{app="a"} | level="error"`, `{"levels":{"lines":9,"with_level":9,"name":"sev_text","values":[{"value":"INFO"}],"filters":{"error":"FE","warning":"FW"}}}`, "does not filter on that field: use FE"},
		{"the field is right", `{app="a"} | sev_level="error"`, `{"levels":{"lines":9,"with_level":9,"name":"sev_level","values":[{"value":"info"}],"filters":{"error":"FE","warning":"FW"}}}`, "values seen: info"},
		{"the selector picks nothing", `{app="nope"} | level="warn"`, `{"levels":{"lines":0,"name":""}}`, "alone picked no line"},
		{"the read failed", `{app="a"} | level="warn"`, `{"levels":{"lines":0,"failed":"timed out"}}`, "could not be checked"},
		{"refused", `{app="a"} | level="warn"`, "", "could not be checked"},
	}
	for _, c := range cases {
		seen := fakeK8sService(t, func(r *http.Request) (int, string) {
			if r.URL.Query().Get("levels") == "only" {
				if c.reply == "" {
					return 429, `{"detail":"too many log searches"}`
				}
				return 200, c.reply
			}
			return 200, `{"resultType":"streams","lines":[]}`
		})
		out, err := handleLokiQuery(ctxFor("c1"), map[string]interface{}{"logql": c.query, "namespace": "shop"}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		got, _ := decode(t, out)["level_check"].(string)
		last := (*seen)[len(*seen)-1].URL
		if !strings.Contains(got, c.want) || last.Query().Get("q") != c.query || last.Path != "/api/v1/namespaces/shop/logsearch/labels" {
			t.Errorf("%s: %q (%s)", c.name, got, last)
		}
	}
	// no filter on a level field, or an older k8s-service: nothing said, and no read for the first
	for q, want := range map[string]int{`{app="a"} |= "timeout"`: 0, `{app="level"} |= "error"`: 0, `{app="a"} | level="error"`: 1, `severity:~"x" app:="a"`: 1, `{a="b"} | detected_level=~"e"`: 1} {
		seen := fakeK8sService(t, func(*http.Request) (int, string) { return 200, `{"resultType":"streams","lines":[],"values":[]}` })
		out, _ := handleLokiQuery(ctxFor("c1"), map[string]interface{}{"logql": q}, bearer())
		asked := 0
		for _, r := range *seen {
			if r.URL.Query().Get("levels") == "only" {
				asked++
			}
		}
		if decode(t, out)["level_check"] != nil || asked != want {
			t.Errorf("%s: asked %d, %s", q, asked, out)
		}
	}
	for q, want := range map[string]bool{`{a="b"} | level="x"`: true, `{a="b"} | detected_level="x"`: false, `level:x`: true, `{level=~"x"}`: true} {
		if filtersOn(q, "level") != want {
			t.Errorf("%s: filters on level = %v", q, !want)
		}
	}
}

func TestLogToolWordsHaveNoFixedNameOrWordSearch(t *testing.T) {
	for _, s := range []string{patternsAlternative, victoriaLogsPatternsAlternative} {
		if strings.Contains(s, "k8s") || strings.Contains(s, `"error"`) || strings.Contains(s, "} error") {
			t.Errorf("%q", s)
		}
	}
}
