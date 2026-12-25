package alertrules

import (
	"strings"
	"testing"
	"time"
)

func TestPolicyMatchTakesTheFirstRouteAndContinues(t *testing.T) {
	eq := func(n, v string) []SilenceMatcher { return []SilenceMatcher{{Name: n, Value: v, IsEqual: true}} }
	wait := 0
	tree := Route{ContactPoint: "root", Routes: []Route{
		{Matchers: eq("team", "db"), ContactPoint: "db", Continue: true},
		{Matchers: eq("severity", "critical"), ContactPoint: "pager", GroupWaitS: &wait},
		{Matchers: eq("severity", "critical"), ContactPoint: "never"},
	}}
	names := func(ms []Matched) string {
		var out []string
		for _, m := range ms {
			out = append(out, m.ContactPoint)
		}
		return strings.Join(out, ",")
	}
	for _, tc := range []struct {
		labels map[string]string
		want   string
	}{
		{map[string]string{}, "root"},
		{map[string]string{"team": "db"}, "db"},
		{map[string]string{"team": "db", "severity": "critical"}, "db,pager"},
		{map[string]string{"severity": "critical"}, "pager"},
	} {
		if got := names(tree.Match(tc.labels)); got != tc.want {
			t.Errorf("Match(%v) = %q, want %q", tc.labels, got, tc.want)
		}
	}
	critical := tree.Match(map[string]string{"severity": "critical"})[0]
	if critical.GroupWait != 0 || critical.GroupInterval != 5*time.Minute || critical.Repeat != 4*time.Hour {
		t.Errorf("inherited settings = %+v", critical)
	}
}

func TestMatchLabelsAnchorsARegexAndReadsAMissingLabelAsEmpty(t *testing.T) {
	re := []SilenceMatcher{{Name: "pod", Value: "api-.", IsRegex: true, IsEqual: true}}
	if !MatchLabels(re, map[string]string{"pod": "api-1"}) || MatchLabels(re, map[string]string{"pod": "api-12"}) {
		t.Error("a regular expression is anchored at both ends")
	}
	if !MatchLabels([]SilenceMatcher{{Name: "pod", Value: "x"}}, map[string]string{}) {
		t.Error("a label that is not there is empty")
	}
	if MatchLabels([]SilenceMatcher{{Name: "pod", Value: "(", IsRegex: true}}, map[string]string{}) {
		t.Error("a condition that cannot be read matches nothing")
	}
}

func TestContactPointValidate(t *testing.T) {
	ok := ContactPoint{Name: "ops", Kind: "slack", AllClusters: true}
	if err := ok.Validate(); err != nil {
		t.Fatal(err)
	}
	for name, change := range map[string]func(*ContactPoint){
		"no clusters":   func(c *ContactPoint) { c.AllClusters = false },
		"other kind":    func(c *ContactPoint) { c.Kind = "sms" },
		"mail fields":   func(c *ContactPoint) { c.Settings.To = []string{"a@b.example"} },
		"two-line name": func(c *ContactPoint) { c.Name = "a\nb" },
		"named address": func(c *ContactPoint) {
			c.Kind, c.Settings.From, c.Settings.To = "email", "A <a@b.example>", []string{"c@d.example"}
		},
		"telegram chat":  func(c *ContactPoint) { c.Kind = "telegram" },
		"bad severity":   func(c *ContactPoint) { c.Kind, c.Settings.Severity = "pagerduty", "page" },
		"chat elsewhere": func(c *ContactPoint) { c.Settings.ChatID = "1" },
	} {
		c := ok
		change(&c)
		if c.Validate() == nil {
			t.Errorf("%s passed", name)
		}
	}
}

func TestPolicyValidateNamesARoot(t *testing.T) {
	if (Route{}).Validate() == nil {
		t.Error("a root without a contact point passed")
	}
	short := 1
	if (Route{ContactPoint: "a", GroupIntervalS: &short}).Validate() == nil {
		t.Error("a group_interval of 1 s passed")
	}
}
