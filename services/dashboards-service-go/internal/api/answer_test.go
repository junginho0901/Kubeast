package api

import (
	"bytes"
	"encoding/json"
	"math/rand"
	"net/http/httptest"
	"strings"
	"testing"
)

// unescapedHTML writes < > & where json.Marshal wrote their escapes inside strings, and nothing else: an escaped
// backslash before u003c, other escapes and the text outside strings stay.
func TestUnescapedHTMLWritesOnlyTheHTMLEscapesAsTheirCharacters(t *testing.T) {
	for _, c := range []struct{ in, want string }{
		{`{"a":"<b> & <>"}`, `{"a":"<b> & <>"}`},
		{`{"a":"\\u003c"}`, `{"a":"\\u003c"}`},
		{`{"a":"\\<"}`, `{"a":"\\<"}`},
		{`{"a":"\"<\""}`, `{"a":"\"<\""}`},
		{`{"a":"' é\n"}`, `{"a":"' é\n"}`},
		{`{"<k":["&",1,true,null]}`, `{"<k":["&",1,true,null]}`},
		{`"\u003`, `"\u003`},
	} {
		if got := string(unescapedHTML([]byte(c.in))); got != c.want {
			t.Errorf("unescapedHTML(%s) = %s, want %s", c.in, got, c.want)
		}
	}
	letters := []rune(`<>&"\abc/` + " é\x01\n")
	rng := rand.New(rand.NewSource(7))
	for i := 0; i < 2000; i++ {
		var s strings.Builder
		for j := rng.Intn(20); j > 0; j-- {
			s.WriteRune(letters[rng.Intn(len(letters))])
		}
		v := map[string]any{s.String(): []string{s.String(), "x"}}
		escaped, _ := json.Marshal(v)
		var plain bytes.Buffer
		enc := json.NewEncoder(&plain)
		enc.SetEscapeHTML(false)
		_ = enc.Encode(v)
		if got, want := string(unescapedHTML(escaped)), strings.TrimSuffix(plain.String(), "\n"); got != want {
			t.Fatalf("%q: unescapedHTML gives %s, the encoder without HTML escapes %s", s.String(), got, want)
		}
	}
}

// writeJSON's answer is application/json with no page header of its own, the encoder's bytes without HTML escapes and its line break.
func TestWriteJSONAnswersWithoutHTMLEscapes(t *testing.T) {
	rec := httptest.NewRecorder()
	writeJSON(rec, 201, map[string]string{"detail": "<b> & </b>"})
	if rec.Code != 201 || rec.Body.String() != `{"detail":"<b> & </b>"}`+"\n" || rec.Header().Get("Content-Type") != "application/json" ||
		rec.Header().Get("X-Content-Type-Options") != "" {
		t.Fatalf("writeJSON = %d %q %v", rec.Code, rec.Body.String(), rec.Header())
	}
	rec = httptest.NewRecorder()
	writeJSON(rec, 200, map[string]any{"bad": func() {}})
	if rec.Code != 500 {
		t.Fatalf("a value JSON cannot hold = %d %s", rec.Code, rec.Body.String())
	}
}
