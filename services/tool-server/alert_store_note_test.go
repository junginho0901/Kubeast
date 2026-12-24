package main

import (
	"encoding/json"
	"strings"
	"testing"
	"unicode/utf8"
)

// routingWithSet is a routing answer of one receiver the alert reaches, with a field only said to be set (or none), and
// pad characters in the explain's notes.
func routingWithSet(explain, set bool, pad int) string {
	integration := map[string]interface{}{"kind": "slack", "values": map[string]interface{}{"channel": "#c", "username": strings.Repeat("u", 180)}}
	if set {
		integration["set"] = []interface{}{map[string]interface{}{"field": "api_url", "from": "inline"}}
	}
	reply := map[string]interface{}{"route": map[string]interface{}{"receiver": "a"},
		"receivers": []interface{}{map[string]interface{}{"name": "a", "kinds": []string{"slack"}, "settings": []interface{}{integration, integration}}}}
	if explain {
		reply["explain"] = map[string]interface{}{"matches": []interface{}{map[string]interface{}{"receiver": "a"}}, "notes": []string{strings.Repeat("n", pad)}}
	}
	b, _ := json.Marshal(reply)
	return string(b)
}

// the answer says first that it does not tell which object the store is, and gives no address; also past what is read
func TestAlertsList_RoutingSaysFirstTheStoresObjectIsNotTold(t *testing.T) {
	for _, body := range []string{routingWithSet(false, true, 0), routingWithSet(true, true, 0), routingWithSet(true, true, 9000), routingOfSize(100, true), `{"receivers":[]}`} {
		out := routingAnswer(t, body)
		if !strings.HasPrefix(out, `{"alert_store_note":"Kubeast reads the alert store set in its chart value features.alertStore.url.`) || strings.Contains(out, "://") {
			t.Errorf("%.300s", out)
		}
	}
}

func TestAlertsList_RoutingSaysWhatTheScreensShowBeforeSettingsWithASetField(t *testing.T) {
	for _, explain := range []bool{false, true} {
		out := routingAnswer(t, routingWithSet(explain, true, 0))
		if !strings.Contains(out, `"receiver_settings_about":"A field in set is configured but its value is not given here; it is in the configuration the store runs with. The Alerts screens show a receiver's name, kind and number of routes only.","receiver_settings":[`) {
			t.Errorf("explain=%v: %s", explain, out)
		}
		if out := routingAnswer(t, routingWithSet(explain, false, 0)); strings.Contains(out, "receiver_settings_about") || !strings.Contains(out, "receiver_settings") {
			t.Errorf("explain=%v, nothing set: %s", explain, out)
		}
	}
}

// the two texts are counted with the settings: however long what stands in front of them in an explain is, settings that
// are given end inside what the model reads
func TestAlertsList_RoutingTextsAreCountedWithTheSettings(t *testing.T) {
	given := 0
	for pad := 3000; pad <= 6000; pad += 7 {
		var reply map[string]interface{}
		if err := json.Unmarshal([]byte(routingWithSet(true, true, 0)), &reply); err != nil {
			t.Fatal(err)
		}
		reply["explain"].(map[string]interface{})["store_note"] = strings.Repeat("s", pad)
		body, _ := json.Marshal(reply)
		out := routingAnswer(t, string(body))
		at := strings.Index(out, `"receiver_settings":[`)
		if at < 0 {
			continue
		}
		given++
		var settings json.RawMessage
		if err := json.NewDecoder(strings.NewReader(out[at+len(`"receiver_settings":`):])).Decode(&settings); err != nil {
			t.Fatal(err)
		}
		if end := utf8.RuneCountInString(out[:at]) + len(`"receiver_settings":`) + utf8.RuneCount(settings); end > answerRead {
			t.Fatalf("pad %d: the settings end at %d", pad, end)
		}
	}
	if given == 0 {
		t.Fatal("no settings given")
	}
}

// a receiver of one integration is given whole or not at all: what does not fit is counted in the note, and a reason or the
// sentence about the settings is never cut in the middle
func TestAlertsList_RoutingSettingsThatDoNotFitAreLeftOutWhole(t *testing.T) {
	receiver := func(name string, pad int) map[string]interface{} {
		return map[string]interface{}{"name": name, "kinds": []string{"email"}, "settings": []interface{}{map[string]interface{}{"kind": "email",
			"values": map[string]interface{}{"channel": strings.Repeat("v", pad)},
			"set":    []interface{}{map[string]interface{}{"field": "auth_username", "from": "inline", "why": "the reason, to its end.", "written_in": "receiver or global"}}}}}
	}
	for _, c := range []struct {
		first, second int
		given         int
	}{{100, 900, 1}, {900, 900, 0}, {100, 100, 2}} {
		body, _ := json.Marshal(map[string]interface{}{
			"receivers": []interface{}{receiver("a", c.first), receiver("b", c.second)},
			"explain": map[string]interface{}{"matches": []interface{}{map[string]interface{}{"receiver": "a"}, map[string]interface{}{"receiver": "b"}},
				"notes": []string{strings.Repeat("n", answerRead)}},
		})
		out := routingAnswer(t, string(body))
		if got := strings.Count(out, `"why":"the reason, to its end.","written_in":"receiver or global"}`); got != c.given {
			t.Errorf("%+v: %d given", c, got)
		}
		if strings.Contains(out, `"receiver_settings_about":"`+receiverSettingsAbout+`"`) != (c.given > 0) {
			t.Errorf("%+v: the sentence about them: %.1500s", c, out)
		}
		if strings.Contains(out, "are not shown (answer size)") != (c.given < 2) {
			t.Errorf("%+v: the note: %.1500s", c, out)
		}
	}
}

// integrations as k8s-service gives them, with every field about where a value is written
const (
	emailIntegration = `{"kind":"email","values":{"from":"am@example.com","hello":"localhost","require_tls":true,"send_resolved":false,` +
		`"smarthost":"smtp.example.com:587","to":"ops@example.com"},` +
		`"set":[{"field":"auth_username","from":"inline","why":"not a mail address, so it may be a key","written_in":"receiver or global.smtp_auth_username"},` +
		`{"field":"auth_password","from":"inline","written_in":"receiver or global.smtp_auth_password"}],` +
		`"values_written_in":{"from":"receiver or global.smtp_from","smarthost":"receiver or global.smtp_smarthost"}}`
	slackIntegration = `{"kind":"slack","values":{"channel":"#alerts","send_resolved":false,"username":"Alertmanager"},` +
		`"set":[{"field":"api_url","from":"inline","written_in":"receiver or global.slack_api_url"}]}`
	webIntegration = `{"kind":"webhook","auth":"basic_auth","values":{"send_resolved":true},` +
		`"set":[{"field":"http_config.basic_auth.username","from":"inline","why":"not a mail address, so it may be a key"},` +
		`{"field":"url","from":"inline"},{"field":"http_config.basic_auth.password","from":"inline"}]}`
)

// longRouting is an answer whose alert reaches one receiver of these integrations, before a route tree of pad characters.
func longRouting(pad int, integrations ...string) string {
	return `{"receivers":[{"name":"on-call","kinds":["email"],"settings":[` + strings.Join(integrations, ",") + `]}],` +
		`"explain":{"matches":[{"receiver":"on-call","path":["(root)"]}]},"route":{"receiver":"` + strings.Repeat("r", pad) + `"}}`
}

// a receiver whose integrations do not all fit gives the first of them, by kind, and counts the rest
func TestAlertsList_RoutingGivesAsManyIntegrationsAsFit(t *testing.T) {
	for name, c := range map[string]struct {
		pad          int
		integrations []string
	}{
		"two emails behind long routes":            {6000, []string{emailIntegration, emailIntegration}},
		"three emails behind long routes":          {6000, []string{emailIntegration, emailIntegration, emailIntegration}},
		"email, slack and webhook":                 {6000, []string{emailIntegration, slackIntegration, webIntegration}},
		"three webhooks":                           {6000, []string{webIntegration, webIntegration, webIntegration}},
		"five slacks":                              {6000, []string{slackIntegration, slackIntegration, slackIntegration, slackIntegration, slackIntegration}},
		"five emails in a short answer":            {0, []string{emailIntegration, emailIntegration, emailIntegration, emailIntegration, emailIntegration}},
		"a small one behind one that fits by half": {6000, []string{emailIntegration, emailIntegration, slackIntegration}},
	} {
		var m struct {
			Explain struct {
				Settings []struct {
					Settings []map[string]interface{} `json:"settings"`
					Omitted  int                      `json:"settings_omitted"`
				} `json:"receiver_settings"`
				About string `json:"receiver_settings_about"`
				Note  string `json:"receiver_settings_note"`
			} `json:"explain"`
		}
		if err := json.Unmarshal([]byte(routingAnswer(t, longRouting(c.pad, c.integrations...))), &m); err != nil {
			t.Fatal(err)
		}
		if len(m.Explain.Settings) != 1 || len(m.Explain.Settings[0].Settings) == 0 {
			t.Errorf("%s: no settings: %+v", name, m.Explain)
			continue
		}
		one := m.Explain.Settings[0]
		if len(one.Settings)+one.Omitted != len(c.integrations) || m.Explain.About == "" || m.Explain.Note != "" {
			t.Errorf("%s: %d given, %d omitted of %d; note %q", name, len(one.Settings), one.Omitted, len(c.integrations), m.Explain.Note)
		}
		// the ones given are the first ones, each with its kind
		for i, in := range one.Settings {
			if !strings.HasPrefix(c.integrations[i], `{"kind":"`+in["kind"].(string)+`"`) {
				t.Errorf("%s: integration %d is %v", name, i, in["kind"])
			}
		}
		t.Logf("%s: %d given, %d omitted", name, len(one.Settings), one.Omitted)
	}
}

// the one way a receiver gives no integration: its first alone is past what there is room for, and the note counts it
func TestAlertsList_RoutingAFirstIntegrationPastTheRoomLeavesTheReceiverOut(t *testing.T) {
	big := `{"kind":"slack","values":{"channel":"` + strings.Repeat("c", 1100) + `"}}`
	out := routingAnswer(t, longRouting(6000, big, slackIntegration))
	if strings.Contains(out, `"receiver_settings":[`) || strings.Contains(out, "receiver_settings_about") || !strings.Contains(out, "The settings of 1 receivers are not shown") {
		t.Errorf("%.600s", out[5900:])
	}
}
