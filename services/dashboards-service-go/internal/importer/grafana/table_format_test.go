package grafana

import (
	"testing"
)

// A table panel's Series to rows step and its queries' Format come across as they were written: the console reads a
// query as a table (a row a series) only when its Format says table, so the import keeps `format` in the query's ext
// and the step's id and options as they are.
func TestImport_TablePanelKeepsFormatAndTransformAsWritten(t *testing.T) {
	src := []byte(`{"uid":"t","title":"T","schemaVersion":39,"panels":[{"id":1,"type":"table","title":"P","gridPos":{"h":8,"w":12,"x":0,"y":0},
		"datasource":{"type":"prometheus","uid":"prometheus"},
		"targets":[{"refId":"A","expr":"vector(1)"},{"refId":"B","expr":"up","format":"table","instant":true}],
		"transformations":[{"id":"seriesToRows","options":{}}]}]}`)
	d, _, err := Import(src)
	if err != nil {
		t.Fatal(err)
	}
	var found bool
	for _, p := range d.Spec.Panels {
		found = true
		if len(p.Transforms) != 1 || p.Transforms[0].ID != "seriesToRows" {
			t.Fatalf("transforms = %+v, want one seriesToRows", p.Transforms)
		}
		if _, ok := p.Queries[0].Ext["format"]; ok {
			t.Errorf("query A has no format and gained one: %s", p.Queries[0].Ext["format"])
		}
		if got := string(p.Queries[1].Ext["format"]); got != `"table"` {
			t.Errorf("query B ext format = %s, want \"table\"", got)
		}
	}
	if !found {
		t.Fatal("no panel imported")
	}
}
