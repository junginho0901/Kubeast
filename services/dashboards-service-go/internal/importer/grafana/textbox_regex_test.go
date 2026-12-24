package grafana

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

// An import lists under adjusted each query that uses a textbox variable with no format inside a regex matcher
// (=~, !~, LogQL's |~ and regexp), where the screens match its value as literal text and Grafana reads a pattern: in
// a panel's query and in a query variable's query, once per query and variable. A textbox in a plain string, with a
// format, in a comment, or another kind of variable in a regex, is not listed.
func TestAnImportListsTheTextboxesUsedInsideRegexMatchers(t *testing.T) {
	src := map[string]any{
		"title": "Search", "schemaVersion": 39,
		"templating": map[string]any{"list": []any{
			map[string]any{"name": "search", "type": "textbox", "query": "web"},
			map[string]any{"name": "ns", "type": "custom", "query": "a,b"},
			map[string]any{"name": "job", "type": "query", "datasource": map[string]any{"type": "prometheus", "uid": "p"},
				"query": `label_values(up{pod=~"$search.*"}, job)`},
		}},
		"panels": []any{
			map[string]any{"id": 1, "type": "timeseries", "title": "regex", "datasource": map[string]any{"type": "prometheus", "uid": "p"},
				"gridPos": map[string]any{"x": 0, "y": 0, "w": 12, "h": 8},
				"targets": []any{
					map[string]any{"refId": "A", "expr": `up{pod=~"${search}-.*", app!~"$search"}`},
					map[string]any{"refId": "B", "expr": `up{pod="$search", ns=~"$ns"} # =~"$search"`},
					map[string]any{"refId": "C", "expr": `up{pod=~"${search:raw}"}`},
				}},
			map[string]any{"id": 2, "type": "logs", "title": "logs", "datasource": map[string]any{"type": "loki", "uid": "l"},
				"gridPos": map[string]any{"x": 12, "y": 0, "w": 12, "h": 8},
				"targets": []any{
					map[string]any{"refId": "A", "expr": "{app=\"web\"} |~ `[[search]]` | regexp \"(?P<x>$search)\""},
					map[string]any{"refId": "B", "expr": `{app="web"} |= "$search"`},
				}},
		},
	}
	raw, err := json.Marshal(src)
	if err != nil {
		t.Fatal(err)
	}
	_, rep, err := Import(raw)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, f := range rep.Adjusted {
		if strings.Contains(f.Reason, "inside a regex matcher") {
			if !strings.Contains(f.Reason, `textbox variable "search"`) || !strings.Contains(f.Reason, "literal text") {
				t.Errorf("reason %q", f.Reason)
			}
			got = append(got, f.Path)
		}
	}
	want := []string{"templating.list[2].query", "panels[0].targets[0].expr", "panels[1].targets[0].expr"}
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Fatalf("listed %v, want %v", got, want)
	}
}

// The strings of a query that hold a regex, read as the screens read them.
func TestRegexStringsAreTheStringsAfterARegexOperator(t *testing.T) {
	for expr, want := range map[string][]string{
		`up{a=~"x", b="y", c!~'z'}`:                             {"x", "z"},
		"{app=\"w\"} |~ `r\\d` |= \"e\" | regexp \"(?P<p>.+)\"": {`r\d`, "(?P<p>.+)"},
		`up{a=~"x\"y"} # b=~"no"`:                               {`x\"y`},
		`up{a="=~"}`:                                            nil,
	} {
		if got := regexStrings(expr); !slices.Equal(got, want) {
			t.Errorf("regexStrings(%s) = %q, want %q", expr, got, want)
		}
	}
}
