package alerts

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// routingConfig holds receiver settings a read must never return.
const routingConfig = `
global:
  slack_api_url: https://hooks.slack.example/T000/B000/SECRETSLACKTOKEN
route:
  receiver: default
  group_by: [alertname, cluster]
  routes:
    - matchers: ['severity="critical"', 'cluster=~"eks-.*"']
      receiver: pager
      continue: true
    - match:
        team: db
      receiver: dba
      mute_time_intervals: [nights]
      routes:
        - match_re:
            namespace: "prod-.*"
          receiver: dba-prod
    - matchers: ['alertname="Watchdog"']
      receiver: ""
receivers:
  - name: default
    slack_configs:
      - api_url: https://hooks.slack.example/T000/B000/SECRETSLACKTOKEN
        channel: "#secret-channel"
  - name: pager
    pagerduty_configs:
      - routing_key: SECRETPAGERKEY
    webhook_configs:
      - url: https://hook.example/SECRETWEBHOOK
  - name: dba
    email_configs:
      - to: dba-secret@example.com
  - name: dba-prod
    webhook_configs:
      - url: https://hook.example/PRODSECRET
inhibit_rules:
  - source_matchers: ['severity="critical"']
    target_matchers: ['severity="warning"']
mute_time_intervals:
  - name: nights
time_intervals:
  - name: weekdays
`

func fakeStatus(t *testing.T, original string) *Store {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v2/status" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		b, _ := json.Marshal(map[string]interface{}{"config": map[string]string{"original": original}})
		_, _ = w.Write(b)
	}))
	t.Cleanup(srv.Close)
	s, err := New(Config{Enabled: true, URL: srv.URL, ClusterLabel: "cluster", Clusters: map[string]string{"alpha": "eks-alpha"},
		MaxAlerts: 100, Timeout: 5 * time.Second, PerUserPerMinute: 30})
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestRouting_TreeReceiversAndNoSettings(t *testing.T) {
	s := fakeStatus(t, routingConfig)
	res, err := s.Routing(context.Background(), "alpha", Query{})
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(res)
	for _, secret := range []string{"SECRET", "hooks.slack", "hook.example", "dba-secret", "api_url", "channel", "routing_key", "slack_api_url"} {
		if strings.Contains(string(raw), secret) {
			t.Fatalf("the answer holds %q: %s", secret, raw)
		}
	}
	if res.Nodes != 5 || res.InhibitRules != 1 || res.Explain != nil || len(res.Route.Routes) != 3 {
		t.Fatalf("tree: nodes %d inhibit %d routes %d", res.Nodes, res.InhibitRules, len(res.Route.Routes))
	}
	if got := res.Route.Routes[2]; got.Receiver != "default" || !got.Inherited {
		t.Fatalf("a route with no receiver takes its parent's: %+v", got)
	}
	kinds := map[string]string{}
	for _, r := range res.Receivers {
		kinds[r.Name] = strings.Join(r.Kinds, "+")
	}
	if kinds["default"] != "slack" || kinds["pager"] != "pagerduty+webhook" || kinds["dba"] != "email" || kinds["dba-prod"] != "webhook" {
		t.Fatalf("receivers: %v", kinds)
	}
	if strings.Join(res.TimeIntervals, ",") != "nights,weekdays" {
		t.Fatalf("intervals: %v", res.TimeIntervals)
	}
}

func TestRouting_ExplainFollowsAlertmanagersMatching(t *testing.T) {
	s := fakeStatus(t, routingConfig)
	for name, c := range map[string]struct {
		q    Query
		want []string
	}{
		// critical matches the first route, which continues, then nothing else
		"continue":  {Query{AlertName: "X", Labels: map[string]string{"severity": "critical"}}, []string{"pager"}},
		"nested":    {Query{AlertName: "X", Labels: map[string]string{"team": "db", "namespace": "prod-shop"}}, []string{"dba-prod"}},
		"parent":    {Query{AlertName: "X", Labels: map[string]string{"team": "db", "namespace": "dev"}}, []string{"dba"}},
		"root":      {Query{AlertName: "X"}, []string{"default"}},
		"inherited": {Query{AlertName: "Watchdog"}, []string{"default"}},
		"both-hits": {Query{AlertName: "X", Labels: map[string]string{"severity": "critical", "team": "db"}}, []string{"pager", "dba"}},
	} {
		t.Run(name, func(t *testing.T) {
			res, err := s.Routing(context.Background(), "alpha", c.q)
			if err != nil {
				t.Fatal(err)
			}
			var got []string
			for _, m := range res.Explain.Matches {
				got = append(got, m.Receiver)
			}
			if strings.Join(got, ",") != strings.Join(c.want, ",") {
				t.Fatalf("receivers %v, want %v: %+v", got, c.want, res.Explain.Matches)
			}
			if res.Explain.Labels["cluster"] != "eks-alpha" {
				t.Fatalf("the cluster label is matched too: %v", res.Explain.Labels)
			}
		})
	}
	res, _ := s.Routing(context.Background(), "alpha", Query{AlertName: "X", Labels: map[string]string{"team": "db"}})
	if m := res.Explain.Matches[0]; len(m.MuteTimeIntervals) != 1 || m.MuteTimeIntervals[0] != "nights" {
		t.Fatalf("a mute interval is named: %+v", m)
	}
}

// A route that names no group_by takes its parent's, as Alertmanager does; one that names its own keeps it.
func TestRouting_ExplainInheritsGroupByFromTheParent(t *testing.T) {
	s := fakeStatus(t, routingConfig)
	res, err := s.Routing(context.Background(), "alpha", Query{AlertName: "X", Labels: map[string]string{"severity": "critical"}})
	if err != nil {
		t.Fatal(err)
	}
	m := res.Explain.Matches[0]
	if m.Receiver != "pager" || strings.Join(m.GroupBy, ",") != "alertname,cluster" {
		t.Fatalf("pager inherits the root's group_by: %+v", m)
	}
	res, err = s.Routing(context.Background(), "alpha", Query{AlertName: "X", Labels: map[string]string{"team": "db", "namespace": "prod-shop"}})
	if err != nil {
		t.Fatal(err)
	}
	if m := res.Explain.Matches[0]; m.Receiver != "dba-prod" || strings.Join(m.GroupBy, ",") != "alertname,cluster" {
		t.Fatalf("a route two levels down inherits the root's group_by: %+v", m)
	}
	all := strings.Replace(routingConfig, "group_by: [alertname, cluster]", "group_by: ['...']", 1)
	res, err = fakeStatus(t, all).Routing(context.Background(), "alpha", Query{AlertName: "X", Labels: map[string]string{"severity": "critical"}})
	if err != nil {
		t.Fatal(err)
	}
	if m := res.Explain.Matches[0]; strings.Join(m.GroupBy, ",") != "..." {
		t.Fatalf("the all-labels group_by is inherited as written: %+v", m)
	}
	own := strings.Replace(routingConfig, "      receiver: pager\n", "      receiver: pager\n      group_by: [namespace]\n", 1)
	res, err = fakeStatus(t, own).Routing(context.Background(), "alpha", Query{AlertName: "X", Labels: map[string]string{"severity": "critical"}})
	if err != nil {
		t.Fatal(err)
	}
	if m := res.Explain.Matches[0]; strings.Join(m.GroupBy, ",") != "namespace" {
		t.Fatalf("a route's own group_by stays: %+v", m)
	}
}

func TestRoutingServed(t *testing.T) {
	if !fakeStatus(t, routingConfig).RoutingServed() {
		t.Fatal("a store with a status configuration serves routing")
	}
	if fakeStatus(t, "").RoutingServed() {
		t.Fatal("a status with no configuration does not")
	}
	if (*Store)(nil).RoutingServed() {
		t.Fatal("no store does not")
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNotFound) }))
	defer srv.Close()
	s, err := New(Config{Enabled: true, URL: srv.URL, ClusterLabel: "cluster", Clusters: map[string]string{"a": "x"},
		MaxAlerts: 100, Timeout: time.Second, PerUserPerMinute: 30})
	if err != nil {
		t.Fatal(err)
	}
	if s.RoutingServed() {
		t.Fatal("a store answering 404 does not")
	}
	srv.Close()
	if s.RoutingServed() { // the answer stands a minute: closed server, no new probe
		t.Fatal("the cached answer")
	}
}

func TestRoutingServed_AReaderDuringAProbeDoesNotWaitForIt(t *testing.T) {
	release := make(chan struct{})
	started := make(chan struct{}, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started <- struct{}{}
		<-release
		w.WriteHeader(http.StatusNotFound)
	}))
	defer srv.Close()
	s, err := New(Config{Enabled: true, URL: srv.URL, ClusterLabel: "cluster", Clusters: map[string]string{"a": "x"},
		MaxAlerts: 100, Timeout: time.Second, PerUserPerMinute: 30})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan bool, 1)
	go func() { done <- s.RoutingServed() }()
	<-started
	second := make(chan bool, 1)
	go func() { second <- s.RoutingServed() }()
	select {
	case got := <-second:
		if got {
			t.Fatal("no answer yet reads as not served")
		}
	case <-time.After(time.Second):
		t.Fatal("a reader waited for the probe that was running")
	}
	close(release)
	if <-done {
		t.Fatal("a store answering 404 does not serve routing")
	}
}

func TestRouting_RefusesWhatItIsNotAsked(t *testing.T) {
	s := fakeStatus(t, routingConfig)
	if _, err := s.Routing(context.Background(), "nope", Query{}); err != ErrNotConfigured {
		t.Fatalf("unknown cluster: %v", err)
	}
	if _, err := s.Routing(context.Background(), "alpha", Query{State: "firing"}); err == nil {
		t.Fatal("routing takes no state")
	}
	if _, err := fakeStatus(t, "global: {}").Routing(context.Background(), "alpha", Query{}); err == nil || strings.Contains(err.Error(), "global") {
		t.Fatalf("no route: %v", err)
	}
}

func TestRouting_ADeepTreeIsCut(t *testing.T) {
	var b strings.Builder
	b.WriteString("route:\n  receiver: r\n  routes:\n")
	for i := 0; i < 600; i++ {
		b.WriteString("    - matchers: ['a=\"b\"']\n")
	}
	res, err := fakeStatus(t, b.String()).Routing(context.Background(), "alpha", Query{})
	if err != nil {
		t.Fatal(err)
	}
	if !res.Truncated || res.Nodes != maxRouteNodes {
		t.Fatalf("nodes %d truncated %v", res.Nodes, res.Truncated)
	}
}

func TestParseMatcher(t *testing.T) {
	for text, want := range map[string]string{
		`severity="critical"`: `severity="critical"`,
		`a=~b.*`:              `a=~"b.*"`,
		`{x!="y z"}`:          `x!="y z"`,
		`n !~ "q"`:            `n!~"q"`,
	} {
		p := parseMatcher(text)
		if !p.ok || p.String() != want {
			t.Errorf("%q: %q ok %v, want %q", text, p.String(), p.ok, want)
		}
	}
	for _, bad := range []string{"", "novalue", "=x", `a=~"("`} {
		if parseMatcher(bad).ok {
			t.Errorf("%q should not parse", bad)
		}
	}
}
