package logsearch

import (
	"encoding/json"
	"strings"
	"testing"
)

// A field's name is told only when it reads as a name: what a line writes as a value, a credential or a random run is
// never one. Every value here is made up.
func TestLineShapesNameNothingThatIsAValueOrACredential(t *testing.T) {
	for _, c := range []struct {
		name   string
		vl     bool
		lines  []string
		never  []string
		hidden int
	}{
		{"an unquoted header value", false, []string{`level=info msg=auth header=Basic dXNlcjpwYXNzd29yZA==`, `level=info msg=auth header=Basic dXNlcjpwYXNzd29yZA==`},
			[]string{"dXNlcjpwYXNzd29yZA"}, 0},
		{"encoded values after colons", false, []string{`username: YWRtaW4= password: cGFzc3dvcmQ=`, `username: YWRtaW4= password: cGFzc3dvcmQ=`},
			[]string{"YWRtaW4", "cGFzc3dvcmQ"}, 0},
		{"one line of its kind", false, []string{`first_one=1 second=2`, `hello there`},
			[]string{"first_one", "second"}, 2},
		{"tokens as keys, before the store's parser rewrites them", false, []string{`{"sessions":{"xoxb-abcdef-ghijklMNOPqrst":1,"kQzVbTnRwYpLmXcD":2,"sk-ant-api03-abcdefgh":3}}`, `{"sessions":{"xoxb-abcdef-ghijklMNOPqrst":1,"kQzVbTnRwYpLmXcD":2,"sk-ant-api03-abcdefgh":3}}`},
			[]string{"xoxb", "kQzVb", "sk_ant"}, 3},
		{"the same in the other store", true, []string{`{"glpat-abcdefghij":1,"cGFzc3dvcmQ":2,"ok_ms":1}`, `{"glpat-abcdefghij":1,"cGFzc3dvcmQ":2,"ok_ms":2}`},
			[]string{"glpat", "cGFzc3dvcmQ"}, 2},
		{"a user's name one line has", true, []string{`{"quota":{"alice.kim":1}}`, `{"quota":{"bob_lee":2}}`, `{"quota":{"carol":2}}`},
			[]string{"alice", "bob", "carol"}, 3},
		{"a very long name", false, []string{`{"a_name_that_goes_on_and_on_and_on_for_ever":1}`, `{"a_name_that_goes_on_and_on_and_on_for_ever":1}`},
			[]string{"for_ever"}, 1},
	} {
		s := shapesOfLines(textLines(c.lines...), c.vl)
		b, _ := json.Marshal(s)
		for _, n := range c.never {
			if strings.Contains(string(b), n) {
				t.Errorf("%s: %q is told: %s", c.name, n, b)
			}
		}
		if s.Hidden != c.hidden {
			t.Errorf("%s: hidden %d, want %d: %s", c.name, s.Hidden, c.hidden, b)
		}
	}
}

func TestLineShapesKeepOrdinaryNames(t *testing.T) {
	line := `{"requestBodyBytesSent":1,"http2MaxStreams":2,"upstream_response_time":3,"k8s.pod.name":"a","URL":"b","@timestamp":"c","userID":4,"took_ms":5}`
	s := shapesOfLines(textLines(line, line), true)
	if len(s.Fields) != 8 || s.Hidden != 0 {
		b, _ := json.Marshal(s)
		t.Fatal(string(b))
	}
}
