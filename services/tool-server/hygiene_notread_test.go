package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

// A count none of whose lists were read, and a check not read, are told as null, not 0; a count read in part keeps its number.
func TestHygieneNotReadIsNotZero(t *testing.T) {
	var report map[string]interface{}
	if err := json.Unmarshal([]byte(`{"counts":{"critical":0,"warning":0,"info":0,"exempt":0,"critical_not_read":2,"warning_not_read":1},
		"checks":[{"id":"a","findings":0,"exempt":0,"not_read":true},{"id":"b","findings":0,"exempt":0}],"findings":[]}`), &report); err != nil {
		t.Fatal(err)
	}
	signedOff := countsOf(report["counts"])
	cutHygieneReport(report, map[string]interface{}{})
	got, _ := json.Marshal(map[string]interface{}{"report": report, "signed_off": signedOff})
	want := `{"report":{"checks":[{"exempt":null,"findings":null,"id":"a","not_read":true},{"exempt":0,"findings":0,"id":"b"}],` +
		`"counts":{"critical":null,"critical_not_read":2,"exempt":0,"info":0,"warning":0,"warning_not_read":1},"findings":[],"findings_total":0},` +
		`"signed_off":{"critical":null,"critical_not_read":2,"exempt":0,"info":0,"warning":0,"warning_not_read":1}}`
	if string(got) != want {
		t.Errorf("got %s", got)
	}
}

// The answers say what a not-read mark means; one without a mark is byte for byte what it was.
func TestHygieneAnswersExplainTheirNotReadMarks(t *testing.T) {
	answers := func(counts string) []string {
		report := `{"counts":` + counts + `,"checks":[],"findings":[]}`
		fakeK8sServiceWithTotal(t, func(r *http.Request) (int, string, string) {
			switch r.URL.Path {
			case "/api/v1/hygiene":
				return 200, `{"cluster":"c1","report":` + report + `}`, ""
			case "/api/v1/hygiene/history":
				return 200, `[{"id":"s1","counts":` + counts + `}]`, "1"
			case "/api/v1/hygiene/snapshot/s1":
				return 200, `{"id":"s1","counts":` + counts + `,"snapshot":{"report":` + report + `}}`, ""
			}
			return 200, `{"enabled":true,"interval_days":30}`, ""
		})
		var out []string
		for _, call := range []func() (string, error){
			func() (string, error) { return handleHygiene(ctxFor("c1"), args{}, bearer()) },
			func() (string, error) { return handleHygieneHistory(ctxFor("c1"), args{}, bearer()) },
			func() (string, error) { return handleHygieneHistory(ctxFor("c1"), args{"review_id": "s1"}, bearer()) },
		} {
			got, err := call()
			if err != nil {
				t.Fatal(err)
			}
			out = append(out, got)
		}
		return out
	}
	plain := []string{
		`{"cluster":"c1","report":{"checks":[],"counts":{"critical":0,"exempt":0,"info":0,"warning":1},"findings":[],"findings_total":0}}`,
		`{"cluster":"c1","enabled":true,"interval_days":30,"offset":0,"returned":1,"total":1,"rows":[{"counts":{"critical":0,"exempt":0,"info":0,"warning":1},"id":"s1"}]}`,
		`{"cluster":"c1","signed_off":{"counts":{"critical":0,"exempt":0,"info":0,"warning":1},"id":"s1"},"report":{"checks":[],"counts":{"critical":0,"exempt":0,"info":0,"warning":1},"findings":[],"findings_total":0}}`,
	}
	for i, got := range answers(`{"critical":0,"warning":1,"info":0,"exempt":0}`) {
		if got != plain[i] {
			t.Errorf("unmarked %d: %s", i, got)
		}
	}
	for i, got := range answers(`{"critical":0,"warning":1,"info":0,"exempt":0,"critical_not_read":1}`) {
		if !strings.Contains(got, `"null_note":`) {
			t.Errorf("marked %d: %s", i, got)
		}
	}
}

// A count found by a check that read only part of its lists keeps its number, marked 2 as it is.
func TestHygieneFoundCountIsNotBlanked(t *testing.T) {
	counts := map[string]interface{}{"critical": float64(1), "critical_not_read": float64(2), "warning": float64(0), "warning_not_read": float64(2)}
	blankNotRead(counts)
	if counts["critical"] != float64(1) || counts["warning"] != nil {
		t.Errorf("%v", counts)
	}
}
