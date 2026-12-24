package grafana

import (
	"encoding/json"
	"strings"
	"testing"
)

// A data link's oneClick comes out of an import onto the panel's link and goes back out of an export as it came in.
func TestOneClickSurvivesImportAndExport(t *testing.T) {
	raw := []byte(`{"schemaVersion": 39, "title": "p", "panels": [{"id": 1, "type": "table", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8},
		"fieldConfig": {"defaults": {"links": [
			{"title": "plain", "url": "https://a.example.com"},
			{"title": "fast", "url": "/explore?cluster=c", "targetBlank": true, "oneClick": true}]}, "overrides": []}}]}`)
	first, again, out := importExport(t, "one-click", raw)
	if diff := diffPaths("", withoutSource(t, first), withoutSource(t, again), 8); len(diff) > 0 {
		t.Errorf("the export imports differently at %v", diff)
	}
	var got struct {
		Panels []struct {
			FieldConfig struct {
				Defaults struct {
					Links []map[string]any `json:"links"`
				} `json:"defaults"`
			} `json:"fieldConfig"`
		} `json:"panels"`
	}
	if err := json.Unmarshal(out, &got); err != nil {
		t.Fatal(err)
	}
	links := got.Panels[0].FieldConfig.Defaults.Links
	if len(links) != 2 {
		t.Fatalf("export holds %d links: %v", len(links), links)
	}
	if _, has := links[0]["oneClick"]; has {
		t.Errorf("a link that was not one click went out as one: %v", links[0])
	}
	if links[1]["oneClick"] != true || links[1]["targetBlank"] != true {
		t.Errorf("the one click link went out as %v", links[1])
	}
}

// Two One click links on a panel import with the first on and the second off, reported as adjusted; a One click on a
// dashboard link, which Grafana has none of, is dropped and reported as dropped.
func TestOneClickImportKeepsTheFirstAndReportsTheRest(t *testing.T) {
	raw := []byte(`{"schemaVersion": 39, "title": "p", "links": [{"title": "d", "url": "https://d.example.com", "type": "link", "oneClick": true}],
		"panels": [{"id": 1, "type": "table", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8},
		"fieldConfig": {"defaults": {"links": [
			{"title": "a", "url": "https://a.example.com", "oneClick": true},
			{"title": "b", "url": "https://b.example.com", "oneClick": true}]}, "overrides": []}}]}`)
	d, rep, err := Import(raw)
	if err != nil {
		t.Fatalf("import: %v", err)
	}
	var links []bool
	for _, p := range d.Spec.Panels {
		for _, l := range p.FieldDefaults.Links {
			links = append(links, l.OneClick)
		}
	}
	if len(links) != 2 || !links[0] || links[1] {
		t.Errorf("one click flags %v, want [true false]", links)
	}
	if len(rep.Adjusted) != 1 || !strings.Contains(rep.Adjusted[0].Path, "links[1].oneClick") {
		t.Errorf("adjusted = %v", rep.Adjusted)
	}
	if len(d.Spec.Links) != 1 || d.Spec.Links[0].OneClick {
		t.Errorf("dashboard links %+v", d.Spec.Links)
	}
	dropped := false
	for _, p := range rep.Dropped {
		dropped = dropped || p == "links[0].oneClick"
	}
	if !dropped {
		t.Errorf("dropped = %v, want links[0].oneClick", rep.Dropped)
	}
}
