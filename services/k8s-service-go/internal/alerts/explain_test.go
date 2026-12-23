package alerts

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"gopkg.in/yaml.v3"
)

// fakeExplainAM is an alert store that answers the three reads of an explain and counts them.
type fakeExplainAM struct {
	mu       sync.Mutex
	status   string
	alerts   []map[string]interface{}
	silences []map[string]interface{}
	hits     map[string]int
	filters  [][]string
	delay    time.Duration
	clock    time.Time
}

func newFakeAM(t *testing.T, clusters map[string]string, status string) (*Store, *fakeExplainAM) {
	t.Helper()
	f := &fakeExplainAM{status: status, hits: map[string]int{}, clock: time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		f.hits[r.URL.Path]++
		if r.URL.Path == "/api/v2/alerts" {
			f.filters = append(f.filters, r.URL.Query()["filter"])
		}
		delay, status, alerts, silences := f.delay, f.status, f.alerts, f.silences
		f.mu.Unlock()
		time.Sleep(delay)
		var out interface{}
		switch r.URL.Path {
		case "/api/v2/status":
			out = map[string]interface{}{"config": map[string]string{"original": status}}
		case "/api/v2/alerts":
			out = alerts
		case "/api/v2/silences":
			out = silences
		default:
			w.WriteHeader(http.StatusNotFound)
			return
		}
		b, _ := json.Marshal(out)
		_, _ = w.Write(b)
	}))
	t.Cleanup(srv.Close)
	s, err := New(Config{Enabled: true, URL: srv.URL, ClusterLabel: "cluster", Clusters: clusters,
		MaxAlerts: 100, Timeout: 5 * time.Second, PerUserPerMinute: 300})
	if err != nil {
		t.Fatal(err)
	}
	s.now = func() time.Time { f.mu.Lock(); defer f.mu.Unlock(); return f.clock }
	return s, f
}

func (f *fakeExplainAM) advance(d time.Duration) {
	f.mu.Lock()
	f.clock = f.clock.Add(d)
	f.mu.Unlock()
}
func (f *fakeExplainAM) count(path string) int { f.mu.Lock(); defer f.mu.Unlock(); return f.hits[path] }

func firing(fp string, labels map[string]string) map[string]interface{} {
	return map[string]interface{}{"fingerprint": fp, "labels": labels, "annotations": map[string]string{}, "receivers": []map[string]string{{"name": "default"}},
		"status": map[string]interface{}{"state": "active", "silencedBy": []string{}, "inhibitedBy": []string{}}}
}

func silenceJSON(id, state string, ends time.Time, ms ...map[string]interface{}) map[string]interface{} {
	return map[string]interface{}{"id": id, "status": map[string]string{"state": state}, "matchers": ms, "createdBy": "someone", "comment": "why",
		"startsAt": ends.Add(-time.Hour), "endsAt": ends}
}

func sm(name, value string, regex bool) map[string]interface{} {
	return map[string]interface{}{"name": name, "value": value, "isRegex": regex, "isEqual": true}
}

var alpha = map[string]string{"alpha": "eks-alpha"}

func explainOf(t *testing.T, s *Store, q Query) *RoutingExplain {
	t.Helper()
	res, err := s.Routing(context.Background(), "alpha", q)
	if err != nil {
		t.Fatal(err)
	}
	if res.Explain == nil {
		t.Fatal("no explain")
	}
	return res.Explain
}

func TestExplain_GroupByAndTimingsAreInherited(t *testing.T) {
	s, _ := newFakeAM(t, alpha, routingConfig)
	ex := explainOf(t, s, Query{AlertName: "X", Labels: map[string]string{"severity": "critical"}})
	m := ex.Matches[0]
	if m.Receiver != "pager" || strings.Join(m.GroupBy, ",") != "alertname,cluster" {
		t.Fatalf("group_by is the parent's: %+v", m)
	}
	if m.GroupWait != "30s" || m.GroupInterval != "5m" || m.RepeatInterval != "4h" || len(m.TimingDefaults) != 3 {
		t.Fatalf("no route sets the timings, so the defaults, said to be: %+v", m)
	}
}

func TestExplain_ATimingTheChildSetsWinsOverTheParents(t *testing.T) {
	cfg := `
route:
  receiver: r
  group_wait: 1m
  routes:
    - matchers: ['a="b"']
      repeat_interval: 1h
receivers:
  - name: r
`
	s, _ := newFakeAM(t, alpha, cfg)
	ex := explainOf(t, s, Query{AlertName: "X", Labels: map[string]string{"a": "b"}})
	m := ex.Matches[0]
	if m.GroupWait != "1m" || m.GroupInterval != "5m" || m.RepeatInterval != "1h" || strings.Join(m.TimingDefaults, ",") != "group_interval" {
		t.Fatalf("%+v", m)
	}
}

const inhibitConfig = `
route:
  receiver: r
receivers:
  - name: r
inhibit_rules:
  - name: crit-over-warn
    source_matchers: ['severity="critical"']
    target_matchers: ['severity="warning"']
    equal: [service]
`

func TestExplain_InhibitEqualLabelMissingOnBothSidesIsEqual(t *testing.T) {
	s, f := newFakeAM(t, alpha, inhibitConfig)
	f.alerts = []map[string]interface{}{firing("fp1", map[string]string{"alertname": "Big", "severity": "critical", "cluster": "eks-alpha"})}
	// service is not given: it is compared as absent, as the source alert has none either
	ex := explainOf(t, s, Query{AlertName: "Small", Labels: map[string]string{"severity": "warning"}})
	if len(ex.Inhibit) != 1 || !ex.Inhibit[0].Predicted || ex.Inhibit[0].Name != "crit-over-warn" || ex.Inhibit[0].SourceAlerts[0].Alertname != "Big" || ex.Inhibit[0].SourceAlerts[0].State != StateFiring {
		t.Fatalf("%+v", ex.Inhibit)
	}
}

func TestExplain_InhibitEqualLabelValuesDiffer(t *testing.T) {
	s, f := newFakeAM(t, alpha, inhibitConfig)
	f.alerts = []map[string]interface{}{firing("fp1", map[string]string{"alertname": "Big", "severity": "critical", "service": "a", "cluster": "eks-alpha"})}
	ex := explainOf(t, s, Query{AlertName: "Small", Labels: map[string]string{"severity": "warning", "service": "b"}})
	if len(ex.Inhibit) != 1 || ex.Inhibit[0].Predicted || ex.Inhibit[0].SourceCount != 0 {
		t.Fatalf("%+v", ex.Inhibit)
	}
}

func TestExplain_NoAlertInhibitsItselfOrOneLikeIt(t *testing.T) {
	cfg := `
route:
  receiver: r
receivers:
  - name: r
inhibit_rules:
  - source_matchers: ['alertname=~"X|Y"']
    target_matchers: ['alertname=~"X|Y"']
`
	s, f := newFakeAM(t, alpha, cfg)
	f.alerts = []map[string]interface{}{firing("fp1", map[string]string{"alertname": "X", "cluster": "eks-alpha"}), firing("fp2", map[string]string{"alertname": "Y", "cluster": "eks-alpha"})}
	ex := explainOf(t, s, Query{AlertName: "X"})
	if len(ex.Inhibit) != 1 || ex.Inhibit[0].Predicted || !strings.Contains(ex.Inhibit[0].Note, "both sides") {
		t.Fatalf("an alert that meets both sides is not inhibited by one that does too: %+v", ex.Inhibit)
	}
}

func TestExplain_RuleListedWhenNoSourceFires(t *testing.T) {
	s, _ := newFakeAM(t, alpha, inhibitConfig)
	ex := explainOf(t, s, Query{AlertName: "Small", Labels: map[string]string{"severity": "warning"}})
	if len(ex.Inhibit) != 1 || ex.Inhibit[0].Predicted || !strings.Contains(ex.Inhibit[0].Note, "no source alert") {
		t.Fatalf("%+v", ex.Inhibit)
	}
	if ex2 := explainOf(t, s, Query{AlertName: "Small", Labels: map[string]string{"severity": "info"}}); len(ex2.Inhibit) != 0 {
		t.Fatalf("a rule whose target the labels do not meet is not listed: %+v", ex2.Inhibit)
	}
}

func TestExplain_OldNotationReadsAsTheNewOne(t *testing.T) {
	old := `
route:
  receiver: r
receivers:
  - name: r
inhibit_rules:
  - source_match:
      severity: critical
    target_match_re:
      severity: "warn.*"
    equal: [service]
`
	run := func(cfg string) InhibitHit {
		s, f := newFakeAM(t, alpha, cfg)
		f.alerts = []map[string]interface{}{firing("fp1", map[string]string{"alertname": "Big", "severity": "critical", "cluster": "eks-alpha"})}
		ex := explainOf(t, s, Query{AlertName: "Small", Labels: map[string]string{"severity": "warning", "service": ""}})
		if len(ex.Inhibit) != 1 {
			t.Fatalf("%+v", ex.Inhibit)
		}
		return ex.Inhibit[0]
	}
	a, b := run(old), run(inhibitConfig)
	if !a.Predicted || a.Predicted != b.Predicted || a.SourceCount != b.SourceCount {
		t.Fatalf("old %+v new %+v", a, b)
	}
	if a.Name != "#1" || strings.Join(a.Target, ",") != `severity=~"warn.*"` {
		t.Fatalf("a rule with no name is named by its place: %+v", a.InhibitRule)
	}
}

func TestExplain_ASharedStoreReadsNoOtherClustersAlerts(t *testing.T) {
	s, f := newFakeAM(t, map[string]string{"alpha": "eks-alpha", "beta": "eks-beta"}, inhibitConfig)
	f.alerts = []map[string]interface{}{firing("other", map[string]string{"alertname": "Big", "severity": "critical", "cluster": "eks-beta"})}
	ex := explainOf(t, s, Query{AlertName: "Small", Labels: map[string]string{"severity": "warning"}})
	if ex.InhibitNote == "" || !strings.Contains(ex.InhibitNote, "cluster") {
		t.Fatalf("a rule whose equal labels leave the cluster out says so: %q", ex.InhibitNote)
	}
	if ex.Inhibit[0].Predicted {
		t.Fatal("another cluster's alert was counted")
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.filters) != 1 || len(f.filters[0]) != 1 || f.filters[0][0] != `cluster="eks-alpha"` {
		t.Fatalf("the alerts were asked with %v", f.filters)
	}
}

func TestExplain_SilencesThatCoverTheLabels(t *testing.T) {
	s, f := newFakeAM(t, alpha, routingConfig)
	now := f.clock
	f.silences = []map[string]interface{}{
		silenceJSON("active", "active", now.Add(time.Hour), sm("alertname", "Fo+", true), sm("cluster", "eks-alpha", false)),
		silenceJSON("pending", "pending", now.Add(2*time.Hour), sm("alertname", "Foo", false)),
		silenceJSON("expired", "expired", now.Add(-time.Minute), sm("alertname", "Foo", false)),
		silenceJSON("other-alert", "active", now.Add(time.Hour), sm("alertname", "Bar", false)),
		silenceJSON("other-cluster", "active", now.Add(time.Hour), sm("alertname", "Foo", false), sm("cluster", "eks-beta", false)),
	}
	ex := explainOf(t, s, Query{AlertName: "Foo"})
	var ids []string
	for _, sl := range ex.Silences {
		ids = append(ids, sl.ID+":"+sl.State)
	}
	if strings.Join(ids, ",") != "active:active,pending:pending" {
		t.Fatalf("%v", ids)
	}
	if ex.Silences[0].Scope != ScopeCluster || ex.Silences[0].Comment != "why" || ex.Silences[0].CreatedBy != "someone" {
		t.Fatalf("%+v", ex.Silences[0])
	}
}

func TestExplain_ASilenceThatReadsALabelNotGivenSaysSo(t *testing.T) {
	s, f := newFakeAM(t, alpha, routingConfig)
	f.silences = []map[string]interface{}{silenceJSON("s", "active", f.clock.Add(time.Hour), sm("alertname", "Foo", false), sm("team", "db", false))}
	ex := explainOf(t, s, Query{AlertName: "Foo"})
	if len(ex.Silences) != 1 || strings.Join(ex.Silences[0].DependsOnLabelsNotGiven, ",") != "team" {
		t.Fatalf("%+v", ex.Silences)
	}
	ex = explainOf(t, s, Query{AlertName: "Foo", Labels: map[string]string{"team": "web"}})
	if len(ex.Silences) != 0 {
		t.Fatalf("a label given that the silence does not match: %+v", ex.Silences)
	}
}

func TestExplain_TheStoresDecisionStandsAndADifferenceIsSaid(t *testing.T) {
	s, f := newFakeAM(t, alpha, routingConfig)
	held := firing("fp-held", map[string]string{"alertname": "Foo", "cluster": "eks-alpha"})
	held["status"] = map[string]interface{}{"state": "suppressed", "silencedBy": []string{}, "inhibitedBy": []string{"fp-src"}}
	f.alerts = []map[string]interface{}{held, firing("fp-src", map[string]string{"alertname": "Source", "cluster": "eks-alpha"})}
	ex := explainOf(t, s, Query{AlertName: "Foo"})
	if len(ex.Store) != 1 || ex.Store[0].State != StateInhibited || len(ex.Store[0].InhibitedBy) != 1 || ex.Store[0].InhibitedBy[0].Alertname != "Source" {
		t.Fatalf("the store's fingerprint is named by the alert it is: %+v", ex.Store)
	}
	found := false
	for _, n := range ex.Notes {
		found = found || strings.Contains(n, "holds an alert with these labels as inhibited") && strings.Contains(n, "store's decision stands")
	}
	if !found {
		t.Fatalf("no note of the difference: %v", ex.Notes)
	}
}

func TestExplain_NoAlertInTheStoreIsSaid(t *testing.T) {
	s, _ := newFakeAM(t, alpha, routingConfig)
	ex := explainOf(t, s, Query{AlertName: "Foo"})
	if len(ex.Store) != 0 {
		t.Fatal(ex.Store)
	}
	found := false
	for _, n := range ex.Notes {
		found = found || strings.HasPrefix(n, "No alert with these labels is in the store")
	}
	if !found {
		t.Fatalf("%v", ex.Notes)
	}
}

func TestRouting_TheConfigurationIsReadOnceInThirtySecondsAndTheRestIsNot(t *testing.T) {
	s, f := newFakeAM(t, alpha, routingConfig)
	q := Query{AlertName: "Foo"}
	first := explainOf(t, s, q)
	second := explainOf(t, s, q)
	if f.count("/api/v2/status") != 1 || f.count("/api/v2/silences") != 2 || f.count("/api/v2/alerts") != 2 {
		t.Fatalf("status %d silences %d alerts %d", f.count("/api/v2/status"), f.count("/api/v2/silences"), f.count("/api/v2/alerts"))
	}
	if first.ConfigHash == "" || first.ConfigHash != second.ConfigHash || len(first.ConfigHash) != 12 || !first.ReadAt.Equal(second.ReadAt) {
		t.Fatalf("hash %q %q read_at %v %v", first.ConfigHash, second.ConfigHash, first.ReadAt, second.ReadAt)
	}
	f.advance(29 * time.Second)
	_ = explainOf(t, s, q)
	if f.count("/api/v2/status") != 1 {
		t.Fatal("29 seconds is inside the cache")
	}
	f.advance(2 * time.Second)
	third := explainOf(t, s, q)
	if f.count("/api/v2/status") != 2 || !third.ReadAt.After(first.ReadAt) {
		t.Fatalf("status %d read_at %v", f.count("/api/v2/status"), third.ReadAt)
	}
}

func TestRouting_AskersAtOnceMakeOneRead(t *testing.T) {
	s, f := newFakeAM(t, alpha, routingConfig)
	f.delay = 100 * time.Millisecond
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := s.Routing(context.Background(), "alpha", Query{}); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if n := f.count("/api/v2/status"); n != 1 {
		t.Fatalf("%d reads of the status", n)
	}
}

func TestRouting_AFailedReadIsNotKept(t *testing.T) {
	s, f := newFakeAM(t, alpha, "")
	if _, err := s.Routing(context.Background(), "alpha", Query{}); err == nil {
		t.Fatal("a status with no configuration")
	}
	f.mu.Lock()
	f.status = routingConfig
	f.mu.Unlock()
	if _, err := s.Routing(context.Background(), "alpha", Query{}); err != nil {
		t.Fatalf("the next ask reads again: %v", err)
	}
}

// plant puts a different marker in every string value of v and lists them.
func plant(v interface{}, markers *[]string) interface{} {
	switch x := v.(type) {
	case string:
		m := fmt.Sprintf("ZQPLANT%03dZQ", len(*markers))
		*markers = append(*markers, m)
		return m
	case []interface{}:
		out := make([]interface{}, len(x))
		for i := range x {
			out[i] = plant(x[i], markers)
		}
		return out
	case map[string]interface{}:
		out := map[string]interface{}{}
		for k, e := range x {
			out[k] = plant(e, markers)
		}
		return out
	}
	return v
}

// TestRouting_NoPlantedValueLeaves puts a different marker in every string of the configuration that is not a route
// or a name — the global section, every setting of every integration, the HTTP and file settings, the templates, the
// Grafana receivers' settings and secure settings — and asks for the answers: none of them may hold a marker.
func TestRouting_NoPlantedValueLeaves(t *testing.T) {
	var markers []string
	integration := func(fields ...string) map[string]interface{} {
		m := map[string]interface{}{}
		for _, f := range fields {
			m[f] = "x"
		}
		m["http_config"] = map[string]interface{}{
			"authorization": map[string]interface{}{"type": "x", "credentials": "x", "credentials_file": "x"},
			"basic_auth":    map[string]interface{}{"username": "x", "password": "x", "password_file": "x"},
			"oauth2":        map[string]interface{}{"client_id": "x", "client_secret": "x", "client_secret_file": "x", "token_url": "x"},
			"proxy_url":     "x", "bearer_token": "x", "bearer_token_file": "x",
			"tls_config": map[string]interface{}{"ca_file": "x", "cert_file": "x", "key_file": "x", "server_name": "x"},
		}
		return m
	}
	global := plant(map[string]interface{}{"slack_api_url": "x", "slack_api_url_file": "x", "smtp_auth_password": "x", "smtp_auth_password_file": "x",
		"smtp_auth_secret": "x", "smtp_auth_username": "x", "smtp_smarthost": "x", "opsgenie_api_key": "x", "opsgenie_api_key_file": "x",
		"pagerduty_url": "x", "victorops_api_key": "x", "telegram_bot_token": "x", "http_config": integration()["http_config"]}, &markers)
	var receivers []interface{}
	for i, kind := range []string{"slack", "pagerduty", "webhook", "email", "opsgenie", "victorops", "telegram", "wechat", "pushover", "sns", "discord", "webex", "msteams"} {
		rc := plant(map[string]interface{}{kind + "_configs": []interface{}{integration("api_url", "api_url_file", "url", "url_file", "routing_key", "service_key", "token",
			"user_key", "api_key", "api_key_file", "channel", "to", "auth_password", "auth_secret", "bot_token", "bot_token_file", "app_token", "app_token_file", "text", "title")}}, &markers).(map[string]interface{})
		rc["name"] = fmt.Sprintf("recv-%d", i)
		receivers = append(receivers, rc)
	}
	grafana := plant(map[string]interface{}{"grafana_managed_receiver_configs": []interface{}{map[string]interface{}{
		"uid": "x", "name": "x", "disableResolveMessage": false,
		"settings":       map[string]interface{}{"url": "x", "recipient": "x", "nested": map[string]interface{}{"deep": "x"}, "list": []interface{}{"x", "x"}},
		"secureSettings": map[string]interface{}{"token": "x", "password": "x"}}}}, &markers).(map[string]interface{})
	grafana["name"] = "grafana-recv"
	grafana["grafana_managed_receiver_configs"].([]interface{})[0].(map[string]interface{})["type"] = "slack"
	receivers = append(receivers, grafana)
	// a key name is the one thing of an integration that is output: as a kind
	receivers = append(receivers, map[string]interface{}{"name": "odd", "plantedkind_configs": []interface{}{map[string]interface{}{"url": plant("x", &markers)}}})
	cfg := map[string]interface{}{
		"global": global,
		"route": map[string]interface{}{"receiver": "recv-0", "routes": []interface{}{
			map[string]interface{}{"matchers": []interface{}{`team="a"`}, "receiver": "recv-1"}}},
		"receivers": receivers,
		"templates": plant([]interface{}{"x", "x"}, &markers),
		"time_intervals": []interface{}{map[string]interface{}{"name": "nights", "time_intervals": plant([]interface{}{map[string]interface{}{
			"times": []interface{}{map[string]interface{}{"start_time": "x", "end_time": "x"}}, "location": "x", "weekdays": []interface{}{"x"}}}, &markers)}},
		"mute_time_intervals": []interface{}{map[string]interface{}{"name": "weekends", "time_intervals": plant([]interface{}{map[string]interface{}{"location": "x"}}, &markers)}},
		"inhibit_rules": []interface{}{map[string]interface{}{"source_matchers": []interface{}{`severity="critical"`},
			"target_matchers": []interface{}{`severity="warning"`}, "equal": []interface{}{"service"}}},
	}
	raw, err := yaml.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if len(markers) < 150 {
		t.Fatalf("only %d markers planted", len(markers))
	}
	s, f := newFakeAM(t, alpha, string(raw))
	f.alerts = []map[string]interface{}{firing("fp1", map[string]string{"alertname": "A", "team": "a", "severity": "critical", "cluster": "eks-alpha"})}
	f.silences = []map[string]interface{}{silenceJSON("s", "active", f.clock.Add(time.Hour), sm("team", "a", false))}
	var answers []string
	for _, q := range []Query{{}, {AlertName: "A", Labels: map[string]string{"team": "a", "severity": "warning"}}, {AlertName: "B"}} {
		res, err := s.Routing(context.Background(), "alpha", q)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := json.Marshal(res)
		answers = append(answers, string(b))
	}
	// a status that cannot be read, with the markers inside it: the error says no part of it
	for _, broken := range []string{"route: [\n" + strings.Join(markers[:20], " : ") + "\n", "route:\n  receiver: " + markers[0] + "\n  routes: {" + markers[1] + "}\n"} {
		bs, bf := newFakeAM(t, alpha, broken)
		_ = bf
		if _, err := bs.Routing(context.Background(), "alpha", Query{AlertName: "A"}); err != nil {
			answers = append(answers, err.Error())
		}
	}
	all := strings.Join(answers, "\n")
	for _, m := range markers {
		if strings.Contains(all, m) {
			t.Fatalf("the answer holds the planted value %s", m)
		}
	}
	if !strings.Contains(all, "plantedkind") || !strings.Contains(all, "recv-3") || !strings.Contains(all, "grafana-recv") {
		t.Fatal("receiver names and kinds are the answer")
	}
}
