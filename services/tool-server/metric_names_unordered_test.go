package main

import (
	"net/http"
	"strings"
	"testing"
)

// The names are called the namespace's own first only when the store said which of them the namespace has.
func TestAListNotOrderedByTheNamespaceDoesNotSaySo(t *testing.T) {
	t.Setenv("AI_METRIC_NAME_PARTS", "true")
	const own, unread = "a namespace's own first", "The namespace's own names were not read"
	for _, namespace := range []string{"shop", "pay-kr"} {
		for _, c := range []struct {
			name, inside, total string
			args                map[string]interface{}
			own, unread         bool
		}{
			{"ordered", `,"namespace_names":1`, "9", map[string]interface{}{"namespace": namespace}, true, false},
			{"order not read", "", "9", map[string]interface{}{"namespace": namespace}, false, true},
			{"order not read, list whole", "", "1", map[string]interface{}{"namespace": namespace}, false, true},
			{"no namespace asked", "", "9", map[string]interface{}{}, false, false},
		} {
			truncated := "true"
			if c.total == "1" {
				truncated = "false"
			}
			fakeK8sService(t, func(*http.Request) (int, string) {
				return 200, `{"available":true,"metrics":[{"name":"a"}],"total":` + c.total + `,"truncated":` + truncated + c.inside + `}`
			})
			out, err := handlePrometheusMetrics(ctxFor("c1"), c.args, bearer())
			if err != nil {
				t.Fatal(err)
			}
			hint, _ := decode(t, out)["hint"].(string)
			if strings.Contains(hint, own) != c.own || strings.Contains(hint, unread) != c.unread {
				t.Errorf("%s %s: %q", namespace, c.name, hint)
			}
		}
	}
}
