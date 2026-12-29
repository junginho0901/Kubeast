package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func TestLokiLabelsSaysHowTheLinesAreWritten(t *testing.T) {
	m, _ := labelsAnswer(t, `,"levels":{"lines":100,"name":"",`+textF+`,"shapes":{"json":90,"logfmt":0,"other":10,"fields":[{"name":"size","kind":"number","in":"json"},{"name":"took","kind":"duration","in":"json"},{"name":"n","kind":"number","in":"json"}],"more":4,"hidden":2},"failed":""}`, map[string]interface{}{})
	said, _ := m["line_shapes"].(string)
	want := "90 JSON, 10 other text (parse json first). 3 field names are in line_fields by the kind of their values, and 4 more. 2 field names not shown. Convert durations and bytes. The other text's layout is not known: read some with logs_query before writing a pattern, guess none."
	if said != want {
		t.Fatalf("%q", said)
	}
	fields, _ := json.Marshal(m["line_fields"])
	if string(fields) != `{"duration":["took"],"number":["size","n"]}` {
		t.Fatalf("%s", fields)
	}
	// an older k8s-service
	if m, _ = labelsAnswer(t, `,"levels":{"lines":1,"name":""}`, map[string]interface{}{}); m["line_shapes"] != nil {
		t.Fatalf("%v", m)
	}
}

// A field's name is the log's word: it stands in line_fields, not in the sentence, and one past 64 characters is only counted.
func TestLokiLabelsKeepsFieldNamesOutOfTheSentence(t *testing.T) {
	long := strings.Repeat("next_part_", 8)
	m, _ := labelsAnswer(t, `,"levels":{"lines":2,"name":"",`+textF+`,"shapes":{"json":2,"logfmt":0,"other":0,"fields":[{"name":"first_field_of_the_log","kind":"number","in":"json"},{"name":"`+long+`","kind":"number","in":"json"}],"more":0,"hidden":1},"failed":""}`, map[string]interface{}{})
	said, _ := m["line_shapes"].(string)
	fields, _ := json.Marshal(m["line_fields"])
	if strings.Contains(said, "first_field") || strings.Contains(said, "next_part") || !strings.Contains(said, "2 field names not shown") {
		t.Errorf("sentence: %q", said)
	}
	if !strings.Contains(string(fields), "first_field_of_the_log") || strings.Contains(string(fields), long) {
		t.Errorf("line_fields: %s", fields)
	}
}

// A name both parsers give is listed and counted once.
func TestLokiLabelsListsAFieldNameOnce(t *testing.T) {
	for _, name := range []string{"status", "응답코드"} {
		f := `{"name":"` + name + `","kind":"number","in":"`
		m, _ := labelsAnswer(t, `,"levels":{"lines":2,"name":"",`+textF+`,"shapes":{"json":1,"logfmt":1,"other":0,"fields":[`+f+`json"},`+f+`logfmt"},`+f+`field"}],"more":0,"hidden":0},"failed":""}`, map[string]interface{}{})
		if fields, _ := json.Marshal(m["line_fields"]); string(fields) != `{"number":["`+name+`"],"stored number":["`+name+`"]}` {
			t.Errorf("%s", fields)
		}
		if said, _ := m["line_shapes"].(string); !strings.Contains(said, " 2 field names are in line_fields") {
			t.Errorf("%q", said)
		}
	}
}

// The field names stay in the conversation, so they are written once a kind: what the lines' shape adds to the answer
// for 12 fields and 8 more is held here.
func TestLokiLabelsStaysShortWithFields(t *testing.T) {
	var fields []string
	for i, name := range []string{"status", "duration_ms", "bytes_sent", "retry_count", "request_size", "upstream_time", "http_request_id", "trace_id", "span_id", "method", "path", "user_agent"} {
		kind := "text"
		if i < 6 {
			kind = "number"
		}
		fields = append(fields, `{"name":"`+name+`","kind":"`+kind+`","in":"json"}`)
	}
	size := func(shapes string) int {
		fakeK8sService(t, func(*http.Request) (int, string) {
			return 200, `{"values":["app"],"levels":{"lines":100,"name":"",` + textF + shapes + `,"failed":""}}`
		})
		out, err := handleLokiLabels(ctxFor("c1"), map[string]interface{}{}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		return len(out)
	}
	added := size(`,"shapes":{"json":100,"logfmt":0,"other":0,"fields":[`+strings.Join(fields, ",")+`],"more":8}`) - size("")
	if added > 350 || added != 305 {
		t.Errorf("the shape adds %d characters", added)
	}
}

// A field the store keeps beside the line needs no parser, and the sentence says so.
func TestLokiLabelsSaysAStoredFieldNeedsNoParser(t *testing.T) {
	m, _ := labelsAnswer(t, `,"levels":{"lines":2,"name":"",`+textF+`,"shapes":{"json":0,"logfmt":0,"other":2,"fields":[{"name":"took_ms","kind":"number","in":"field"}],"more":0,"hidden":0},"failed":""}`, map[string]interface{}{})
	if fields, _ := json.Marshal(m["line_fields"]); string(fields) != `{"stored number":["took_ms"]}` {
		t.Errorf("%s", fields)
	}
	if said, _ := m["line_shapes"].(string); !strings.Contains(said, `Those under "stored" are beside the line and need no parser`) {
		t.Errorf("%q", said)
	}
}

// A level's value that holds "//" is counted, not written into the check's sentence.
func TestLevelCheckCountsAValueWithSlashes(t *testing.T) {
	for values, want := range map[string]string{
		`[{"value":"info"},{"value":"http://host//path"}]`: `(values seen: "info", and 1 more)`,
		`[{"value":"http://host//path"}]`:                  `(values seen: 1 not written here)`,
	} {
		got := emptyCheckOf(t, `{app="a"} | level="error"`, `{"levels":{"lines":3,"with_level":3,"name":"level","values":`+values+`,"filters":{"error":"e","warning":"w"}}}`)
		if strings.Contains(got, "//") || !strings.Contains(got, want) {
			t.Errorf("%s: %q", values, got)
		}
	}
}
