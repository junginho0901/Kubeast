package alerts

import (
	"context"
	"encoding/json"
	"errors"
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
		if r.URL.Path == "/api/v2/alerts" || r.URL.Path == "/api/v2/silences" {
			_, _ = w.Write([]byte("[]"))
			return
		}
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

// a status that answers with no configuration is its own error: the API is served, it gives none
func TestRouting_AStatusWithNoConfigurationIsErrNoConfig(t *testing.T) {
	s := fakeStatus(t, "  ")
	_, err := s.Routing(context.Background(), "alpha", Query{})
	if !errors.Is(err, ErrNoConfig) || errors.Is(err, ErrNotServed) {
		t.Fatalf("%v", err)
	}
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
		`"foo.bar"="x"`:       `foo.bar="x"`,
		`{"a=b" =~ "x.*"}`:    `a=b=~"x.*"`,
	} {
		p := parseMatcher(text)
		if !p.ok || p.String() != want {
			t.Errorf("%q: %q ok %v, want %q", text, p.String(), p.ok, want)
		}
	}
	for _, bad := range []string{"", "novalue", "=x", `a=~"("`, `"a="x"`, `"a" b="x"`} {
		if parseMatcher(bad).ok {
			t.Errorf("%q should not parse", bad)
		}
	}
}

// Alertmanager's status gives the configuration rewritten: a route's `group_by: []` is dropped, so a route that shows
// no group_by under one that groups is not told apart from one that inherits it. The explain says it is not certain.
const rewrittenGroupByConfig = `
route:
  receiver: root
  group_by:
  - alertname
  continue: false
  routes:
  - receiver: child-empty
    matchers:
    - team="x"
    continue: false
    routes:
    - receiver: grandchild
      matchers:
      - sev="w"
      continue: false
  - receiver: child-all
    group_by:
    - '...'
    matchers:
    - team="y"
    continue: false
  group_wait: 3s
receivers:
- name: root
- name: child-empty
- name: grandchild
- name: child-all
`

func TestRouting_AGroupByTheRewrittenConfigurationDroppedIsNotAssertedOnARouteBelowAGroupingOne(t *testing.T) {
	s := fakeStatus(t, rewrittenGroupByConfig)
	explain := func(labels map[string]string) *RoutingExplain {
		res, err := s.Routing(context.Background(), "alpha", Query{AlertName: "X", Labels: labels})
		if err != nil {
			t.Fatal(err)
		}
		return res.Explain
	}
	for name, c := range map[string]struct {
		labels  map[string]string
		unknown bool
	}{
		"root":       {nil, false},
		"child":      {map[string]string{"team": "x"}, true},
		"grandchild": {map[string]string{"team": "x", "sev": "w"}, true},
		"own":        {map[string]string{"team": "y"}, false},
	} {
		t.Run(name, func(t *testing.T) {
			ex := explain(c.labels)
			if len(ex.Matches) != 1 || ex.Matches[0].GroupByUnknown != c.unknown {
				t.Fatalf("group_by_unknown should be %v: %+v", c.unknown, ex.Matches)
			}
			noted := false
			for _, n := range ex.Notes {
				noted = noted || strings.Contains(n, "group_by of a route taken is not certain")
			}
			if noted != c.unknown {
				t.Fatalf("the note should be %v: %v", c.unknown, ex.Notes)
			}
		})
	}
}

// The tree and the explain carry the same verdict, and a store that gives the configuration as written (an explicit
// `group_by: []`) says "one group" for certain in both.
func TestRouting_TheTreeAndTheExplainAgreeOnGroupByUnknown(t *testing.T) {
	for name, c := range map[string]struct {
		config  string
		labels  map[string]string
		unknown bool
		groupBy string
	}{
		"rewritten":   {rewrittenGroupByConfig, map[string]string{"team": "x"}, true, "alertname"},
		"explicit-[]": {"route:\n  receiver: r\n  group_by: [alertname]\n  routes:\n  - receiver: c\n    group_by: []\n    matchers: ['team=\"x\"']\nreceivers:\n- name: r\n- name: c\n", map[string]string{"team": "x"}, false, ""},
		"root-none":   {"route:\n  receiver: r\n  routes:\n  - receiver: c\n    matchers: ['team=\"x\"']\nreceivers:\n- name: r\n- name: c\n", map[string]string{"team": "x"}, false, ""},
	} {
		t.Run(name, func(t *testing.T) {
			res, err := fakeStatus(t, c.config).Routing(context.Background(), "alpha", Query{AlertName: "X", Labels: c.labels})
			if err != nil {
				t.Fatal(err)
			}
			if got := res.Explain.Matches[0].GroupByUnknown; got != c.unknown {
				t.Fatalf("explain group_by_unknown = %v, want %v", got, c.unknown)
			}
			if got := res.Route.Routes[0].GroupByUnknown; got != c.unknown {
				t.Fatalf("tree group_by_unknown = %v, want %v", got, c.unknown)
			}
			if res.Route.GroupByUnknown {
				t.Fatalf("the root is never unknown")
			}
			// the tree and the explain give the grouping the route works with, and an empty one stays in the JSON
			if got, want := strings.Join(res.Route.Routes[0].GroupBy, ","), c.groupBy; got != want || got != strings.Join(res.Explain.Matches[0].GroupBy, ",") {
				t.Fatalf("tree group_by %q, explain %q, want %q", got, strings.Join(res.Explain.Matches[0].GroupBy, ","), want)
			}
			b, _ := json.Marshal(res)
			if c.groupBy == "" && !strings.Contains(string(b), `"group_by":[]`) {
				t.Fatalf("an empty group_by is kept in the answer: %s", b)
			}
		})
	}
}
