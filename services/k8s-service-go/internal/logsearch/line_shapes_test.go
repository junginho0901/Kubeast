package logsearch

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"
)

func textLines(texts ...string) []levelLine {
	var out []levelLine
	for _, t := range texts {
		out = append(out, levelLine{text: t})
	}
	return out
}

func shapeSaid(t *testing.T, s *LineShapes) string {
	t.Helper()
	b, err := json.Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestLineShapesNameTheFieldsAndNoValue(t *testing.T) {
	for _, c := range []struct {
		name  string
		lines []levelLine
		vl    bool
		want  string
	}{
		{"json, nested, loki names", textLines(`{"took":"35ms","size":12,"http":{"status.code":200},"who":"alice"}`, `{"took":"2s","size":7,"http":{"status.code":500},"who":"bob"}`), false,
			`{"json":2,"logfmt":0,"other":0,"fields":[{"name":"http_status_code","kind":"number","in":"json"},{"name":"size","kind":"number","in":"json"},{"name":"took","kind":"duration","in":"json"},{"name":"who","kind":"text","in":"json"}]}`},
		{"logfmt, other names, a store that keeps the dots", textLines(`t.ms=12 größe=1 body.len=4KiB msg="a b c"`, `t.ms=13 body.len=10MB msg="d"`), true,
			`{"json":0,"logfmt":2,"other":0,"fields":[{"name":"body.len","kind":"bytes","in":"logfmt"},{"name":"t.ms","kind":"number","in":"logfmt"},{"name":"msg","kind":"text","in":"logfmt"}]}`},
		{"plain text, a pair in a sentence, empty lines", textLines("요청 처리에 35ms 걸림", "user logged in from the usual place with id=4", "", "   "), false,
			`{"json":0,"logfmt":0,"other":2,"fields":[]}`},
		{"mixed, a kind that differs is text", textLines(`{"n":1}`, `{"n":"many"}`, `a=1 b=2`, `a=3 b=4`, `GET /x 200`), false,
			`{"json":2,"logfmt":2,"other":1,"fields":[{"name":"a","kind":"number","in":"logfmt"},{"name":"b","kind":"number","in":"logfmt"},{"name":"n","kind":"text","in":"json"}]}`},
		{"names that are data are left out", textLines(`{"alice":1,"f47ac10b58cc4372a5670e02b2c3d479":1,"order-20261229":1,"a b":1,"ok":1}`, `{"ok":2,"f47ac10b58cc4372a5670e02b2c3d479":2,"order-20261229":1,"a b":2}`), false,
			`{"json":2,"logfmt":0,"other":0,"fields":[{"name":"ok","kind":"number","in":"json"}],"hidden":4}`},
		{"a number the store keeps beside the line", []levelLine{{field: map[string]string{"dur_s": "0.5", "host": "h-1"}, text: "done"}, {field: map[string]string{"dur_s": "1.5"}}}, true,
			`{"json":0,"logfmt":0,"other":1,"fields":[{"name":"dur_s","kind":"number","in":"field"}]}`},
	} {
		if got := shapeSaid(t, shapesOfLines(c.lines, c.vl)); got != c.want {
			t.Errorf("%s:\n got %s\nwant %s", c.name, got, c.want)
		}
	}
	if got := shapesOfLines([]levelLine{{label: map[string]string{"a": "1"}}}, false); got != nil {
		t.Errorf("lines with no text: %+v", got)
	}
}

// The read of the levels answers the shapes of the same lines, for both kinds of store, and no line's text.
func TestLevelsAnswerTheShapeOfTheLinesOfBothStores(t *testing.T) {
	now := time.Now()
	v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/loki/") {
			_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"streams","result":[{"stream":{"app":"a"},"values":[["1","{\"wait_ms\":12,\"note\":\"hunter2\"}"],["2","{\"wait_ms\":9,\"note\":\"hunter2\"}"]]}]}}`))
			return
		}
		_, _ = w.Write([]byte(lineJSON(now, `wait_ms=12 note=hunter2`) + lineJSON(now, `wait_ms=9 note=hunter2`)))
	})
	loki, err := New(Config{Enabled: true, Backend: "loki", URL: v.srv.URL, Labels: Labels{Namespace: "namespace", Pod: "pod", Container: "container"},
		Clusters: map[string]string{"self": ""}, DefaultRange: time.Hour, MaxRange: time.Hour, MaxLines: 100, Timeout: time.Second, PerUserPerMinute: 9})
	if err != nil {
		t.Fatal(err)
	}
	req := LevelsRequest{LabelsRequest: LabelsRequest{Cluster: "self", Start: now.Add(-time.Hour), End: now}}
	for in, s := range map[string]*Searcher{"json": loki, "logfmt": v.searcher(t, nil)} {
		got, _, _, err := s.Levels(context.Background(), req)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := json.Marshal(got)
		if !strings.Contains(string(b), `{"name":"wait_ms","kind":"number","in":"`+in+`"}`) || strings.Contains(string(b), "hunter2") {
			t.Errorf("%s: %s", in, b)
		}
	}
}

func TestLineShapesNameTwelveFieldsAndCountTheRest(t *testing.T) {
	line := `{"a":1,"b":1,"c":1,"d":1,"e":1,"f":1,"g":1,"h":1,"i":1,"j":1,"k":1,"l":1,"m":1,"n":1,"o":1}`
	if s := shapesOfLines(textLines(line, line), false); len(s.Fields) != 12 || s.More != 3 || s.Hidden != 0 {
		t.Fatalf("%+v", s)
	}
}
