package main

import (
	"net/http"
	"strings"
	"testing"
)

const routingReply = `{"route":{"receiver":"default","routes":[{"receiver":"pager","matchers":["severity=\"critical\""]}]},` +
	`"receivers":[{"name":"default","kinds":["slack"],"routes":1},{"name":"pager","kinds":["pagerduty"],"routes":1}],` +
	`"time_intervals":[],"inhibit_rules":0,"nodes":2,` +
	`"explain":{"labels":{"alertname":"X","cluster":"c"},"matches":[{"path":["(root)"],"receiver":"default"}]}}`

func TestAlertsList_RoutingAsksTheRoutingRouteOnlyWithItsSwitch(t *testing.T) {
	t.Setenv("AI_ALERT_ROUTING", "true")
	seen := fakeK8sService(t, func(*http.Request) (int, string) { return 200, routingReply })
	out, err := handleAlertsList(ctxFor("c1"), args{"routing": true, "alertname": "X", "alert_labels": map[string]interface{}{"team": "db"}, "state": "all"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if len(*seen) != 1 {
		t.Fatalf("%d calls", len(*seen))
	}
	r := (*seen)[0]
	q := r.URL.Query()
	if r.URL.Path != "/api/v1/alertstore/routing" || q.Get("alertname") != "X" || strings.Join(q["label"], " ") != "team=db" || q.Get("state") != "" || q.Get("cluster") != "c1" {
		t.Fatalf("request: %s %s", r.URL.Path, r.URL.RawQuery)
	}
	m := decode(t, out)
	if _, ok := m["route"]; !ok || m["nodes"] != float64(2) || !strings.HasPrefix(out, `{"explain":`) || !strings.HasSuffix(out, `}}`) {
		t.Fatalf("answer: %s", out)
	}
}

func TestAlertsList_RoutingOffIsTheAlertsRead(t *testing.T) {
	t.Setenv("AI_ALERT_ROUTING", "false")
	seen := fakeK8sService(t, func(*http.Request) (int, string) {
		return 200, `{"alerts":[],"total":0,"states":{},"byName":[],"silences":[]}`
	})
	if _, err := handleAlertsList(ctxFor("c1"), args{"routing": true}, bearer()); err != nil {
		t.Fatal(err)
	}
	if p := (*seen)[0].URL.Path; p != "/api/v1/alertstore/alerts" {
		t.Fatalf("with the switch off the call reads %s", p)
	}
}

func TestAlertsList_RoutingNoStoreIsTheAlternative(t *testing.T) {
	t.Setenv("AI_ALERT_ROUTING", "true")
	fakeK8sService(t, func(*http.Request) (int, string) {
		return 404, `{"detail":"alert store is not configured for this cluster"}`
	})
	out, err := handleAlertsList(ctxFor("c1"), args{"routing": true}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out, "unavailable") {
		t.Fatalf("answer: %s", out)
	}
}

func TestAlertsList_RoutingIsCutAt256KiB(t *testing.T) {
	t.Setenv("AI_ALERT_ROUTING", "true")
	big := `{"receiver":"r","matchers":["` + strings.Repeat("a", 190) + `"]}`
	nodes := strings.TrimSuffix(strings.Repeat(big+",", 1500), ",")
	reply := `{"route":{"receiver":"d","routes":[` + nodes + `]},"receivers":[],"nodes":1501}`
	fakeK8sService(t, func(*http.Request) (int, string) { return 200, reply })
	out, err := handleAlertsList(ctxFor("c1"), args{"routing": true}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if len(out) > alertRoutingMaxBytes || !strings.Contains(out, `"truncated":true`) {
		t.Fatalf("%d bytes: %.200s", len(out), out)
	}
}
