package main

import (
	"context"
	"reflect"
	"strings"
	"testing"
)

// causeCluster answers two namespaces and, of the other kinds, one Service.
func causeCluster() func([]string) (string, error) {
	namespaces := findInCluster("ns-1", "ns-2")
	return func(args []string) (string, error) {
		if v := verb(args); v[1] == "services" {
			return "ns-1   svc-1   map[app:svc-1]\n", nil
		}
		return namespaces(args)
	}
}

// withoutHint is an answer's fields but its hint.
func withoutHint(t *testing.T, out string) map[string]interface{} {
	t.Helper()
	fields := decode(t, out)
	delete(fields, "hint")
	return fields
}

// With AI_CAUSE_MODE on a search that matched nothing answers findNothingHint, as with AI_TOOL_RESULT_DETAILS, and never
// says to stop searching; its other fields and its kubectl runs are the answer's with the switch off. Off, the answers
// are the ones before it (TestFindResource_OffTheAnswersAreTheBytesTheyWere runs with it unset).
func TestFindResource_CauseModeOnNothingFoundIsNotTheEnd(t *testing.T) {
	for _, c := range []struct {
		name string
		args args
		hint string
	}{
		{"every namespace", args{"query": "app-9"}, findNothingHint},
		{"kinds given", args{"query": "app-9", "kinds": []interface{}{"deployments"}}, findNothingHint},
		{"one namespace", args{"query": "app-9", "namespace": "ns-1", "kinds": []interface{}{"deployments"}},
			findNothingHint + " Only namespace ns-1 was searched: leave namespace out to search every namespace the user may read. A namespace that does not exist answers the same."},
		{"a label", args{"query": "app=app-9"}, findNothingHint},
	} {
		for _, value := range []string{"true", "1", "on"} {
			on, onRuns := findAsMode(t, "", value, context.Background(), c.args, causeCluster())
			off, offRuns := findAsMode(t, "", "", context.Background(), c.args, causeCluster())
			if got := decode(t, on)["hint"]; got != c.hint {
				t.Errorf("%s (%s): hint %q, want %q", c.name, value, got, c.hint)
			}
			if strings.Contains(strings.ToLower(on), "stop searching") || decode(t, off)["hint"] != findStopHint {
				t.Errorf("%s (%s): on %s, off %s", c.name, value, on, off)
			}
			if !reflect.DeepEqual(withoutHint(t, on), withoutHint(t, off)) || !reflect.DeepEqual(onRuns, offRuns) {
				t.Errorf("%s (%s): beside the hint, on %s %v, off %s %v", c.name, value, on, onRuns, off, offRuns)
			}
		}
	}
}

// A search that matched is the same on and off, and beside AI_TOOL_RESULT_DETAILS the switch adds nothing.
func TestFindResource_CauseModeAddsNothingElse(t *testing.T) {
	for _, a := range []args{
		{"query": "svc-1"},
		{"query": "svc", "kinds": []interface{}{"services"}},
		{"query": "ns-", "kinds": []interface{}{"namespaces"}},
	} {
		on, onRuns := findAsMode(t, "", "true", context.Background(), a, causeCluster())
		off, offRuns := findAsMode(t, "", "", context.Background(), a, causeCluster())
		if on != off || !reflect.DeepEqual(onRuns, offRuns) || strings.Contains(on, `"hint"`) {
			t.Errorf("%v: on %s %v, off %s %v", a, on, onRuns, off, offRuns)
		}
	}
	for _, a := range []args{{"query": "app-9"}, {"query": "app-9", "namespace": "ns-1"}, {"query": "svc-1"}, {"query": "ns-2"}} {
		both, bothRuns := findAsMode(t, "true", "true", context.Background(), a, causeCluster())
		details, detailsRuns := findAsMode(t, "true", "", context.Background(), a, causeCluster())
		if both != details || !reflect.DeepEqual(bothRuns, detailsRuns) {
			t.Errorf("%v: both %s %v, details %s %v", a, both, bothRuns, details, detailsRuns)
		}
	}
}
