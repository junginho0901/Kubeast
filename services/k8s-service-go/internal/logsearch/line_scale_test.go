package logsearch

import (
	"encoding/json"
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

type scaled struct {
	Numbered *struct {
		Values  []LevelValue `json:"values"`
		Numbers *struct {
			Errors, Warnings, Unsure []string
		} `json:"numbers"`
	} `json:"numbered"`
	StoredNumbers *struct {
		Errors, Warnings, Unsure []string
	} `json:"stored_numbers"`
	Filters      map[string]string `json:"filters"`
	TextFilters  map[string]string `json:"text_filters"`
	Unclassified []string          `json:"unclassified"`
	NoLevelNames []string          `json:"no_level_names"`
}

func readScale(t *testing.T, vl bool, lines []levelLine) scaled {
	t.Helper()
	got, _ := levelsOf(lines, vl, anyName)
	b, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	var out scaled
	if err := json.Unmarshal(b, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func numbersText(name, format string, values ...int) []levelLine {
	var lines []string
	for _, v := range values {
		lines = append(lines, strings.NewReplacer("N", name, "V", strconv.Itoa(v)).Replace(format))
	}
	return textLines(lines...)
}

const (
	asJSON   = `{"N":V,"msg":"a"}`
	asLogfmt = `N=V msg=a`
)

func TestNumberedLevelScales(t *testing.T) {
	for _, c := range []struct {
		name, format               string
		values                     []int
		seen, errors, warn, unsure string
	}{
		{"level", asJSON, []int{30, 30, 50, 60}, "30:2,50:1,60:1", "50,60", "40", ""},
		{"level", asJSON, []int{30, 40, 50}, "30:1,40:1,50:1", "50,60", "", "40"},
		{"level", asLogfmt, []int{20, 30}, "20:1,30:1", "50,60", "", ""},
		{"severity", asJSON, []int{3, 4, 6}, "3:1,4:1,6:1", "0,1,2,3", "4", ""},
		{"level", asJSON, []int{3, 4, 6}, "3:1,4:1,6:1", "", "", ""},
		{"level", asJSON, []int{100, 200}, "100:1,200:1", "", "", ""},
		{"level", asJSON, []int{1000, 30}, "", "", "", ""},
		{"level", asJSON, []int{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11}, "", "", "", ""},
	} {
		for _, vl := range []bool{false, true} {
			got := readScale(t, vl, numbersText(c.name, c.format, c.values...))
			if got.Numbered == nil {
				t.Fatalf("%v: no numbered", c.values)
			}
			var seen []string
			for _, v := range got.Numbered.Values {
				seen = append(seen, v.Value+":"+strconv.Itoa(v.Lines))
			}
			errs, warn, unsure := "", "", ""
			if n := got.Numbered.Numbers; n != nil {
				errs, warn, unsure = strings.Join(n.Errors, ","), strings.Join(n.Warnings, ","), strings.Join(n.Unsure, ",")
			}
			if s := strings.Join(seen, ","); s != c.seen || errs != c.errors || warn != c.warn || unsure != c.unsure {
				t.Errorf("%s %v vl=%v: seen %q errors %q warnings %q unsure %q", c.name, c.values, vl, s, errs, warn, unsure)
			}
		}
	}
	if got := readScale(t, false, textLines(`{"level":30.5}`, `{"level":50}`)); len(got.Numbered.Values) != 0 || got.Numbered.Numbers != nil {
		t.Errorf("a fraction: %+v", got.Numbered)
	}
}

// pattern is the regular expression a text filter holds.
func pattern(t *testing.T, filter string) *regexp.Regexp {
	t.Helper()
	quoted := filter[strings.Index(filter, `"`):]
	s, err := strconv.Unquote(quoted)
	if err != nil {
		t.Fatal(filter, err)
	}
	return regexp.MustCompile(s)
}

func TestTextFiltersTakeTheNumbersOfAKnownScale(t *testing.T) {
	for _, vl := range []bool{false, true} {
		got := readScale(t, vl, numbersText("level", asJSON, 30, 50, 60))
		re := pattern(t, got.TextFilters["error"])
		for _, line := range []string{`{"level":50}`, `{"level":"60"}`, `level=error`, `ERROR x`} {
			if !re.MatchString(line) {
				t.Errorf("vl=%v %q not found by %s", vl, line, re)
			}
		}
		for _, line := range []string{`{"level":500}`, `{"compression_level":50}`, `{"level":30}`, `no error`, `count=50`, `level=50 a`} {
			if re.MatchString(line) {
				t.Errorf("vl=%v %q found by %s", vl, line, re)
			}
		}
	}
	// no numbered line: the text filters are those of a read with no line
	plain := readScale(t, false, textLines(`ERROR a`, `b`))
	for class, f := range emptyLevels(false).TextFilters {
		if plain.TextFilters[class] != f {
			t.Errorf("%s: %s", class, plain.TextFilters[class])
		}
	}
	// a name the lines write inside an object cannot be found in their text
	if got := readScale(t, false, textLines(`{"log":{"level":50}}`)); got.Numbered.Numbers != nil || got.TextFilters["error"] != emptyLevels(false).TextFilters["error"] {
		t.Errorf("nested: %+v %s", got.Numbered, got.TextFilters["error"])
	}
}

func TestFiltersJoinTheStoredNameAndTheNumberedOne(t *testing.T) {
	lines := append([]levelLine{{meta: map[string]string{"detected_level": "info"}, text: "a"}}, textLines(`{"level":50}`, `{"level":60}`)...)
	// one field is taken out, and the errors a line that is no JSON would carry into a count are dropped
	want := `| json level="[\"level\"]" | drop __error__, __error_details__ | detected_level=~"(?i)(error|err|fatal|panic|critical|crit|emerg|alert)" or level=~"50|60"`
	if got := readScale(t, false, lines); got.Filters["error"] != want {
		t.Errorf("loki: %s", got.Filters["error"])
	}
	vlLines := append([]levelLine{{field: map[string]string{"severity": "info"}, text: "a"}}, textLines(`{"level":50}`, `{"level":60}`)...)
	got := readScale(t, true, vlLines)
	if f := got.Filters["error"]; !strings.HasPrefix(f, `(severity:~"(?i)^(error|`) || !strings.Contains(f, `" or _msg:~"`) || !strings.HasSuffix(f, `)`) {
		t.Errorf("victorialogs: %s", f)
	}
}

func TestStoredNumbersGoIntoTheFilters(t *testing.T) {
	stored := func(values ...string) []levelLine {
		var out []levelLine
		for _, v := range values {
			out = append(out, levelLine{field: map[string]string{"level": v}, text: "m"})
		}
		return out
	}
	got := readScale(t, true, stored("30", "50", "60", "error"))
	if got.StoredNumbers == nil || !strings.Contains(got.Filters["error"], "|alert|50|60)$") || !strings.Contains(got.Filters["warning"], "warning|40)$") || len(got.Unclassified) != 0 {
		t.Errorf("tens: %+v %v %v", got.StoredNumbers, got.Filters, got.Unclassified)
	}
	got = readScale(t, false, stored("30", "40", "50"))
	if strings.Join(got.Unclassified, ",") != "30,40" || !strings.Contains(got.Filters["error"], "|50|60)") || strings.Contains(got.Filters["warning"], "40") {
		t.Errorf("unsure: %v %v", got.Unclassified, got.Filters)
	}
	got = readScale(t, false, stored("100", "200"))
	if got.StoredNumbers != nil || strings.Join(got.Unclassified, ",") != "100,200" || strings.Contains(got.Filters["error"], "100") {
		t.Errorf("unknown: %+v %v", got.StoredNumbers, got.Filters)
	}
}

func TestLevelNamesThatGiveNoLine(t *testing.T) {
	got := readScale(t, false, []levelLine{{meta: map[string]string{"detected_level": "unknown"}, label: map[string]string{"level": "info"}, text: "a"}})
	if strings.Join(got.NoLevelNames, ",") != "detected_level" {
		t.Errorf("%v", got.NoLevelNames)
	}
}

func TestTheFieldTakenOutOfALokiLine(t *testing.T) {
	stored := levelLine{meta: map[string]string{"detected_level": "info"}, text: "a"}
	for _, c := range []struct {
		lines []string
		want  string
	}{
		{[]string{`{"log":{"level":50}}`}, `| json log_level="[\"log\"][\"level\"]" | drop `},
		{[]string{`{"log.level":50}`}, `| json log_level="[\"log.level\"]" | drop `},
		{[]string{`level=50 msg=a`}, `| logfmt level="level" | drop `},
		{[]string{`log.level=50 msg=a`}, `| logfmt log_level="log.level" | drop `},
	} {
		got := readScale(t, false, append([]levelLine{stored}, textLines(c.lines...)...))
		if !strings.HasPrefix(got.Filters["error"], c.want) {
			t.Errorf("%s: %s", c.lines[0], got.Filters["error"])
		}
	}
	// one name the lines write in two places cannot be taken out by one expression
	got := readScale(t, false, append([]levelLine{stored}, textLines(`{"log":{"level":50}}`, `{"log_level":50}`)...))
	if got.Numbered.Numbers != nil || strings.Contains(got.Filters["error"], "json") {
		t.Errorf("two places: %+v %s", got.Numbered, got.Filters["error"])
	}
}

func TestWarningOrWorseTakesWhatIsEitherWithoutSixty(t *testing.T) {
	got := readScale(t, false, numbersText("level", asJSON, 30, 50))
	re := pattern(t, got.TextFilters["warning_or_worse"])
	for _, v := range []string{"40", "50", "60"} {
		if !re.MatchString(`{"level":` + v + `}`) {
			t.Errorf("warning or worse: %s not found by %s", v, re)
		}
	}
	if re.MatchString(`{"level":30}`) || pattern(t, got.TextFilters["warning"]).MatchString(`{"level":40}`) {
		t.Errorf("30 or a warning of 40: %s", got.TextFilters["warning"])
	}
	stored := readScale(t, false, []levelLine{{label: map[string]string{"level": "30"}, text: "a"}, {label: map[string]string{"level": "50"}, text: "b"}})
	if !strings.Contains(stored.Filters["warning_or_worse"], "|40|50|60)") || strings.Contains(stored.Filters["warning"], "40") {
		t.Errorf("stored: %v", stored.Filters)
	}
}

// A number is found where a line writes it as its level, not where its message quotes one.
func TestTheNumberPatternTakesTheWrittenForm(t *testing.T) {
	got := readScale(t, false, numbersText("level", asJSON, 30, 50, 60))
	re := pattern(t, got.TextFilters["error"])
	for _, line := range []string{`{"level":30,"msg":"level=50"}`, `{"level":30,"msg":"battery level: 50"}`} {
		if re.MatchString(line) {
			t.Errorf("%q found by %s", line, re)
		}
	}
	both := readScale(t, false, textLines(`{"level":50,"msg":"a"}`, `{"level":30,"msg":"a"}`, `level=60 msg=b`, `level="50" msg=c`))
	re = pattern(t, both.TextFilters["error"])
	for _, line := range []string{`{"level": "50"}`, `level=60 msg=b`, `level="50" msg=c`, `ts=1 level=50`} {
		if !re.MatchString(line) {
			t.Errorf("%q not found by %s", line, re)
		}
	}
}

// filtersFile is what ai-service's tests read the filters from (tests/fixtures): the answers as this package makes them,
// with the longest names it takes. UPDATE_LEVEL_FILTERS=1 writes it again.
const filtersFile = "../../../ai-service/tests/fixtures/level_filters.json"

func TestTheFiltersAIServiceReadsAreTheseOnes(t *testing.T) {
	long := "application_service_log_severity"
	dotted := "application.service.log.severity"
	cases := []struct {
		name  string
		vl    bool
		lines []levelLine
	}{
		{"loki text", false, numbersText("log_severity", asJSON, 3, 4, 6)},
		{"loki text sixty", false, textLines(`{"log_severity":30}`, `{"log_severity":60}`, `log_severity=50 msg=a`)},
		{"loki joined", false, append([]levelLine{{meta: map[string]string{long: "info"}, text: "a"}}, textLines(`{"log_severity":30}`, `{"log_severity":60}`)...)},
		{"loki stored numbers", false, []levelLine{{meta: map[string]string{long: "30"}}, {meta: map[string]string{long: "60"}}}},
		{"victorialogs text", true, numbersText("log.severity", asJSON, 3, 4, 6)},
		{"victorialogs text sixty", true, textLines(`{"log.severity":30}`, `{"log.severity":60}`, `log.severity=50 msg=a`)},
		{"victorialogs joined", true, append([]levelLine{{field: map[string]string{dotted: "info"}, text: "a"}}, textLines(`{"log.severity":30}`, `{"log.severity":60}`, `log.severity=50 msg=a`)...)},
		{"victorialogs stored numbers", true, []levelLine{{field: map[string]string{dotted: "30"}}, {field: map[string]string{dotted: "60"}}}},
	}
	var out []map[string]any
	for _, c := range cases {
		got, _ := levelsOf(c.lines, c.vl, anyName)
		out = append(out, map[string]any{"case": c.name, "levels": got})
	}
	want, err := json.MarshalIndent(out, "", " ")
	if err != nil {
		t.Fatal(err)
	}
	if os.Getenv("UPDATE_LEVEL_FILTERS") != "" {
		if err := os.WriteFile(filtersFile, append(want, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	had, err := os.ReadFile(filtersFile)
	if err != nil || string(had) != string(want)+"\n" {
		t.Errorf("%s is not what levelsOf makes (%v): run this test with UPDATE_LEVEL_FILTERS=1", filtersFile, err)
	}
}
