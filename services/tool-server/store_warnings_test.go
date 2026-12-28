package main

import (
	"encoding/json"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

const storeAnswerNoWarnings = `{"available":true,"results":[{"metric":{"pod":"a"},"value":[1700000000,"1"]}]}`

func storeAnswerWith(warnings string) string {
	return `{"available":true,"results":[{"metric":{"pod":"a"},"value":[1700000000,"1"]}],"warnings":` + warnings + `}`
}

func storeQuery(t *testing.T, reply string) string {
	t.Helper()
	fakeK8sService(t, func(r *http.Request) (int, string) { return 200, reply })
	out, err := handlePrometheusQuery(ctxFor("c1"), map[string]interface{}{"promql": `sum(up{pod="a"})`}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// With AI_STORE_WARNINGS on, a store's warnings reach the result as at most two lines of 200 characters and one
// sentence saying the data may be partial.
func TestStoreWarnings_OnTwoLinesCutAndANote(t *testing.T) {
	t.Setenv("AI_STORE_WARNINGS", "true")
	long := strings.Repeat("é", 300)
	out := storeQuery(t, storeAnswerWith(`["No StoreAPIs matched","`+long+`","a third line"]`))
	m := decode(t, out)
	lines, ok := m["store_warnings"].([]interface{})
	if !ok || len(lines) != 2 {
		t.Fatalf("store_warnings: %s", out)
	}
	if lines[0] != "No StoreAPIs matched" {
		t.Errorf("first line %v", lines[0])
	}
	second := lines[1].(string)
	if utf8.RuneCountInString(second) != 201 || !strings.HasSuffix(second, "…") {
		t.Errorf("second line has %d characters: %q", utf8.RuneCountInString(second), second)
	}
	if note, _ := m["store_warnings_note"].(string); !strings.Contains(note, "part of the data") {
		t.Errorf("note: %v", m["store_warnings_note"])
	}
	if strings.Contains(out, "a third line") {
		t.Errorf("a third line reached the result: %s", out)
	}
}

// Without warnings the result is the bytes it was. With the switch off the warnings come as k8s-service sent them, with
// no capped lines and no note.
func TestStoreWarnings_NoWarningsOrOffIsTheSameBytes(t *testing.T) {
	t.Setenv("AI_STORE_WARNINGS", "")
	base := storeQuery(t, storeAnswerNoWarnings)
	off := decode(t, storeQuery(t, storeAnswerWith(`["partial"]`)))
	if list, _ := off["warnings"].([]interface{}); len(list) != 1 || off["store_warnings"] != nil || off["store_warnings_note"] != nil {
		t.Fatalf("off, with warnings in the reply: %v", off)
	}
	t.Setenv("AI_STORE_WARNINGS", "true")
	if on := storeQuery(t, storeAnswerNoWarnings); on != base {
		t.Fatalf("on, no warnings:\n%s\nwant\n%s", on, base)
	}
	if on := storeQuery(t, storeAnswerWith(`[]`)); on != base {
		t.Fatalf("on, empty warnings:\n%s\nwant\n%s", on, base)
	}
	if on := storeQuery(t, storeAnswerWith(`["", "  "]`)); on != base {
		t.Fatalf("on, blank warnings:\n%s\nwant\n%s", on, base)
	}
}

// A range read takes the same reply, so its result carries the lines too.
func TestStoreWarnings_ARangeReadCarriesThemToo(t *testing.T) {
	t.Setenv("AI_STORE_WARNINGS", "true")
	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"available":true,"results":[{"metric":{"pod":"a"},"points":[[1700000000,1]]}],"warnings":["receive store unavailable"]}`
	})
	out, err := handlePrometheusQuery(ctxFor("c1"), map[string]interface{}{"promql": `up{pod="a"}`, "range": true, "since": "1h"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if lines, ok := decode(t, out)["store_warnings"].([]interface{}); !ok || len(lines) != 1 || lines[0] != "receive store unavailable" {
		t.Fatalf("range result: %s", out)
	}
}

// The line about the store's registration is not a partial answer: it is given in full beside the store's own lines,
// takes none of their places and brings no partial-data sentence of its own.
func TestStoreWarnings_TheRegistrationLineIsNotAPartialAnswer(t *testing.T) {
	t.Setenv("AI_STORE_WARNINGS", "true")
	for _, notice := range []string{storeurl.ServiceValueWarning, storeurl.MixedClustersWarning} {
		m := decode(t, storeQuery(t, storeAnswerWith(`["`+notice+`"]`)))
		if m["store_notice"] != notice || m["store_warnings"] != nil || m["store_warnings_note"] != nil {
			t.Fatalf("the registration line alone: %v", m)
		}
		m = decode(t, storeQuery(t, storeAnswerWith(`["`+notice+`","first","second"]`)))
		lines, _ := m["store_warnings"].([]interface{})
		if m["store_notice"] != notice || len(lines) != 2 || lines[0] != "first" || lines[1] != "second" || m["store_warnings_note"] == nil {
			t.Fatalf("with a partial answer: %v", m)
		}
	}
}

// The store's remarks on a query (infos) reach the result apart from the warnings, as the screen keeps them: at most two
// lines of 200 characters, with no sentence of ours, and nothing when there are none.
func TestStoreInfos_ApartFromTheWarningsAndCut(t *testing.T) {
	t.Setenv("AI_STORE_WARNINGS", "true")
	base := storeQuery(t, storeAnswerNoWarnings)
	long := strings.Repeat("é", 300)
	out := storeQuery(t, strings.TrimSuffix(storeAnswerNoWarnings, "}")+`,"infos":["PromQL info: metric might not be a counter","`+long+`","a third line"]}`)
	m := decode(t, out)
	lines, _ := m["store_infos"].([]interface{})
	if len(lines) != 2 || lines[0] != "PromQL info: metric might not be a counter" || utf8.RuneCountInString(lines[1].(string)) != 201 {
		t.Fatalf("store_infos: %s", out)
	}
	if m["warnings"] != nil || m["store_warnings"] != nil || strings.Contains(out, "a third line") {
		t.Fatalf("an info is not a warning: %s", out)
	}
	if same := storeQuery(t, strings.TrimSuffix(storeAnswerNoWarnings, "}")+`,"infos":["  "]}`); same != base {
		t.Fatalf("blank infos:\n%s\nwant\n%s", same, base)
	}
}

// A model reads a long result from its start and only so far: the store's remarks come before the series.
func TestStoreInfos_BeforeTheSeries(t *testing.T) {
	points := strings.TrimSuffix(strings.Repeat(`[1700000000,"1"],`, 60), ",")
	series := strings.TrimSuffix(strings.Repeat(`{"metric":{"pod":"a"},"points":[`+points+`]},`, 3), ",")
	out := storeQuery(t, `{"available":true,"results":[`+series+`],"infos":["PromQL info: metric might not be a counter"]}`)
	if at := strings.Index(out, `"store_infos"`); at < 0 || at > strings.Index(out, `"results"`) {
		t.Fatalf("store_infos after the results: %d", at)
	}
}

// The cases ai-service's panel reads are tested with too (tests/test_dashboard_panel_query.py).
func TestStoreWarnings_TheCasesSharedWithThePanelReads(t *testing.T) {
	t.Setenv("AI_STORE_WARNINGS", "true")
	raw, err := os.ReadFile("../ai-service/tests/fixtures/store_warning_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name          string   `json:"name"`
		Warnings      []string `json:"warnings"`
		StoreWarnings []string `json:"store_warnings"`
		Partial       bool     `json:"partial"`
		StoreNotice   string   `json:"store_notice"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil || len(cases) == 0 {
		t.Fatal(len(cases), err)
	}
	for _, c := range cases {
		list, _ := json.Marshal(c.Warnings)
		m := decode(t, storeQuery(t, storeAnswerWith(string(list))))
		lines, _ := m["store_warnings"].([]interface{})
		got := []string{}
		for _, l := range lines {
			got = append(got, l.(string))
		}
		notice, _ := m["store_notice"].(string)
		if !slices.Equal(got, c.StoreWarnings) || (m["store_warnings_note"] != nil) != c.Partial || notice != c.StoreNotice {
			t.Errorf("%s: %q note %v notice %q", c.Name, got, m["store_warnings_note"], notice)
		}
	}
}

// Prometheus's "infos" about the query reach the result apart from the warnings, two lines of 200 characters at most,
// with the switch on or off; without them the result has no such key.
func TestStoreInfos_CutAndSaidApartFromWarnings(t *testing.T) {
	long := strings.Repeat("é", 300)
	for _, on := range []string{"true", ""} {
		t.Setenv("AI_STORE_WARNINGS", on)
		out := storeQuery(t, `{"available":true,"results":[{"metric":{"pod":"a"},"value":[1700000000,"1"]}],"infos":["metric might not be a counter","`+long+`","a third line"]}`)
		m := decode(t, out)
		lines, ok := m["store_infos"].([]interface{})
		if !ok || len(lines) != 2 || lines[0] != "metric might not be a counter" || utf8.RuneCountInString(lines[1].(string)) != 201 {
			t.Fatalf("switch %q: %s", on, out)
		}
		if note, _ := m["store_infos_note"].(string); note != "The store's remarks on the query. Some are false positives (a counter name without _total). One that says samples were ignored or did not match means those samples are not in this result." || m["store_warnings"] != nil || m["warnings"] != nil || strings.Contains(out, "a third line") {
			t.Errorf("switch %q: %s", on, out)
		}
		if at := func(k string) int { return strings.Index(out, `"`+k+`":`) }; at("store_infos") > at("results") {
			t.Errorf("switch %q: the infos follow the results: %s", on, out)
		}
		if plain := decode(t, storeQuery(t, storeAnswerNoWarnings)); plain["store_infos"] != nil || plain["store_infos_note"] != nil {
			t.Errorf("switch %q: an answer without infos has the keys", on)
		}
	}
}
