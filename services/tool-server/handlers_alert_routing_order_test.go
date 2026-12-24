package main

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
)

// The model reads the start of an answer to its length (6,000 characters), so the explain's routes and the store's
// decision come before its long lists whatever the lists hold.
func TestAlertsList_RoutingExplainKeepsTheRoutesAndTheStoreInTheFirstCharacters(t *testing.T) {
	t.Setenv("AI_ALERT_ROUTING", "true")
	var silences, inhibits []string
	for i := 0; i < 10; i++ {
		silences = append(silences, fmt.Sprintf(`{"id":"s%d","state":"active","scope":"cluster","matchers":["namespace=\"n%d\""],"comment":"%s","depends_on_labels_not_given":["namespace"]}`, i, i, strings.Repeat("c", 300)))
	}
	for i := 0; i < 12; i++ {
		inhibits = append(inhibits, fmt.Sprintf(`{"name":"rule-%d","source":["a=\"b\""],"target":["severity=\"warning\""],"predicted":true,"source_count":5,`+
			`"source_alerts":[{"alertname":"A","fingerprint":"f1","state":"active"},{"alertname":"B","fingerprint":"f2","state":"active"}],"note":"%s"}`, i, strings.Repeat("n", 170)))
	}
	reply := `{"route":{"receiver":"d"},"receivers":[{"name":"d"}],"nodes":1,"explain":{` +
		`"config_hash":"abc","read_at":"2026-12-22T00:00:00Z","inhibit_note":"x","labels":{"alertname":"Foo","severity":"warning"},` +
		`"matches":[{"path":["(root)"],"receiver":"d","group_wait":"30s"}],"notes":["n1","n2"],` +
		`"store":[{"fingerprint":"f","state":"inhibited"}],` +
		`"inhibit":[` + strings.Join(inhibits, ",") + `],"silences":[` + strings.Join(silences, ",") + `]}}`
	fakeK8sService(t, func(*http.Request) (int, string) { return 200, reply })
	out, err := handleAlertsList(ctxFor("c1"), args{"routing": true, "alertname": "Foo"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	store, matches := strings.Index(out, `"store"`), strings.Index(out, `"matches"`)
	inhibit, silence := strings.Index(out, `"inhibit":[`), strings.Index(out, `"silences":[`)
	if store < 0 || store > 4000 || matches < 0 || matches > store || inhibit < store || silence < inhibit {
		t.Fatalf("matches %d store %d inhibit %d silences %d", matches, store, inhibit, silence)
	}
	if !strings.Contains(out[:4000], `"inhibit_total":12`) || !strings.Contains(out[:4000], `"silences_total":10`) {
		t.Fatalf("how many there were is in front: %.600s", out)
	}
}
