package main

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
)

// The model reads the start of an answer to its length (6,000 characters): what mutes the labels now and the routes
// stay in it, whatever the lists, the receivers' settings and the ended silences hold.
func TestAlertsList_RoutingExplainKeepsWhatMutesNowAndTheRoutesInTheFirstCharacters(t *testing.T) {
	t.Setenv("AI_ALERT_ROUTING", "true")
	const read = 6000
	long := strings.Repeat("c", 300)
	var silences, inhibits, ended, receivers, matches []string
	for i := 0; i < 12; i++ {
		silences = append(silences, fmt.Sprintf(`{"id":"run%d","state":"active","scope":"cluster","matchers":["namespace=\"n%d\""],"comment":"%s"}`, i, i, long))
	}
	// listed first by the store, and not muting now
	silences = append([]string{`{"id":"later","state":"pending","comment":"` + long + `"}`, `{"id":"maybe","state":"active","depends_on_labels_not_given":["pod"]}`}, silences...)
	for i := 0; i < 12; i++ {
		inhibits = append(inhibits, fmt.Sprintf(`{"name":"rule-%d","source":["a=\"b\""],"target":["severity=\"warning\""],"predicted":%t,"source_count":5,`+
			`"source_alerts":[{"alertname":"A","fingerprint":"f1","state":"active"},{"alertname":"B","fingerprint":"f2","state":"active"}],"note":"%s"}`, i, i < 6, strings.Repeat("n", 170)))
	}
	for i := 0; i < 9; i++ {
		ended = append(ended, fmt.Sprintf(`{"id":"gone%d","state":"expired","comment":"%s"}`, i, long))
	}
	for i := 0; i < 3; i++ {
		name := fmt.Sprintf("team-%d", i)
		matches = append(matches, `{"path":["(root)","team=\"x\""],"receiver":"`+name+`","receiver_inherited":true,"receiver_from":["(root)"],"group_wait":"30s","group_interval":"5m","repeat_interval":"4h"}`)
		receivers = append(receivers, `{"name":"`+name+`","kinds":["slack"],"settings":[{"kind":"slack","values":{"channel":"#`+name+`","username":"`+strings.Repeat("u", 190)+`"}}]}`)
	}
	reply := `{"route":{"receiver":"d"},"receivers":[` + strings.Join(receivers, ",") + `],"nodes":1,"explain":{` +
		`"config_hash":"abc","read_at":"2026-12-22T00:00:00Z","inhibit_note":"x","labels":{"alertname":"Foo","severity":"warning"},` +
		`"matches":[` + strings.Join(matches, ",") + `],"notes":["n1","n2"],"store":[{"fingerprint":"f","state":"silenced","silenced_by":["run0"]}],` +
		`"inhibit":[` + strings.Join(inhibits, ",") + `],"silences":[` + strings.Join(silences, ",") + `],` +
		`"ended_silences":{"note":"they block nothing now","total":9,"silences":[` + strings.Join(ended, ",") + `]}}}`
	fakeK8sService(t, func(*http.Request) (int, string) { return 200, reply })
	out, err := handleAlertsList(ctxFor("c1"), args{"routing": true, "alertname": "Foo"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	at := func(s string) int { return strings.Index(out, s) }
	order := []string{`"store"`, `"silences":[`, `"id":"run0"`, `"inhibit":[`, `"name":"rule-0"`, `"matches"`, `"receiver_from"`, `"receiver_settings":[`,
		`"ended_silences":{`, `"note":"they block nothing now"`, `"id":"gone0"`, `"silences_other":[`, `"inhibit_other":[`, `"receivers":[`, `"route"`}
	for i := 1; i < len(order); i++ {
		if at(order[i-1]) < 0 || at(order[i-1]) >= at(order[i]) {
			t.Fatalf("%s at %d, then %s at %d", order[i-1], at(order[i-1]), order[i], at(order[i]))
		}
	}
	if at(`"receiver":"team-2"`) > read || at(`"id":"run3"`) > read || at(`"name":"rule-3"`) > read || at(`"channel":"#team-0"`) > read || at(`"id":"gone0"`) > read {
		t.Fatalf("past %d: run3 %d rule-3 %d team-2 %d settings %d of %d", read, at(`"id":"run3"`), at(`"name":"rule-3"`), at(`"receiver":"team-2"`), at(`"channel":"#team-0"`), len(out))
	}
	for _, id := range []string{`"id":"later"`, `"id":"maybe"`, `"id":"run4"`} {
		if at(id) < at(`"silences_other":[`) {
			t.Errorf("%s is not after the routes: %d", id, at(id))
		}
	}
	if !strings.Contains(out[:2000], `"silences_total":14`) || !strings.Contains(out[:3000], `"inhibit_total":12`) {
		t.Fatalf("how many there were is in front: %.600s", out)
	}
	t.Logf("run0 %d, run3 %d, rule-3 %d, matches %d, settings %d, ended %d, whole %d characters", at(`"id":"run0"`), at(`"id":"run3"`), at(`"name":"rule-3"`),
		at(`"matches"`), at(`"receiver_settings":[`), at(`"ended_silences":{`), len(out))
}

// what the store says it sends to is a receiver the alert reaches, also where no route read here names it
func TestAlertsList_RoutingSettingsIncludeTheStoresReceivers(t *testing.T) {
	t.Setenv("AI_ALERT_ROUTING", "true")
	reply := `{"receivers":[{"name":"a","settings":[{"kind":"slack","values":{"channel":"#a"}}]},{"name":"b","settings":[{"kind":"slack","values":{"channel":"#b"}}]},` +
		`{"name":"c","settings":[{"kind":"slack","values":{"channel":"#c"}}]}],"explain":{"matches":[{"receiver":"a"}],"store":[{"receivers":["b"]}]}}`
	fakeK8sService(t, func(*http.Request) (int, string) { return 200, reply })
	out, err := handleAlertsList(ctxFor("c1"), args{"routing": true, "alertname": "Foo"}, bearer())
	if err != nil || !strings.Contains(out, "#a") || !strings.Contains(out, "#b") || strings.Contains(out, "#c") {
		t.Fatalf("%v %s", err, out)
	}
}

// Many alerts firing at once: the store counts come first, each rule in front names two of its sources, and what mutes
// and the routes taken stay in the characters the model reads.
func TestAlertsList_RoutingExplainOfManyFiringAlertsKeepsTheRoutesInTheFirstCharacters(t *testing.T) {
	t.Setenv("AI_ALERT_ROUTING", "true")
	const read = 6000
	var store, silences, inhibits, matches, receivers, sources []string
	for i := 0; i < 5; i++ {
		store = append(store, fmt.Sprintf(`{"fingerprint":"0123456789abcd%02d","state":"firing","receivers":["team-0","team-1","team-2"]}`, i))
	}
	for i := 0; i < 7; i++ {
		silences = append(silences, fmt.Sprintf(`{"id":"00000000-0000-0000-0000-00000000000%d","state":"active","scope":"cluster","matchers":["namespace=\"shop\""],"created_by":"someone","comment":"planned work on the node pool","starts_at":"2026-12-24T00:00:00Z","ends_at":"2026-12-25T00:00:00Z"}`, i))
	}
	for i := 0; i < 5; i++ {
		sources = append(sources, fmt.Sprintf(`{"alertname":"NodeNotReady","fingerprint":"abcdef012345678%d","state":"firing"}`, i))
	}
	for i := 0; i < 6; i++ {
		inhibits = append(inhibits, fmt.Sprintf(`{"name":"rule-%d","source":["severity=\"critical\""],"target":["severity=\"warning\""],"equal":["namespace","alertname"],"predicted":true,"source_count":8,"source_alerts":[%s]}`, i, strings.Join(sources, ",")))
	}
	for i := 0; i < 3; i++ {
		name := fmt.Sprintf("team-%d", i)
		matches = append(matches, `{"path":["(root)","team=\"x\""],"receiver":"`+name+`","group_by":["alertname","namespace"],"group_wait":"30s","group_interval":"5m","repeat_interval":"4h"}`)
		receivers = append(receivers, `{"name":"`+name+`","kinds":["slack"],"settings":[{"kind":"slack","values":{"channel":"#`+name+`"}}]}`)
	}
	reply := `{"route":{"receiver":"d"},"receivers":[` + strings.Join(receivers, ",") + `],"nodes":1,"explain":{"config_hash":"abc","read_at":"2026-12-24T00:00:00Z",` +
		`"labels":{"alertname":"KubePodCrashLooping","severity":"warning"},"store_total":12,"store_states":{"firing":12},"store_note":"store lists 5 of 12 alerts, the firing ones first; 7 are not listed. store_states counts all of them.",` +
		`"store":[` + strings.Join(store, ",") + `],"silences_total":7,"silences_blocking":7,"silences":[` + strings.Join(silences, ",") + `],` +
		`"inhibit":[` + strings.Join(inhibits, ",") + `],"matches":[` + strings.Join(matches, ",") + `]}}`
	fakeK8sService(t, func(*http.Request) (int, string) { return 200, reply })
	out, err := handleAlertsList(ctxFor("c1"), args{"routing": true, "alertname": "KubePodCrashLooping"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	at := func(s string) int { return strings.Index(out, s) }
	end := at(`"receiver":"team-2"`)
	if end < 0 || end > read || at(`"store_states"`) > at(`"store":[`) || at(`"silences_blocking":7`) < 0 || at(`"silences_total":7`) < 0 {
		t.Fatalf("last route at %d of %d: %.6000s", end, len(out), out)
	}
	if !strings.Contains(out, `"source_alerts_left_out":6`) || strings.Contains(out[:end], "abcdef0123456782") {
		t.Fatalf("sources of a rule in front: %.6000s", out)
	}
	t.Logf("store %d, silences %d, inhibit %d, matches %d, last route %d, settings %d, whole %d", at(`"store_total"`), at(`"silences":[`), at(`"inhibit":[`),
		at(`"matches"`), end, at(`"receiver_settings":[`), len(out))
}
