package main

import (
	"net/http"
	"strings"
	"testing"
)

const endedRoute = `{"silences":[{"id":"r1","state":"active"}],"ended":{"note":"they block nothing now","total":9,"silences":[{"id":"e1","state":"expired","ended_at":"2026-12-24T01:00:00Z"}]}}`

func TestAlertsList_RecentlyEndedSilencesComeApartWithRoutingOnOnly(t *testing.T) {
	fakeK8sService(t, func(*http.Request) (int, string) { return 200, endedRoute })
	for _, on := range []string{"true", ""} {
		t.Setenv("AI_ALERT_ROUTING", on)
		out, err := handleAlertsList(ctxFor("c1"), args{"silences": true}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		m := decode(t, out)
		if list, _ := m["silences"].([]interface{}); len(list) != 1 || m["total"] != float64(1) {
			t.Fatalf("an ended silence is in the list or the count: %s", out)
		}
		if on == "" {
			if strings.Contains(out, "ended_at") || m["recently_ended"] != nil {
				t.Fatalf("off: %s", out)
			}
			continue
		}
		ended, _ := m["recently_ended"].(map[string]interface{})
		if list, _ := ended["silences"].([]interface{}); len(list) != 1 || ended["total"] != float64(9) {
			t.Fatalf("%s", out)
		}
		// after the running ones, with its words inside it, before the list
		running, note, first := strings.Index(out, `"id":"r1"`), strings.Index(out, "block nothing now"), strings.Index(out, `"id":"e1"`)
		if strings.Index(out, `"recently_ended"`) < running || note < running || first < note {
			t.Fatalf("running %d note %d ended %d: %s", running, note, first, out)
		}
	}
}
