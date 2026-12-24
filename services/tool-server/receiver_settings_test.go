package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// routingOfSize is a routing answer of n receivers, each with five long integrations; the alert reaches the last one.
func routingOfSize(n int, explain bool) string {
	long := strings.Repeat("x", 190)
	var receivers []interface{}
	for i := 0; i < n; i++ {
		var settings []interface{}
		for j := 0; j < 5; j++ {
			settings = append(settings, map[string]interface{}{"kind": "slack", "values": map[string]interface{}{"channel": fmt.Sprintf("#c%d-%d", i, j), "username": long},
				"set": []interface{}{map[string]interface{}{"field": "api_url", "from": "inline"}}})
		}
		if i == n-1 {
			settings = settings[:1]
		}
		receivers = append(receivers, map[string]interface{}{"name": fmt.Sprintf("team-%03d", i), "kinds": []string{"slack"}, "settings": settings})
	}
	reply := map[string]interface{}{"route": map[string]interface{}{"receiver": "team-000"}, "receivers": receivers}
	if explain {
		reply["explain"] = map[string]interface{}{"matches": []interface{}{map[string]interface{}{"receiver": fmt.Sprintf("team-%03d", n-1), "path": []string{"(root)"}}}}
	}
	b, _ := json.Marshal(reply)
	return string(b)
}

func routingAnswer(t *testing.T, body string) string {
	t.Helper()
	t.Setenv("AI_ALERT_ROUTING", "true")
	fakeK8sService(t, func(*http.Request) (int, string) { return 200, body })
	out, err := handleAlertsList(ctxFor("c1"), args{"routing": true}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestAlertsList_RoutingGivesTheSettingsOfTheReceiversReached(t *testing.T) {
	out := routingAnswer(t, routingOfSize(100, true))
	at := strings.Index(out, `"channel":"#c99-0"`)
	if at < 0 || at > 1500 {
		t.Fatalf("the reached receiver's settings are at %d", at)
	}
	if strings.Count(out, `"channel":`) != 1 {
		t.Fatalf("a receiver not reached keeps its settings: %d", strings.Count(out, `"channel":`))
	}
	t.Logf("100 receivers of five integrations, with an explain: %d characters", len(out))
}

// with no alert asked about, the settings are written after the tree: past the model's length they are what is cut
func TestAlertsList_RoutingSettingsWithoutAnAlertComeAfterTheTree(t *testing.T) {
	out := routingAnswer(t, routingOfSize(100, false))
	cut := strings.Index(out, `"receiver_settings_note"`)
	if cut < strings.Index(out, `"route"`) || cut > strings.Index(out, `"receiver_settings":[`) {
		t.Fatalf("route %d note %d", strings.Index(out, `"route"`), cut)
	}
	// everything before the note is what an answer with no settings holds
	if strings.Count(out[:cut], `"name":"team-`) != 100 || strings.Contains(out[:cut], `"channel"`) {
		t.Fatalf("a setting before the tree: %.300s", out)
	}
	m := decode(t, out)
	rows, _ := m["receiver_settings"].([]interface{})
	b, _ := json.Marshal(rows)
	if len(rows) == 0 || len(b) > receiverSettingsMax+len(rows)+2 {
		t.Fatalf("%d receivers, %d bytes", len(rows), len(b))
	}
	t.Logf("100 receivers, no alert: settings start at %d of %d characters", cut, len(out))
}

// personal data is masked here, once over the answer: two addresses get two numbers, and with it off stay as written
func TestAlertsList_RoutingAddressesKeepApartUnderPII(t *testing.T) {
	old := redactOpts
	t.Cleanup(func() { redactOpts = old })
	out := routingAnswer(t, `{"receivers":[{"name":"a","settings":[{"kind":"email","values":{"to":"first@example.com","from":"am@example.com"}}]},`+
		`{"name":"b","settings":[{"kind":"email","values":{"to":"second@example.com","from":"am@example.com"}}]}]}`)
	for _, pii := range []bool{false, true} {
		redactOpts = redact.Options{Enabled: true, PII: pii}
		got, _ := maskToolOutput(out, nil)
		m := decode(t, got)
		var to, from []string
		rows, _ := m["receiver_settings"].([]interface{})
		for _, r := range rows {
			values := r.(map[string]interface{})["settings"].([]interface{})[0].(map[string]interface{})["values"].(map[string]interface{})
			to, from = append(to, values["to"].(string)), append(from, values["from"].(string))
		}
		if len(to) != 2 || to[0] == to[1] || from[0] != from[1] || from[0] == to[0] || strings.Contains(got, "@example.com") == pii {
			t.Fatalf("pii=%v: %s", pii, got)
		}
	}
}

// the read asks for the settings; the screen does not
func TestAlertsList_RoutingAsksForTheSettings(t *testing.T) {
	t.Setenv("AI_ALERT_ROUTING", "true")
	seen := fakeK8sService(t, func(*http.Request) (int, string) { return 200, `{"receivers":[]}` })
	if _, err := handleAlertsList(ctxFor("c1"), args{"routing": true}, bearer()); err != nil {
		t.Fatal(err)
	}
	if len(*seen) != 1 || (*seen)[0].URL.Query().Get("settings") != "true" {
		t.Fatalf("%d calls", len(*seen))
	}
}
