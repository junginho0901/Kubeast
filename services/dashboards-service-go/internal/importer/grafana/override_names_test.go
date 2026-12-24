package grafana

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// The override Grafana writes when a legend click isolates series (matcher byNames, property custom.hideFrom) is kept
// as a matcher the console applies, and its properties stand as written; the export gives it back as byNames.
const isolatedDashboard = `{"title":"t","panels":[{"id":1,"type":"timeseries","title":"p","gridPos":{"x":0,"y":0,"w":12,"h":8},
"targets":[{"refId":"A","expr":"up","datasource":{"type":"prometheus","uid":"p"}}],
"fieldConfig":{"defaults":{"custom":{"lineWidth":1}},"overrides":[
{"matcher":{"id":"byNames","options":{"mode":"exclude","names":["a","b"],"prefix":"All except:","readOnly":true}},
 "properties":[{"id":"custom.hideFrom","value":{"legend":false,"tooltip":false,"viz":true}}]}]}}]}`

// A matcher the console does not know is still kept whole in ext and reported, not dropped and not applied.
func TestImport_AnUnknownMatcherIsKeptWholeAndReported(t *testing.T) {
	raw := `{"title":"t","panels":[{"id":1,"type":"timeseries","title":"p","gridPos":{"x":0,"y":0,"w":12,"h":8},
"targets":[{"refId":"A","expr":"up","datasource":{"type":"prometheus","uid":"p"}}],
"fieldConfig":{"defaults":{},"overrides":[{"matcher":{"id":"byFooBar","options":["a"]},"properties":[{"id":"unit","value":"s"}]}]}}]}`
	d, rep, err := Import([]byte(raw))
	if err != nil {
		t.Fatal(err)
	}
	var reported bool
	for _, u := range rep.Unsupported {
		if strings.Contains(u.Reason, "byFooBar") {
			reported = true
		}
	}
	if !reported {
		t.Errorf("an unknown matcher is not reported: %v", rep.Unsupported)
	}
	for _, p := range d.Spec.Panels {
		if len(p.Overrides) != 0 || p.Ext["fieldConfig.overrides[0]"] == nil {
			t.Errorf("overrides %v, ext keys %v: the override should be kept whole", p.Overrides, keysOf(p.Ext))
		}
	}
}

func TestImport_ByNamesOverrideIsAMatcherNotUnsupported(t *testing.T) {
	d, rep, err := Import([]byte(isolatedDashboard))
	if err != nil {
		t.Fatal(err)
	}
	for _, u := range rep.Unsupported {
		if strings.Contains(u.Reason, "byNames") {
			t.Errorf("byNames is kept but not applied: %v", u)
		}
	}
	if probs := model.Validate(d); len(probs) != 0 {
		t.Fatalf("not valid: %v", probs)
	}
	var found bool
	for _, p := range d.Spec.Panels {
		for _, o := range p.Overrides {
			found = true
			if o.Matcher.Kind != model.MatchByNames {
				t.Errorf("matcher kind %q, want byNames", o.Matcher.Kind)
			}
			if !strings.Contains(string(o.Matcher.Value), `"names":["a","b"]`) || !strings.Contains(string(o.Matcher.Value), `"exclude"`) {
				t.Errorf("matcher value %s", o.Matcher.Value)
			}
			var hide map[string]bool
			if err := json.Unmarshal(o.Set["custom.hideFrom"], &hide); err != nil || !hide["viz"] {
				t.Errorf("custom.hideFrom %s: %v", o.Set["custom.hideFrom"], err)
			}
		}
	}
	if !found {
		t.Fatal("no override imported")
	}
}
