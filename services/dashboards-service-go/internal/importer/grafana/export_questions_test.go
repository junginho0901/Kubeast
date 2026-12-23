package grafana

import (
	"reflect"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

func TestExport_QuestionChipsComeBackFromTheClassicFileAndAreSaidLeftOutOfV2(t *testing.T) {
	d := &model.Dashboard{APIVersion: model.APIVersion, Kind: model.Kind,
		Metadata: model.Metadata{Name: "d", Title: "D", Scope: model.Scope{Cluster: "*"}},
		Spec: model.Spec{Time: model.TimeRange{From: "now-6h", To: "now"}, Questions: []string{"Why is it slow?"},
			Panels: map[string]model.Panel{"p1": {Kind: "text", Title: "t"}},
			Layout: model.Layout{Rows: []model.LayoutRow{{Title: "r", Questions: []string{"What changed?"}, Items: []model.LayoutItem{{Panel: "p1", W: 6, H: 4}}}}}},
	}
	classic, _, err := Export(d)
	if err != nil {
		t.Fatal(err)
	}
	again, _, err := Import(classic)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(again.Spec.Questions, d.Spec.Questions) || len(again.Spec.Layout.Rows) != 1 || !reflect.DeepEqual(again.Spec.Layout.Rows[0].Questions, d.Spec.Layout.Rows[0].Questions) {
		t.Errorf("came back as %v / %+v", again.Spec.Questions, again.Spec.Layout.Rows)
	}
	_, rep, err := ExportV2(d)
	if err != nil {
		t.Fatal(err)
	}
	said := false
	for _, f := range rep.Adjusted {
		said = said || f.Path == "spec.questions"
	}
	if !said {
		t.Errorf("the v2 report says nothing of the chips: %+v", rep.Adjusted)
	}
}

func TestQuestionChips_ARowWithoutAQuestionChangesNone(t *testing.T) {
	a := &model.Dashboard{Spec: model.Spec{Layout: model.Layout{Rows: []model.LayoutRow{{Title: "r"}}}}}
	b := &model.Dashboard{Spec: model.Spec{Layout: model.Layout{Rows: []model.LayoutRow{{Title: "r"}, {Title: "new"}}}}}
	if !reflect.DeepEqual(questionChips(a), questionChips(b)) {
		t.Errorf("%v / %v", questionChips(a), questionChips(b))
	}
}

func TestImport_CarriedQuestionChipsAreHeldToTheModelsLimits(t *testing.T) {
	long := strings.Repeat("a", model.MaxQuestionLength+1)
	d, _, err := Import([]byte(`{"title":"D","schemaVersion":39,"kubeast:questions":["ok","` + long + `","two\nlines","","b","c","d","e","f"],"panels":[{"type":"text","title":"t","gridPos":{"x":0,"y":0,"w":6,"h":4}}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"ok", "b", "c", "d", "e"}; !reflect.DeepEqual(d.Spec.Questions, want) {
		t.Errorf("questions = %q", d.Spec.Questions)
	}
}
