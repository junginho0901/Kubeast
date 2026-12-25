package alertrules

import "testing"

func TestScopeShowsItsClustersOnly(t *testing.T) {
	for _, c := range []struct {
		scope Scope
		a, b  bool
	}{
		{Scope{}, false, false},
		{Scope{Only: []string{"a"}}, true, false},
		{Scope{All: true}, true, true},
		{Scope{All: true, Except: []string{"b"}}, true, false},
	} {
		if c.scope.Has("a") != c.a || c.scope.Has("b") != c.b {
			t.Errorf("%+v", c.scope)
		}
	}
}

func TestHistoryLeavesTheCutMarkOut(t *testing.T) {
	h := HistoryRow{Labels: map[string]string{"pod": "a", cutMark: cutMark}}
	h.uncut()
	if !h.Truncated || len(h.Labels) != 1 || h.Labels["pod"] != "a" {
		t.Errorf("%+v", h)
	}
	whole := HistoryRow{Labels: map[string]string{"pod": "a"}}
	if whole.uncut(); whole.Truncated {
		t.Errorf("%+v", whole)
	}
}

func TestCheckExpandRefusesAWrongNumberOfValues(t *testing.T) {
	if err := CheckExpand("{{ humanize $value }} on {{ $labels.pod }}"); err != nil {
		t.Errorf("a template that expands: %v", err)
	}
	if err := CheckExpand("{{ humanize $value $value }}"); err == nil {
		t.Error("two values for humanize were taken")
	}
}
