package alerts

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func inState(a map[string]interface{}, state string, silencedBy, inhibitedBy []string) map[string]interface{} {
	a["status"] = map[string]interface{}{"state": state, "silencedBy": silencedBy, "inhibitedBy": inhibitedBy}
	return a
}

func hasNote(ex *RoutingExplain, part string) bool {
	for _, n := range ex.Notes {
		if strings.Contains(n, part) {
			return true
		}
	}
	return false
}

// every label of the alert given, the alert has no service: the rule's equal label is absent on both sides, the
// source inhibits, and the store's own decision and the reading say the same thing
func TestExplain_AnEqualLabelTheAlertDoesNotHaveIsComparedAsAbsent(t *testing.T) {
	s, f := newFakeAM(t, alpha, inhibitConfig)
	small := inState(firing("fp2", map[string]string{"alertname": "Small", "severity": "warning", "cluster": "eks-alpha"}), "suppressed", []string{}, []string{"fp1"})
	f.alerts = []map[string]interface{}{firing("fp1", map[string]string{"alertname": "Big", "severity": "critical", "cluster": "eks-alpha"}), small}
	ex := explainOf(t, s, Query{AlertName: "Small", Labels: map[string]string{"severity": "warning"}})
	h := ex.Inhibit[0]
	if !h.Predicted || len(h.SourceAlerts) != 1 || strings.Join(h.EqualLabelsNotGiven, ",") != "service" || !strings.Contains(h.Note, "compared as absent: service") {
		t.Fatalf("%+v", h)
	}
	if hasNote(ex, "configuration reading finds no source alert") || hasNote(ex, "only with the equal labels not given left out") {
		t.Fatalf("the store and the reading disagree in one answer: %v", ex.Notes)
	}
}

func TestExplain_TheRulesThatWouldInhibitComeFirst(t *testing.T) {
	cfg := `
route:
  receiver: r
receivers:
  - name: r
inhibit_rules:
  - source_matchers: ['severity="page"']
    target_matchers: ['severity="warning"']
    equal: [namespace]
  - source_matchers: ['severity="critical"']
    target_matchers: ['severity="warning"']
    equal: [namespace]
`
	s, f := newFakeAM(t, alpha, cfg)
	f.alerts = []map[string]interface{}{firing("fp1", map[string]string{"alertname": "Big", "severity": "critical", "namespace": "pay", "cluster": "eks-alpha"})}
	ex := explainOf(t, s, Query{AlertName: "Small", Labels: map[string]string{"severity": "warning", "namespace": "pay"}})
	if len(ex.Inhibit) != 2 || !ex.Inhibit[0].Predicted || ex.Inhibit[1].Predicted {
		t.Fatalf("%+v", ex.Inhibit)
	}
}

func TestExplain_ARuleWithASourceOnlyWithoutTheLabelsNotGivenComesBeforeOneWithNone(t *testing.T) {
	cfg := `
route:
  receiver: r
receivers:
  - name: r
inhibit_rules:
  - source_matchers: ['severity="page"']
    target_matchers: ['severity="warning"']
    equal: [namespace]
  - source_matchers: ['severity="critical"']
    target_matchers: ['severity="warning"']
    equal: [namespace]
`
	s, f := newFakeAM(t, alpha, cfg)
	f.alerts = []map[string]interface{}{firing("fp1", map[string]string{"alertname": "Big", "severity": "critical", "namespace": "pay", "cluster": "eks-alpha"})}
	ex := explainOf(t, s, Query{AlertName: "Small", Labels: map[string]string{"severity": "warning"}})
	if len(ex.Inhibit) != 2 || ex.Inhibit[0].Predicted || ex.Inhibit[1].Predicted || !strings.Contains(ex.Inhibit[0].Note, "match if namespace is left out") {
		t.Fatalf("%+v", ex.Inhibit)
	}
}

func TestExplain_ASilencedOrInhibitedSourceStillInhibits(t *testing.T) {
	for name, a := range map[string]map[string]interface{}{
		"silenced":  inState(firing("fp1", map[string]string{"alertname": "Big", "severity": "critical", "cluster": "eks-alpha"}), "suppressed", []string{"s1"}, []string{}),
		"inhibited": inState(firing("fp1", map[string]string{"alertname": "Big", "severity": "critical", "cluster": "eks-alpha"}), "suppressed", []string{}, []string{"fp0"}),
	} {
		t.Run(name, func(t *testing.T) {
			s, f := newFakeAM(t, alpha, inhibitConfig)
			f.alerts = []map[string]interface{}{a}
			ex := explainOf(t, s, Query{AlertName: "Small", Labels: map[string]string{"severity": "warning", "service": ""}})
			if len(ex.Inhibit) != 1 || !ex.Inhibit[0].Predicted || ex.Inhibit[0].SourceAlerts[0].State != name {
				t.Fatalf("%+v", ex.Inhibit)
			}
		})
	}
}

func TestExplain_ARuleWithNoTargetConditionMeetsEveryAlert(t *testing.T) {
	cfg := `
route:
  receiver: r
receivers:
  - name: r
inhibit_rules:
  - source_matchers: ['alertname="ClusterUnreachable"']
    equal: [cluster]
`
	s, f := newFakeAM(t, alpha, cfg)
	f.alerts = []map[string]interface{}{firing("fp1", map[string]string{"alertname": "ClusterUnreachable", "cluster": "eks-alpha"})}
	ex := explainOf(t, s, Query{AlertName: "Foo"})
	if len(ex.Inhibit) != 1 || !ex.Inhibit[0].Predicted {
		t.Fatalf("%+v", ex.Inhibit)
	}
}

func TestExplain_APendingSilenceIsNotAskedToHaveSilencedAnything(t *testing.T) {
	s, f := newFakeAM(t, alpha, routingConfig)
	f.silences = []map[string]interface{}{silenceJSON("p", "pending", f.clock.Add(2*time.Hour), sm("alertname", "Foo", false))}
	f.alerts = []map[string]interface{}{firing("fp1", map[string]string{"alertname": "Foo", "cluster": "eks-alpha"})}
	ex := explainOf(t, s, Query{AlertName: "Foo"})
	if len(ex.Silences) != 1 || ex.Silences[0].State != "pending" {
		t.Fatalf("a pending silence is listed with its state: %+v", ex.Silences)
	}
	if hasNote(ex, "does not hold an alert with them as silenced") {
		t.Fatalf("a pending silence covers nothing yet, so the store not holding the alert silenced is no difference: %v", ex.Notes)
	}
}

func TestExplain_SilencesThatMayCoverDoNotPushOutOnesThatDo(t *testing.T) {
	s, f := newFakeAM(t, alpha, routingConfig)
	for i := 0; i < 25; i++ {
		f.silences = append(f.silences, silenceJSON(fmt.Sprintf("ns%d", i), "active", f.clock.Add(time.Hour), sm("namespace", fmt.Sprintf("ns%d", i), false), sm("cluster", "eks-alpha", false)))
	}
	f.silences = append(f.silences, silenceJSON("sure", "active", f.clock.Add(3*time.Hour), sm("alertname", "Foo", false), sm("cluster", "eks-alpha", false)))
	ex := explainOf(t, s, Query{AlertName: "Foo"})
	if len(ex.Silences) != maxExplainSilences || ex.Silences[0].ID != "sure" || len(ex.Silences[0].DependsOnLabelsNotGiven) != 0 {
		t.Fatalf("%d silences, first %+v", len(ex.Silences), ex.Silences[0])
	}
	if !hasNote(ex, "6 more silences are not listed") {
		t.Fatalf("%v", ex.Notes)
	}
}

func TestExplain_AnEqualLabelNotGivenIsNamedAndTheRuleIsNotPredicted(t *testing.T) {
	cfg := `
route:
  receiver: r
receivers:
  - name: r
inhibit_rules:
  - source_matchers: ['severity="critical"']
    target_matchers: ['severity=~"warning|info"']
    equal: [namespace, alertname]
`
	s, f := newFakeAM(t, alpha, cfg)
	f.alerts = []map[string]interface{}{firing("fp1", map[string]string{"alertname": "Foo", "severity": "critical", "namespace": "pay", "cluster": "eks-alpha"})}
	ex := explainOf(t, s, Query{AlertName: "Foo", Labels: map[string]string{"severity": "warning"}})
	h := ex.Inhibit[0]
	// namespace is compared as absent, so the source holding namespace=pay does not inhibit; it is counted apart
	if h.Predicted || h.SourceCount != 0 || strings.Join(h.EqualLabelsNotGiven, ",") != "namespace" || !strings.Contains(h.Note, "1 source alert(s) match if namespace is left out") {
		t.Fatalf("%+v", h)
	}
	if ex = explainOf(t, s, Query{AlertName: "Foo", Labels: map[string]string{"severity": "warning", "namespace": "pay"}}); !ex.Inhibit[0].Predicted || len(ex.Inhibit[0].EqualLabelsNotGiven) != 0 {
		t.Fatalf("%+v", ex.Inhibit[0])
	}
	if ex = explainOf(t, s, Query{AlertName: "Foo", Labels: map[string]string{"severity": "warning", "namespace": "other"}}); ex.Inhibit[0].Predicted {
		t.Fatalf("%+v", ex.Inhibit[0])
	}
}

func TestParseMatcher_MoreThanOneMatcherOnALineIsNotRead(t *testing.T) {
	for _, bad := range []string{`severity="critical", team="db"`, `{severity="critical",team="db"}`, `a=b,c=d`, `a="x"y"`} {
		if parseMatcher(bad).ok {
			t.Errorf("%q should not parse", bad)
		}
	}
	if p := parseMatcher(`a="x\"y"`); !p.ok || p.Value != `x"y` {
		t.Errorf("an escaped quote is part of the value: %+v", p)
	}
	cfg := `
route:
  receiver: r
  routes:
    - matchers: ['severity="critical", team="db"']
      receiver: db
receivers:
  - name: r
  - name: db
`
	s, _ := newFakeAM(t, alpha, cfg)
	ex := explainOf(t, s, Query{AlertName: "Foo", Labels: map[string]string{"severity": "critical", "team": "db"}})
	if !hasNote(ex, "could not be read") {
		t.Fatalf("a line that is not read is said, not read as another value: %v", ex.Notes)
	}
}

func TestRouting_AWaiterThatLeavesLeavesAlone(t *testing.T) {
	s, f := newFakeAM(t, alpha, routingConfig)
	f.delay = 1500 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	left := make(chan error, 1)
	go func() { _, err := s.Routing(ctx, "alpha", Query{}); left <- err }()
	for f.count("/api/v2/status") == 0 {
		time.Sleep(time.Millisecond)
	}
	stayed := make(chan error, 1)
	go func() { _, err := s.Routing(context.Background(), "alpha", Query{}); stayed <- err }()
	cancel()
	// the one that left is out while the read it joined is still under way: it does not wait for the read
	if err := <-left; err != context.Canceled {
		t.Fatalf("the one that left: %v", err)
	}
	select {
	case err := <-stayed:
		t.Fatalf("the one that stayed was answered before the read ended: %v", err)
	default:
	}
	if err := <-stayed; err != nil {
		t.Fatalf("the one that stayed: %v", err)
	}
	if n := f.count("/api/v2/status"); n != 1 {
		t.Fatalf("%d reads", n)
	}
}

func TestExplain_AnAlertsOrSilencesReadThatFailsLeavesTheRoutes(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v2/status" {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		_, _ = w.Write([]byte(`{"config":{"original":"route:\n  receiver: r\nreceivers:\n  - name: r\n"}}`))
	}))
	t.Cleanup(srv.Close)
	s, err := New(Config{Enabled: true, URL: srv.URL, ClusterLabel: "cluster", Clusters: alpha, MaxAlerts: 100, Timeout: 5 * time.Second, PerUserPerMinute: 30})
	if err != nil {
		t.Fatal(err)
	}
	ex := explainOf(t, s, Query{AlertName: "Foo"})
	if len(ex.Matches) != 1 || ex.Matches[0].Receiver != "r" || !hasNote(ex, "alerts could not be read") || !hasNote(ex, "silences could not be read") {
		t.Fatalf("%+v", ex)
	}
	if hasNote(ex, "No alert with these labels is in the store") {
		t.Fatal("an alert not read is not an alert not there")
	}
}
