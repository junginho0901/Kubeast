package main

import (
	"testing"
)

func TestLokiLabelsSaysHowTheLinesAreWritten(t *testing.T) {
	m, _ := labelsAnswer(t, `,"levels":{"lines":100,"name":"",`+textF+`,"shapes":{"json":90,"logfmt":0,"other":10,"fields":[{"name":"size","kind":"number","in":"json"},{"name":"took","kind":"duration","in":"json"},{"name":"n","kind":"number","in":"json"}],"more":4,"hidden":2},"failed":""}`, map[string]interface{}{})
	said, _ := m["line_shapes"].(string)
	want := "90 JSON, 10 other text (parse json first). Fields: number: size, n; duration: took and 4 more. 2 field names not shown. Convert durations and bytes. The other text's layout is not known: read some with logs_query before writing a pattern, guess none."
	if said != want {
		t.Fatalf("%q", said)
	}
	// an older k8s-service
	if m, _ = labelsAnswer(t, `,"levels":{"lines":1,"name":""}`, map[string]interface{}{}); m["line_shapes"] != nil {
		t.Fatalf("%v", m)
	}
}
