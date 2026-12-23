package grafana

import (
	"encoding/json"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

const timePickerJSON = `{"title": "Clock", "uid": "u1", "schemaVersion": 39, "refresh": "auto", "weekStart": "monday", "fiscalYearStartMonth": 3,
  "time": {"from": "now-6h", "to": "now"}, "timepicker": {"hidden": true, "nowDelay": "1m", "refresh_intervals": ["30s", "1m"]}, "panels": []}`

func TestImport_ReadsTheTimePickerSettingsAndAutoRefresh(t *testing.T) {
	d, _, err := Import([]byte(timePickerJSON))
	if err != nil {
		t.Fatalf("Import: %v", err)
	}
	s := d.Spec
	if s.Refresh != "auto" || s.WeekStart != "monday" || s.FiscalYearStartMonth != 3 || s.NowDelay != "1m" || !s.HideTimePicker {
		t.Fatalf("spec = refresh %q week %q fiscal %d delay %q hidden %v", s.Refresh, s.WeekStart, s.FiscalYearStartMonth, s.NowDelay, s.HideTimePicker)
	}
	if s.Ext["weekStart"] != nil || s.Ext["fiscalYearStartMonth"] != nil {
		t.Errorf("a mapped setting should not also stay in ext: %v", keysOf(s.Ext))
	}
	var rest map[string]json.RawMessage
	if err := json.Unmarshal(s.Ext["timepicker"], &rest); err != nil || rest["refresh_intervals"] == nil || rest["hidden"] != nil || rest["nowDelay"] != nil {
		t.Errorf("the rest of the picker stays in ext, what is mapped does not: %s", s.Ext["timepicker"])
	}
	d.Spec.Panels = map[string]model.Panel{"p": {Kind: "text"}}
	d.Spec.Layout.Items = []model.LayoutItem{{Panel: "p", W: 24, H: 4}}
	for _, p := range model.Validate(d) {
		if p.Path == "spec.refresh" || p.Path == "spec.weekStart" || p.Path == "spec.nowDelay" || p.Path == "spec.fiscalYearStartMonth" {
			t.Errorf("the model refuses what was imported: %v", p)
		}
	}
}

func TestImport_ReportsTheTimePickerAsMappedWhenNothingOfItIsKept(t *testing.T) {
	d, rep, err := Import([]byte(`{"title": "T", "uid": "u", "schemaVersion": 39, "time": {"from": "now-1h", "to": "now"}, "timepicker": {"hidden": true, "nowDelay": "1m"}, "panels": []}`))
	if err != nil {
		t.Fatal(err)
	}
	if d.Spec.Ext["timepicker"] != nil {
		t.Errorf("nothing of the picker is left to keep: %s", d.Spec.Ext["timepicker"])
	}
	for _, p := range rep.Preserved {
		if p == "timepicker" {
			t.Errorf("the report says timepicker is kept: %v", rep.Preserved)
		}
	}
	// a delay the model refuses stays in ext, and the report says so
	d, rep, err = Import([]byte(`{"title": "T", "uid": "u", "schemaVersion": 39, "time": {"from": "now-1h", "to": "now"}, "timepicker": {"nowDelay": "2h"}, "panels": []}`))
	if err != nil {
		t.Fatal(err)
	}
	if d.Spec.NowDelay != "" || d.Spec.Ext["timepicker"] == nil {
		t.Errorf("delay %q ext %v", d.Spec.NowDelay, keysOf(d.Spec.Ext))
	}
	found := false
	for _, f := range rep.Adjusted {
		found = found || f.Path == "timepicker.nowDelay"
	}
	if !found {
		t.Errorf("adjusted = %v", rep.Adjusted)
	}
}

func TestExport_WritesTheTimePickerSettingsBack(t *testing.T) {
	d, _, err := Import([]byte(timePickerJSON))
	if err != nil {
		t.Fatalf("Import: %v", err)
	}
	out, _, err := Export(d)
	if err != nil {
		t.Fatalf("Export: %v", err)
	}
	var root map[string]json.RawMessage
	if err := json.Unmarshal(out, &root); err != nil {
		t.Fatal(err)
	}
	if string(root["weekStart"]) != `"monday"` || string(root["fiscalYearStartMonth"]) != `3` || string(root["refresh"]) != `"auto"` {
		t.Errorf("week %s fiscal %s refresh %s", root["weekStart"], root["fiscalYearStartMonth"], root["refresh"])
	}
	var tp map[string]json.RawMessage
	_ = json.Unmarshal(root["timepicker"], &tp)
	if string(tp["hidden"]) != `true` || string(tp["nowDelay"]) != `"1m"` || tp["refresh_intervals"] == nil {
		t.Errorf("timepicker = %s", root["timepicker"])
	}
	// a setting cleared in Kubeast is not brought back from an older copy
	d.Spec.WeekStart, d.Spec.HideTimePicker = "", false
	out, _, _ = Export(d)
	root, tp = nil, nil
	_ = json.Unmarshal(out, &root)
	_ = json.Unmarshal(root["timepicker"], &tp)
	if root["weekStart"] != nil && string(root["weekStart"]) != `""` {
		t.Errorf("weekStart = %s", root["weekStart"])
	}
	if _, has := tp["hidden"]; has && string(tp["hidden"]) != `false` {
		t.Errorf("hidden = %s", tp["hidden"])
	}
}
