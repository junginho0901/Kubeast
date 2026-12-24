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
	if _, ok := m["route"]; !ok || m["nodes"] != float64(2) || !strings.HasPrefix(out, `{"alert_store_note":`) || !strings.HasSuffix(out, `}}`) {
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

// the store is there and answered its status with no configuration: the answer says that, not that no store is configured
func TestAlertsList_RoutingStoreWithNoConfigurationIsUnavailableWithItsOwnWay(t *testing.T) {
	t.Setenv("AI_ALERT_ROUTING", "true")
	fakeK8sService(t, func(*http.Request) (int, string) {
		return 404, `{"detail":"the alert store answered its status without a configuration (config.original is empty)"}`
	})
	out, err := handleAlertsList(ctxFor("c1"), args{"routing": true}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out, `"unavailable"`) || !strings.Contains(out, "without a configuration") || !strings.Contains(out, "alerts_list without routing") || strings.Contains(out, "No alert store is configured") {
		t.Fatalf("answer: %s", out)
	}
}

// an answer for one alert carries its routes' intervals in the explain, once, before the lists; a read without an
// alert carries the whole configuration's
func TestAlertsList_RoutingSaysTheTimeIntervalsOnce(t *testing.T) {
	t.Setenv("AI_ALERT_ROUTING", "true")
	const iv = `[{"name":"night","definition":[{"times":[{"start_time":"00:00","end_time":"06:00"}],"location":"UTC"}],"now":"in"}]`
	whole := `"route":{"receiver":"d","time_hold":{"state":"held","by":["night"]}},"receivers":[],"intervals":` + iv + `,"evaluated_at":"2026-12-23T01:00:00Z"`
	reply := `{` + whole + `,"explain":{"matches":[{"receiver":"d","time_hold":{"state":"held","by":["night"],"source":"store"}}],"store":[],"evaluated_at":"2026-12-23T01:00:00Z","intervals":` + iv + `}}`
	fakeK8sService(t, func(*http.Request) (int, string) { return 200, reply })
	out, err := handleAlertsList(ctxFor("c1"), args{"routing": true, "alertname": "A"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(out, `"definition"`) != 1 || strings.Count(out, `"evaluated_at"`) != 1 || !strings.Contains(out, `"source":"store"`) ||
		strings.Index(out, `"intervals"`) < strings.Index(out, `"matches"`) {
		t.Fatalf("answer: %s", out)
	}
	reply = `{` + whole + `}`
	out, err = handleAlertsList(ctxFor("c1"), args{"routing": true}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	// the tree comes before the definitions, which are the first a cut answer may lose
	if strings.Count(out, `"definition"`) != 1 || !strings.Contains(out, `"now":"in"`) || !strings.Contains(out, `"state":"held"`) ||
		strings.Index(out, `"route"`) > strings.Index(out, `"intervals"`) {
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

func TestAlertsList_RoutingAnswerOrderKeepsTheExplainFirst(t *testing.T) {
	t.Setenv("AI_ALERT_ROUTING", "true")
	reply := `{"route":{"receiver":"d"},"inhibit":[{"name":"r1"}],"receivers":[{"name":"d"}],"nodes":1,"config_hash":"abc","explain":{"matches":[{"receiver":"d"}]}}`
	fakeK8sService(t, func(*http.Request) (int, string) { return 200, reply })
	out, err := handleAlertsList(ctxFor("c1"), args{"routing": true, "alertname": "A"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	ex, rec, ih, rt := strings.Index(out, `"explain"`), strings.Index(out, `"receivers"`), strings.Index(out, `"inhibit"`), strings.Index(out, `"route"`)
	if !(ex >= 0 && ex < rec && rec < ih && ih < rt) {
		t.Fatalf("explain %d receivers %d inhibit %d route %d: %s", ex, rec, ih, rt, out)
	}
}

func TestAlertsList_RoutingLongListsOfAnExplainGiveWayBeforeItsRoutes(t *testing.T) {
	t.Setenv("AI_ALERT_ROUTING", "true")
	silence := `{"id":"s","state":"active","comment":"` + strings.Repeat("c", 3000) + `"}`
	silences := strings.TrimSuffix(strings.Repeat(silence+",", 100), ",")
	reply := `{"route":{"receiver":"d"},"inhibit":[{"name":"r1"}],"receivers":[{"name":"d"}],"nodes":1,` +
		`"explain":{"matches":[{"receiver":"d","group_wait":"30s"}],"silences":[` + silences + `],"store":[{"fingerprint":"f","state":"firing"}],"notes":["n"]}}`
	fakeK8sService(t, func(*http.Request) (int, string) { return 200, reply })
	out, err := handleAlertsList(ctxFor("c1"), args{"routing": true, "alertname": "A"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if len(out) > alertRoutingMaxBytes || !strings.Contains(out, `"truncated":true`) || !strings.Contains(out, `"group_wait":"30s"`) || !strings.Contains(out, `"store"`) {
		t.Fatalf("%d bytes: %.300s", len(out), out)
	}
	if strings.Count(out, `"id":"s"`) != blockingFront {
		t.Fatalf("silences kept: %d", strings.Count(out, `"id":"s"`))
	}
}
