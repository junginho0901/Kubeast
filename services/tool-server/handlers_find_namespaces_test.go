package main

import (
	"context"
	"reflect"
	"strings"
	"testing"
)

// findAlone runs k8s_find_resource with AI_FIND_NAMESPACES set as given and AI_TOOL_RESULT_DETAILS as details.
func findAlone(t *testing.T, findNS, details string, a args, respond func([]string) (string, error)) (string, [][]string) {
	t.Helper()
	t.Setenv("AI_FIND_NAMESPACES", findNS)
	return findWith(t, details, context.Background(), a, respond) // AI_CAUSE_MODE unset
}

// With AI_FIND_NAMESPACES on and AI_TOOL_RESULT_DETAILS off, a search that matched nothing looks among the namespaces'
// names (one list more); a search that matched, one of one namespace or of a label is as it was off, run for run.
func TestFindNamespaces_AloneOnlyWhenNothingMatched(t *testing.T) {
	cluster := findInCluster("checkout", "payments", "payouts", "shop")
	for _, c := range []struct {
		name    string
		args    args
		matches []string
		runs    int
		hint    string // "" = no hint
	}{
		{"a namespace's name", args{"query": "payments"}, []string{"namespaces/payments"}, 10, findNamespaceOnlyHint},
		{"two namespaces", args{"query": "PAY"}, []string{"namespaces/payments", "namespaces/payouts"}, 10, findNamespaceOnlyHint},
		{"kinds given, no match", args{"query": "payments", "kinds": []interface{}{"deployments"}}, []string{"namespaces/payments"}, 2, findNamespaceOnlyHint},
		{"nothing anywhere", args{"query": "orders"}, nil, 10, findStopHint},
		{"a service matched", args{"query": "checkout"}, []string{"services/checkout-svc"}, 9, ""},
		{"kinds given, a match", args{"query": "checkout", "kinds": []interface{}{"services"}}, []string{"services/checkout-svc"}, 1, ""},
		{"a namespace given", args{"query": "payments", "namespace": "shop"}, nil, 9, findStopHint},
		{"a label", args{"query": "app=payments"}, nil, 9, findStopHint},
		{"the namespaces kind", args{"query": "pay", "kinds": []interface{}{"namespaces"}}, []string{"namespaces/payments", "namespaces/payouts"}, 1, ""},
	} {
		out, argv := findAlone(t, "true", "", c.args, cluster)
		if got := matchNames(t, out); !reflect.DeepEqual(got, c.matches) {
			t.Errorf("%s: matches %v, want %v", c.name, got, c.matches)
		}
		if len(argv) != c.runs {
			t.Errorf("%s: %d kubectl runs, want %d: %v", c.name, len(argv), c.runs, argv)
		}
		m := decode(t, out)
		if hint, _ := m["hint"].(string); hint != c.hint {
			t.Errorf("%s: hint %q, want %q", c.name, hint, c.hint)
		}
		// the namespaces are named among the kinds searched exactly when they were listed for this
		kinds := m["searched"].(map[string]interface{})["kinds"].([]interface{})
		given, _ := c.args["kinds"].([]interface{})
		if len(given) == 0 {
			given = make([]interface{}, len(findDefaultKinds))
		}
		if added := len(kinds) == len(given)+1 && kinds[len(kinds)-1] == "namespaces"; added != (c.runs == 10 || c.runs == 2) {
			t.Errorf("%s: searched kinds %v", c.name, kinds)
		}
	}
}

// Where it does not look, the answer is the bytes it is with the switch off; off by any spelling, nothing changes.
func TestFindNamespaces_OffAndNotLookingAreTheBytesTheyWere(t *testing.T) {
	cluster := findInCluster("payments", "payouts", "shop")
	cases := []args{
		{"query": "checkout"},
		{"query": "payments", "namespace": "shop", "kinds": []interface{}{"deployments"}},
		{"query": "app=payments"},
		{"query": "pay", "kinds": []interface{}{"namespaces"}},
	}
	for _, a := range cases {
		before, beforeRuns := findAlone(t, "", "", a, cluster)
		on, onRuns := findAlone(t, "true", "", a, cluster)
		if on != before || !reflect.DeepEqual(onRuns, beforeRuns) {
			t.Errorf("%v: on %s %v, off %s %v", a, on, onRuns, before, beforeRuns)
		}
	}
	all := append(cases, args{"query": "payments"}, args{"query": "orders"})
	for _, off := range []string{"false", "0", "no", "off"} {
		for _, a := range all {
			before, beforeRuns := findAlone(t, "", "", a, cluster)
			got, gotRuns := findAlone(t, off, "", a, cluster)
			if got != before || !reflect.DeepEqual(gotRuns, beforeRuns) {
				t.Errorf("%q %v: %s, want %s", off, a, got, before)
			}
			if strings.Contains(got, `"kind":"namespaces"`) && a["kinds"] == nil {
				t.Errorf("%q %v: a namespace was listed off: %s", off, a, got)
			}
		}
	}
}

// Beside AI_TOOL_RESULT_DETAILS the switch adds nothing: the answers and the runs are the details' own.
func TestFindNamespaces_BesideTheDetailsTheAnswersAreTheirs(t *testing.T) {
	cluster := findInCluster("checkout", "payments", "payouts", "shop")
	for _, a := range []args{
		{"query": "sho"},
		{"query": "checkout"},
		{"query": "payments", "kinds": []interface{}{"deployments"}},
		{"query": "checkout", "kinds": []interface{}{"services"}},
		{"query": "payments", "namespace": "shop"},
		{"query": "app=payments"},
		{"query": "orders"},
	} {
		details, detailsRuns := findAlone(t, "", "true", a, cluster)
		both, bothRuns := findAlone(t, "true", "true", a, cluster)
		if both != details || !reflect.DeepEqual(bothRuns, detailsRuns) {
			t.Errorf("%v: both %s %v, details %s %v", a, both, bothRuns, details, detailsRuns)
		}
	}
}
