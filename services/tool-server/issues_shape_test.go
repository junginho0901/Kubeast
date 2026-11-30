package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"unicode/utf8"
)

// shapedCall runs issues for fixture f as a cause-mode call reading limit characters (0: a call without result_chars),
// with the switches of env, and returns the answer and what it asked k8s-service.
func shapedCall(t *testing.T, f issuesFixture, env map[string]string, args map[string]interface{}, limit int) (string, url.Values) {
	t.Helper()
	for _, k := range []string{"AI_CAUSE_DISCOVERY", "AI_QUIET_CHANGES", "AI_FAULT_ONSET", "AI_PAST_HINTS", "AI_TOOL_RESULT_DETAILS", "AI_TOOL_RESULTS_JSON"} {
		t.Setenv(k, env[k])
	}
	t.Setenv("AI_CAUSE_MODE", "true")
	seen := fakeK8sService(t, func(r *http.Request) (int, string) { return 200, f.answer(r.URL.Query()) })
	call := map[string]interface{}{}
	for k, v := range args {
		call[k] = v
	}
	if limit > 0 {
		call["result_chars"] = limit
	}
	out, err := handleIssues(ctxFor("c1"), call, bearer())
	if err != nil {
		t.Fatal(err)
	}
	return out, (*seen)[0].URL.Query()
}

func fixtureNamed(t *testing.T, name string) issuesFixture {
	t.Helper()
	for _, f := range issuesFixtures() {
		if f.name == name {
			return f
		}
	}
	t.Fatalf("no fixture %s", name)
	return issuesFixture{}
}

func entries(t *testing.T, m map[string]interface{}, key string) []map[string]interface{} {
	t.Helper()
	list, _ := m[key].([]interface{})
	out := make([]map[string]interface{}, 0, len(list))
	for _, e := range list {
		out = append(out, e.(map[string]interface{}))
	}
	return out
}

// On, with result_chars, k8s-service is asked for the shape's facts and the answer starts with its summary; the
// candidates come before the symptoms, the rows of one workload are one entry with counts.
func TestIssuesShape_CandidatesFirstAndSymptomsGroupedByOwner(t *testing.T) {
	out, asked := shapedCall(t, fixtureNamed(t, "config-key"), nil, nil, 12000)
	if asked.Get("with_shape") != "true" || !strings.HasPrefix(out, `{"summary":{`) {
		t.Fatalf("asked %v, answer %.200s", asked, out)
	}
	m := decode(t, out)
	summary := m["summary"].(map[string]interface{})
	// ordering-api's Deployment and 3 pods; tills-web's 5 rows, invoicing-worker's 2, each noise namespace's indexer (2 rows)
	// and an api pod's event, the CronJob, the Job and node-exporter's DaemonSet with its pod's event; 4 pods restarted
	// once and the HPA as info
	if summary["follow"] != "1 root-cause candidate (4 rows), then 13 symptom entries (23 rows), then 5 other rows" || summary["rows"] != float64(32) {
		t.Fatalf("summary %v", summary)
	}
	if kinds := summary["by_kind"].(map[string]interface{}); kinds["Pod"] != float64(21) || kinds["Deployment"] != float64(7) {
		t.Fatalf("by_kind %v", kinds)
	}
	candidates := entries(t, m, "candidates")
	first := candidates[0]
	if first["id"] != "Deployment/ordering/ordering-api" || first["why"] != "config" || first["rows"] != float64(4) || first["pods"] != float64(3) ||
		!strings.Contains(first["message"].(string), "ordering-settings") {
		t.Fatalf("first candidate %v", first)
	}
	if reasons := first["reasons"].(map[string]interface{}); reasons["CreateContainerConfigError"] != float64(3) || reasons["Unavailable"] != float64(1) {
		t.Fatalf("reasons %v", reasons)
	}
	symptoms := entries(t, m, "symptoms")
	if symptoms[0]["id"] != "Deployment/tills/tills-web" || symptoms[0]["rows"] != float64(5) || symptoms[0]["pod_names_more"] != float64(1) ||
		len(symptoms[0]["pod_names"].([]interface{})) != shapeMembersMax || symptoms[0]["restarts"] != float64(6+7+8+9) {
		t.Fatalf("first symptom %v", symptoms[0])
	}
	for _, s := range symptoms {
		if s["kind"] == "Pod" && strings.HasPrefix(s["name"].(string), "tills-web") {
			t.Fatalf("a pod of a listed workload has an entry of its own: %v", s)
		}
	}
	other := entries(t, m, "other")
	for _, o := range other {
		if o["severity"] != "info" {
			t.Fatalf("other %v", o)
		}
	}
	if _, ok := m["issues"]; ok || m["shape_note"] != issuesShapeNote {
		t.Fatalf("keys %v", m)
	}
	if text := out[strings.Index(out, `"candidates"`):]; strings.Index(text, `"symptoms"`) > strings.Index(text, `"other"`) {
		t.Fatal("other before the symptoms")
	}
}

// A call whose answer cannot fit keeps the summary and the candidates whole and says what it left out, with counts that
// add up; with AI_TOOL_RESULTS_JSON the room counts the spaces json.dumps adds.
func TestIssuesShape_FitsAndSaysWhatItLeftOut(t *testing.T) {
	leftOut := regexp.MustCompile(`(\d+) of (\d+) (candidates|symptom entries|other rows) \((\d+) rows?\)`)
	for _, run := range []struct {
		env    map[string]string
		limits []int
	}{
		{nil, []int{3000, 4500, 6000}},
		{map[string]string{"AI_TOOL_RESULTS_JSON": "true"}, []int{3000, 4500, 6000}},
		// the console links take 2,000 of the room
		{map[string]string{"AI_TOOL_RESULT_DETAILS": "true", "AI_CAUSE_DISCOVERY": "true"}, []int{4500, 6000, 8000}},
	} {
		env := run.env
		for _, limit := range run.limits {
			out, _ := shapedCall(t, fixtureNamed(t, "dns-down"), env, nil, limit)
			if got := modelChars(out); got > shapeRoom(limit) {
				t.Fatalf("%v %d: %d characters, room %d", env, limit, got, shapeRoom(limit))
			}
			m := decode(t, out)
			summary := m["summary"].(map[string]interface{})
			note, _ := summary["left_out"].(string)
			if !strings.HasPrefix(note, fmt.Sprintf("to fit %d characters", shapeRoom(limit))) || !strings.HasSuffix(note, "Call issues again with namespace or severity to read them.") {
				t.Fatalf("%v %d: left_out %q", env, limit, note)
			}
			shown := map[string]int{"candidates": len(entries(t, m, "candidates")), "symptom entries": len(entries(t, m, "symptoms")), "other rows": len(entries(t, m, "other"))}
			// coredns's Deployment and 2 pods; 4 workloads failing on lookups and the noise's 11 entries; 5 info rows
			total := map[string]int{"candidates": 1, "symptom entries": 15, "other rows": 5}
			for _, match := range leftOut.FindAllStringSubmatch(note, -1) {
				gone, of := atoi(match[1]), atoi(match[2])
				if of != total[match[3]] || shown[match[3]]+gone != of {
					t.Fatalf("%v %d: %q but %d shown of %d", env, limit, match[0], shown[match[3]], total[match[3]])
				}
				shown[match[3]] = of
			}
			for section, n := range total {
				if shown[section] != n {
					t.Fatalf("%v %d: %s %d of %d, and left_out does not say: %q", env, limit, section, shown[section], n, note)
				}
			}
			candidates := entries(t, m, "candidates")
			if len(candidates) != 1 || candidates[0]["id"] != "Deployment/kube-system/coredns" || candidates[0]["why"] != "dns" || candidates[0]["rows"] != float64(3) {
				t.Fatalf("%v %d: candidates %v", env, limit, candidates)
			}
		}
	}
	// a room too small for the candidates themselves keeps the summary and says how many candidates it left out
	out, _ := shapedCall(t, fixtureNamed(t, "dns-down"), nil, nil, 1000)
	m := decode(t, out)
	if note := m["summary"].(map[string]interface{})["left_out"].(string); !strings.Contains(note, "1 of 1 candidates (3 rows)") {
		t.Fatalf("left_out %q", note)
	}
}

func atoi(s string) int {
	n, _ := strconv.Atoi(s)
	return n
}

func TestIssuesShape_ModelCharsCountsWhatJSONDumpsWrites(t *testing.T) {
	sample := `{"a":"x,y:z","b":[1,2]}`
	t.Setenv("AI_TOOL_RESULTS_JSON", "")
	if got := modelChars(sample); got != len(sample) {
		t.Fatalf("off: %d", got)
	}
	t.Setenv("AI_TOOL_RESULTS_JSON", "true")
	// python3: len(json.dumps({"tool": "issues", "result": {"a": "x,y:z", "b": [1, 2]}}, ensure_ascii=False)) == 57
	if got := modelChars(sample); got != 57 {
		t.Fatalf("on: %d", got)
	}
	// Go writes <, & and > escaped, which json.dumps does not: an upper bound (61 in Python)
	if got := modelChars(`{"a":"한,글","b":{"c":"<&>"}}`); got < 61 {
		t.Fatalf("on, escaped: %d", got)
	}
	if shapeRoom(100) != 0 || shapeRoom(12000) != 12000-750 {
		t.Fatalf("room %d %d", shapeRoom(100), shapeRoom(12000))
	}
}

// A TargetPortNotExposed row another signal supports is a candidate with its support; one nothing supports comes after
// every other row and brings no wiring note.
func TestIssuesShape_TargetPortNotExposed(t *testing.T) {
	window := `"window_minutes":60,"generated_at":"2026-11-30T12:00:00Z"`
	unsupported := `{"id":"Service/shop/web/TargetPortNotExposed/80","kind":"Service","name":"web","namespace":"shop","reason":"TargetPortNotExposed","severity":"info","message":"port 80 sends to port 8080; nothing else read supports it"}`
	supported := `{"id":"Service/shop/pay/TargetPortNotExposed/80","kind":"Service","name":"pay","namespace":"shop","reason":"TargetPortNotExposed","severity":"warning","message":"port 80 sends to port 8080","support":["a probe fails on port 8080: pod pay-1: Readiness probe failed"]}`
	crash := `{"id":"Pod/shop/api-1","kind":"Pod","name":"api-1","namespace":"shop","owner":"Deployment/shop/api","reason":"CrashLoopBackOff","severity":"critical"}`
	restarted := `{"id":"Pod/shop/old-1","kind":"Pod","name":"old-1","namespace":"shop","reason":"Restarted: Error","severity":"info"}`
	run := func(rows ...string) map[string]interface{} {
		t.Setenv("AI_CAUSE_MODE", "true")
		t.Setenv("AI_CAUSE_DISCOVERY", "true")
		fakeK8sService(t, func(*http.Request) (int, string) {
			return 200, `{` + window + `,"issues":[` + strings.Join(rows, ",") + `]}`
		})
		out, err := handleIssues(ctxFor("c1"), map[string]interface{}{"result_chars": 12000}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		return decode(t, out)
	}
	m := run(crash, unsupported, restarted)
	other := entries(t, m, "other")
	if len(other) != 2 || other[1]["id"] != "Service/shop/web/TargetPortNotExposed/80" || other[0]["id"] != "Pod/shop/old-1" {
		t.Fatalf("other %v", other)
	}
	if _, ok := m["wiring_note"]; ok || len(entries(t, m, "candidates")) != 0 {
		t.Fatalf("an unsupported port row: %v", m)
	}
	m = run(crash, supported, unsupported)
	candidates := entries(t, m, "candidates")
	if len(candidates) != 1 || candidates[0]["why"] != "service_wiring" || candidates[0]["support"] == nil || m["wiring_note"] != issuesWiringNote {
		t.Fatalf("a supported port row: %v", m)
	}
	if symptoms := entries(t, m, "symptoms"); len(symptoms) != 1 || symptoms[0]["id"] != "Pod/shop/api-1" {
		t.Fatalf("symptoms %v", symptoms)
	}
}

// In a namespace whose pods and workloads were all made minutes ago, the changed_near entries of the deploy itself are
// one line; a later write stays on its row; a namespace older than freshWithin keeps them all.
func TestIssuesShape_FreshNamespaceFoldsItsCreatedChanges(t *testing.T) {
	f := fixtureNamed(t, "fresh-namespace")
	edited := map[string]interface{}{"when": ago(2), "kind": "ConfigMap", "name": "ledger-config", "what": "written", "by": "kubectl-edit", "relation": "config", "from_start": "2m0s after"}
	f.rows[0].near = append(f.rows[0].near, edited)
	out, _ := shapedCall(t, f, map[string]string{"AI_CAUSE_DISCOVERY": "true"}, map[string]interface{}{"namespace": "ledger"}, 12000)
	m := decode(t, out)
	fresh, _ := m["summary"].(map[string]interface{})["fresh"].([]interface{})
	if len(fresh) != 1 || !strings.HasPrefix(fresh[0].(string), "namespace ledger is new: every pod and workload read there was created in the last 15 minutes (the oldest 6m0s ago)") ||
		!strings.Contains(fresh[0].(string), "; 27 such changed_near entries of 7 objects were taken off its 10 rows, later changes stay") {
		t.Fatalf("fresh %v", fresh)
	}
	kept := 0
	for _, section := range []string{"candidates", "symptoms", "other"} {
		for _, e := range entries(t, m, section) {
			near, _ := e["changed_near"].([]interface{})
			for _, n := range near {
				if what := n.(map[string]interface{})["what"]; what != "written" {
					t.Fatalf("%s kept %v", e["id"], n)
				}
				kept++
			}
		}
	}
	if kept != 1 || m["changes_note"] != issuesChangesNote {
		t.Fatalf("kept %d changes, note %v", kept, m["changes_note"])
	}
	if candidates := entries(t, m, "candidates"); candidates[0]["id"] != "Deployment/ledger/ledger-worker" || candidates[0]["why"] != "start" {
		t.Fatalf("candidates %v", candidates)
	}
	f.created = map[string]string{"ledger": ago(16)}
	out, _ = shapedCall(t, f, map[string]string{"AI_CAUSE_DISCOVERY": "true"}, map[string]interface{}{"namespace": "ledger"}, 12000)
	if m := decode(t, out); m["summary"].(map[string]interface{})["fresh"] != nil || !strings.Contains(out, `"what":"created"`) {
		t.Fatalf("an older namespace was folded: %.400s", out)
	}
}

// The model-free measure: in each fixture, is the object at fault named within the first three entries of what the
// model reads, before (the 0.8.1 answer cut at 6,000 characters) and after (the shaped answer at 6,000 and at the
// cause-mode 12,000)? UPDATE_ISSUES_SHAPE_TABLE=<file> writes the table, ISSUES_SHAPE_SAMPLES=<dir> the answers.
func TestIssuesShape_FixturesTheFaultyObjectComesFirst(t *testing.T) {
	type result struct {
		rank, chars int
		top3        bool
	}
	measure := func(answer string, limit int, faulty string, shaped bool) result {
		m := decode(t, answer)
		lists := []string{"issues"}
		if shaped {
			lists = []string{"candidates", "symptoms", "other"}
		}
		named := regexp.MustCompile(`(^|[^a-z0-9-])` + regexp.QuoteMeta(faulty) + `($|[^a-z0-9-])`)
		res := result{chars: utf8.RuneCountInString(answer)}
		at, place := 0, 0
		for _, list := range lists {
			for _, e := range entries(t, m, list) {
				raw, _ := json.Marshal(e)
				i := strings.Index(answer[at:], string(raw))
				if i < 0 {
					t.Fatalf("entry not found in the answer: %s", raw)
				}
				at += i + len(raw)
				place++
				if utf8.RuneCountInString(answer[:at]) > limit {
					return res
				}
				if res.rank == 0 && named.Match(raw) {
					res.rank = place
					res.top3 = place <= 3
				}
			}
		}
		return res
	}
	arms := []struct {
		name string
		env  map[string]string
	}{{"0.8.1 defaults", nil}, {"causeDiscovery on", map[string]string{"AI_CAUSE_DISCOVERY": "true"}}}
	cell := func(r result) string {
		if r.rank == 0 {
			return "no (not within)"
		}
		yes := "no"
		if r.top3 {
			yes = "**yes**"
		}
		return fmt.Sprintf("%s (#%d)", yes, r.rank)
	}
	var table strings.Builder
	table.WriteString("| fixture | object at fault | switches | before: 0.8.1 answer cut at 6,000 | chars | after: shaped, 6,000 | chars | after: shaped, 12,000 | chars |\n|---|---|---|---|---|---|---|---|---|\n")
	totals := map[string]int{}
	for _, f := range issuesFixtures() {
		for _, arm := range arms {
			args := map[string]interface{}{}
			if f.namespace != "" {
				args["namespace"] = f.namespace
			}
			for _, k := range []string{"AI_CAUSE_DISCOVERY", "AI_QUIET_CHANGES", "AI_FAULT_ONSET", "AI_PAST_HINTS", "AI_TOOL_RESULT_DETAILS", "AI_TOOL_RESULTS_JSON"} {
				t.Setenv(k, arm.env[k])
			}
			t.Setenv("AI_CAUSE_MODE", "")
			fakeK8sService(t, func(r *http.Request) (int, string) { return 200, f.answer(r.URL.Query()) })
			before, err := handleIssues(ctxFor("c1"), args, bearer())
			if err != nil {
				t.Fatal(err)
			}
			after6, _ := shapedCall(t, f, arm.env, args, 6000)
			after12, _ := shapedCall(t, f, arm.env, args, 12000)
			b, a6, a12 := measure(before, 6000, f.faulty, false), measure(after6, 6000, f.faulty, true), measure(after12, 12000, f.faulty, true)
			if b.top3 && !a12.top3 || b.top3 && !a6.top3 {
				t.Errorf("%s %s: the shape lost what the 0.8.1 answer had: before %+v, after %+v %+v", f.name, arm.name, b, a6, a12)
			}
			if a12.chars > shapeRoom(12000) || a6.chars > shapeRoom(6000) {
				t.Errorf("%s %s: past the room: %d %d", f.name, arm.name, a6.chars, a12.chars)
			}
			absent := f.name == "selector-typo" && arm.env == nil // the Service has a row only with the wiring check
			if !absent && !a12.top3 {
				t.Errorf("%s %s: the object at fault is not in the first three: %+v\n%s", f.name, arm.name, a12, after12)
			}
			for k, r := range map[string]result{"before": b, "after6": a6, "after12": a12} {
				if r.top3 {
					totals[k]++
				}
			}
			table.WriteString(fmt.Sprintf("| %s | `%s` | %s | %s | %d | %s | %d | %s | %d |\n", f.about, f.faulty, arm.name, cell(b), b.chars, cell(a6), a6.chars, cell(a12), a12.chars))
			if dir := os.Getenv("ISSUES_SHAPE_SAMPLES"); dir != "" {
				slug := f.name + "-" + strings.ReplaceAll(strings.Fields(arm.name)[0], ".", "")
				for name, text := range map[string]string{"before": before, "after-6000": after6, "after-12000": after12} {
					if err := os.WriteFile(filepath.Join(dir, slug+"-"+name+".json"), []byte(text+"\n"), 0o644); err != nil {
						t.Fatal(err)
					}
				}
			}
		}
	}
	n := 2 * len(issuesFixtures())
	table.WriteString(fmt.Sprintf("| **in the first three, within the limit** | | | **%d/%d** | | **%d/%d** | | **%d/%d** | |\n", totals["before"], n, totals["after6"], n, totals["after12"], n))
	if path := os.Getenv("UPDATE_ISSUES_SHAPE_TABLE"); path != "" {
		if err := os.WriteFile(path, []byte(table.String()), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if totals["after12"] != n-1 {
		t.Errorf("after: %d of %d\n%s", totals["after12"], n, table.String())
	}
}
