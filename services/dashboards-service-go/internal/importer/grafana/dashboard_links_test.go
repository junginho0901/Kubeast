package grafana

import (
	"encoding/json"
	"reflect"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// A link to dashboards by tag is a link of the model (not an unsupported one kept aside), and keepTime and includeVars
// are fields of the link; the three come back out of an export as they went in, and the uid of the dashboard is kept.
func TestDashboardLinksByTagAndViewFlagsAreModelFields(t *testing.T) {
	raw := []byte(`{"uid": "abc123", "schemaVersion": 39, "title": "links", "panels": [{"id": 1, "type": "stat", "gridPos": {"x": 0, "y": 0, "w": 6, "h": 4}}],
		"links": [
			{"title": "Mixin", "type": "dashboards", "tags": ["kubernetes-mixin"], "asDropdown": true, "includeVars": true, "keepTime": true, "targetBlank": false},
			{"title": "Other", "type": "link", "url": "/d/other", "keepTime": true, "includeVars": true}]}`)
	first, rep, out := importExport(t, "dashboard-links", raw)
	if len(first.Spec.Links) != 2 {
		t.Fatalf("the dashboard holds %d links, want 2", len(first.Spec.Links))
	}
	tag := first.Spec.Links[0]
	if tag.Type != model.LinkDashboards || !reflect.DeepEqual(tag.Tags, []string{"kubernetes-mixin"}) || !tag.AsDropdown || !tag.KeepTime || !tag.IncludeVars {
		t.Errorf("the tag link came out as %+v", tag)
	}
	if l := first.Spec.Links[1]; !l.KeepTime || !l.IncludeVars || l.URL != "/d/other" {
		t.Errorf("the address link came out as %+v", l)
	}
	if first.Source == nil || first.Source.UID != "abc123" {
		t.Errorf("the Grafana uid is not kept: %+v", first.Source)
	}
	if diff := diffPaths("", withoutSource(t, first), withoutSource(t, rep), 8); len(diff) > 0 {
		t.Errorf("the export imports differently at %v", diff)
	}
	var got struct {
		Links []map[string]any `json:"links"`
	}
	if err := json.Unmarshal(out, &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Links) != 2 || got.Links[0]["type"] != "dashboards" || got.Links[0]["asDropdown"] != true || got.Links[0]["keepTime"] != true || got.Links[0]["url"] != nil {
		t.Errorf("the export holds %v", got.Links)
	}
	if got.Links[1]["includeVars"] != true || got.Links[1]["url"] != "/d/other" {
		t.Errorf("the export holds %v", got.Links[1])
	}
}
