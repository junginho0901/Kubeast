package grafana

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// A fixed colour an override holds as a theme token (what the editor writes) goes out as the Grafana colour of that
// token; a colour Grafana wrote, another property and a token with no Grafana colour stand as they are.
func TestExport_OverrideColourIsAGrafanaColour(t *testing.T) {
	list := []model.Override{
		{Matcher: model.Matcher{Kind: model.MatchByName, Value: json.RawMessage(`"a"`)}, Set: map[string]json.RawMessage{
			"color": json.RawMessage(`{"mode":"fixed","fixedColor":"state-crit"}`), "unit": json.RawMessage(`"ms"`)}},
		{Matcher: model.Matcher{Kind: model.MatchByName, Value: json.RawMessage(`"b"`)}, Set: map[string]json.RawMessage{
			"color": json.RawMessage(`{"mode":"fixed","fixedColor":"dark-red"}`)}},
		{Matcher: model.Matcher{Kind: model.MatchByName, Value: json.RawMessage(`"c"`)}, Set: map[string]json.RawMessage{
			"color": json.RawMessage(`{"mode":"palette-classic"}`)}},
		{Matcher: model.Matcher{Kind: model.MatchByName, Value: json.RawMessage(`"d"`)}, Set: map[string]json.RawMessage{
			"color": json.RawMessage(`{"mode":"fixed","fixedColor":"series-3"}`)}},
	}
	var got []string
	for _, o := range overrides(list, nil) {
		got = append(got, string(o))
	}
	all := strings.Join(got, "\n")
	for _, want := range []string{`"fixedColor":"red"`, `"fixedColor":"dark-red"`, `"mode":"palette-classic"`, `"unit"`, `"fixedColor":"#7EB26D"`} {
		if !strings.Contains(all, want) {
			t.Errorf("the export lacks %s:\n%s", want, all)
		}
	}
	if strings.Contains(all, "state-crit") || strings.Contains(all, "series-3") {
		t.Errorf("a token name went out as a colour:\n%s", all)
	}
}
