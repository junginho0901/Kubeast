package main

import (
	"strings"
	"testing"
)

func TestLokiLabelsSaysHowTheLinesAreWritten(t *testing.T) {
	m, _ := labelsAnswer(t, `,"levels":{"lines":100,"name":"",`+textF+`,"shapes":{"json":90,"logfmt":0,"other":10,"fields":[{"name":"took","kind":"duration","in":"json"}]},"failed":""}`, map[string]interface{}{})
	shapes, _ := m["line_shapes"].(map[string]interface{})
	said, _ := shapes["note"].(string)
	if shapes["fields"] == nil || shapes["json"] != float64(90) || !strings.Contains(said, "parser") || !strings.Contains(said, "read some with logs_query") {
		t.Fatalf("%v", m)
	}
	// an older k8s-service
	if m, _ = labelsAnswer(t, `,"levels":{"lines":1,"name":""}`, map[string]interface{}{}); m["line_shapes"] != nil {
		t.Fatalf("%v", m)
	}
}
