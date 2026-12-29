package main

import (
	"net/http"
	"strings"
	"testing"
)

// Where the level could not be read, one level filter is tried before words are counted, and words are said to be words.
func TestLokiLabelsThatCouldNotReadTheLevelsSaysToTryAFilterFirst(t *testing.T) {
	for backend, want := range map[string][]string{
		"loki":         {`| detected_level=~`, `or level=~`},
		"victorialogs": {`level:~`},
	} {
		m, seen := labelsAnswer(t, `,"backend":"`+backend+`","levels":{"lines":0,"name":"",`+textF+`,"failed":"log store: timed out"}`, map[string]interface{}{})
		lv := m["level"].(map[string]interface{})
		try, _ := lv["try_filters"].(map[string]interface{})
		for _, part := range want {
			if s, _ := try["error"].(string); !strings.Contains(s, part) || try["warning"] == nil {
				t.Fatalf("%s: %v", backend, lv)
			}
		}
		for _, part := range []string{"timed out", "once", "level_check", "word count"} {
			if !strings.Contains(note(m), part) {
				t.Errorf("%s: note lacks %q: %s", backend, part, note(m))
			}
		}
		if len(seen) != 1 {
			t.Errorf("reads: %d", len(seen))
		}
	}
}

func TestLokiLabelsThatFailedSaysTheSame(t *testing.T) {
	fakeK8sService(t, func(*http.Request) (int, string) { return 502, `{"detail":"bad gateway"}` })
	_, err := handleLokiLabels(ctxFor("c1"), map[string]interface{}{}, bearer())
	if err == nil || !strings.Contains(err.Error(), "one level filter") || !strings.Contains(err.Error(), "word count") {
		t.Fatal(err)
	}
	// a label's values are not about levels
	if _, err = handleLokiLabels(ctxFor("c1"), map[string]interface{}{"label": "app"}, bearer()); err == nil || strings.Contains(err.Error(), "level filter") {
		t.Fatal(err)
	}
}

func TestLokiQueryWhoseLevelCheckFailedSaysToCountWordsAsWords(t *testing.T) {
	fakeK8sService(t, func(r *http.Request) (int, string) {
		if r.URL.Query().Get("levels") == "only" {
			return 500, `{}`
		}
		return 200, `{"resultType":"streams","lines":[]}`
	})
	out, err := handleLokiQuery(ctxFor("c1"), map[string]interface{}{"logql": `{a="b"} | level="error"`}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := decode(t, out)["level_check"].(string); !strings.Contains(got, "word count") {
		t.Fatal(got)
	}
}
