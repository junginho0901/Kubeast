package grafana

import (
	"strings"
	"testing"
)

// A unit the console does not convert is named in the report, in the defaults and in an override; a converted one, a
// written suffix and the transformations the console runs are not.
func TestImport_ReportsAUnitItDoesNotConvert(t *testing.T) {
	src := []byte(`{"uid":"u","title":"U","schemaVersion":39,"panels":[{"id":1,"type":"stat","title":"P","gridPos":{"h":8,"w":12,"x":0,"y":0},
		"datasource":{"type":"prometheus","uid":"prometheus"},"targets":[{"refId":"A","expr":"vector(1)"}],
		"transformations":[{"id":"smoothing","options":{}},{"id":"groupToNestedTable","options":{}},{"id":"heatmap","options":{}},{"id":"configFromData","options":{}}],
		"fieldConfig":{"defaults":{"unit":"rotrpm"},"overrides":[
			{"matcher":{"id":"byName","options":"a"},"properties":[{"id":"unit","value":"io/s"}]},
			{"matcher":{"id":"byName","options":"b"},"properties":[{"id":"unit","value":"bool_yes_no"}]},
			{"matcher":{"id":"byName","options":"c"},"properties":[{"id":"unit","value":"suffix: rows"}]},
			{"matcher":{"id":"byName","options":"d"},"properties":[{"id":"unit","value":"string"}]}]}}]}`)
	_, rep, err := Import(src)
	if err != nil {
		t.Fatal(err)
	}
	var units []string
	for _, f := range rep.Unsupported {
		if strings.Contains(f.Path, "transformations") {
			t.Errorf("a transformation the console runs is reported: %+v", f)
		}
		if strings.HasSuffix(f.Path, ".unit") || strings.Contains(f.Path, "properties") {
			units = append(units, f.Reason)
		}
	}
	want := []string{
		`unit "rotrpm" is not converted: the number is shown with its name after it`,
		`unit "io/s" is not converted: the number is shown with its name after it`,
	}
	if strings.Join(units, "\n") != strings.Join(want, "\n") {
		t.Errorf("unit lines = %q, want %q", units, want)
	}
}
