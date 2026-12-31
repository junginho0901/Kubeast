package logsearch

import (
	"encoding/json"
	"math/rand"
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
		{"tokens as keys, before the store's parser rewrites them", false, []string{`{"sessions":{"xox` + `b-abcdef-ghijklMNOPqrst":1,"kQzVbTnRwYpLmXcD":2,"sk-` + `ant-api03-abcdefgh":3}}`, `{"sessions":{"xox` + `b-abcdef-ghijklMNOPqrst":1,"kQzVbTnRwYpLmXcD":2,"sk-` + `ant-api03-abcdefgh":3}}`},
			[]string{"xoxb", "kQzVb", "sk_ant"}, 3},
		{"the same in the other store", true, []string{`{"glpat` + `-abcdefghij":1,"cGFzc3dvcmQ":2,"ok_ms":1}`, `{"glpat` + `-abcdefghij":1,"cGFzc3dvcmQ":2,"ok_ms":2}`},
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

// A pair counts only when its value holds a character other than punctuation, so what stands before such an "=" is not
// told as a field's name. The encoded texts are made up and put together here from pieces.
func TestLineShapesCountNoPairWithoutAValue(t *testing.T) {
	long, short, word := "YWRtaW46"+"QktvcXI4Rzk", "YWRt"+"aW4", "cGFzc3"+"dvcmQ"
	lines := []string{}
	for _, end := range []string{"=,", "=;", "=]", "='", "=)", "=}", "=:", "=>", "=()", "=[]{}", "='',", "=<>", "=", "=.", "=-", "=_", "=/", "=+"} {
		lines = append(lines, "level=info auth=Basic "+long+end+" status=200")
		lines = append(lines, "level=info auth=Basic "+short+end+" status=200")
	}
	lines = append(lines,
		"username: "+short+"=, password: "+word+"=,",
		"level=info status=200 method=GET path=/api/users took=12ms bytes=1234 username: "+short+"=, password: "+word+"=,",
		"level=info auth=Basic "+long+"== , status=200",
		"level=info status=200 auth=Basic "+long+"=",
		"level=info status=200 note=, extra=;")
	for _, line := range lines {
		s := shapesOfLines(textLines(line, line), false)
		b, _ := json.Marshal(s)
		for _, n := range []string{long, short, word, "note\"", "extra\""} {
			if strings.Contains(string(b), n) {
				t.Errorf("%q: %q is told: %s", line, n, b)
			}
		}
		if strings.Contains(line, "status=") && !strings.Contains(string(b), `"status"`) {
			t.Errorf("%q: the pairs with a value are not told: %s", line, b)
		}
	}
}

// An "=" followed at once by a separator ends a value and starts no pair; a value that only begins unusually is one.
func TestLineShapesCountNoPairThatStartsWithASeparator(t *testing.T) {
	short, word := "YWRt"+"aW4", "cGFzc3"+"dvcmQ"
	for _, sep := range []string{":", ";", ",", ")", "]", "}", ">", "=", "&", "|", "<", "'"} {
		for _, line := range []string{
			"user " + short + "=" + sep + word + "= status=200 took=3ms",
			"level=info status=200 method=GET path=/api/users took=12ms bytes=1234 user " + short + "=" + sep + word + "=",
		} {
			b, _ := json.Marshal(shapesOfLines(textLines(line, line), false))
			if strings.Contains(string(b), short) {
				t.Errorf("%q: %q is told: %s", line, short, b)
			}
		}
	}
	line := `path=/usr x=(a) t=-1 u="a b" k=[1,2]`
	b, _ := json.Marshal(shapesOfLines(textLines(line, line), false))
	for _, name := range []string{"path", "x", "t", "u", "k"} {
		if !strings.Contains(string(b), `"name":"`+name+`"`) {
			t.Errorf("%q: %q is not told: %s", line, name, b)
		}
	}
}

// A letter or a digit of any script makes a value.
func TestLineShapesCountAPairWithALetterOfAnyScript(t *testing.T) {
	line := "사용=가나다 status=200 note=é count=٣"
	s := shapesOfLines(textLines(line, line), false)
	b, _ := json.Marshal(s)
	line2 := "state=정상 status=200"
	s2 := shapesOfLines(textLines(line2, line2), false)
	b2, _ := json.Marshal(s2)
	if s.Logfmt != 2 || !strings.Contains(string(b), `"note"`) || !strings.Contains(string(b), `"count"`) || s2.Logfmt != 2 || !strings.Contains(string(b2), `"state"`) {
		t.Errorf("%s %s", b, b2)
	}
}

// Keys made of random characters are mostly counted, not told. The seed is fixed.
func TestLineShapesCountMostRandomKeys(t *testing.T) {
	const n = 4000
	lower, upper, digits := "abcdefghijklmnopqrstuvwxyz", "ABCDEFGHIJKLMNOPQRSTUVWXYZ", "0123456789"
	for _, c := range []struct {
		name, from string
		most       int // the keys of n that may be told as names
	}{
		{"both cases and digits", lower + upper + digits, n * 5 / 100},
		{"small letters and digits", lower + digits, n * 7 / 100},
		{"small letters", lower, 0},
		{"capitals", upper, 0},
	} {
		r := rand.New(rand.NewSource(1))
		told := 0
		for range n {
			b := []byte{lower[r.Intn(len(lower))]}
			for len(b) < 16 {
				b = append(b, c.from[r.Intn(len(c.from))])
			}
			if c.name == "capitals" {
				b[0] = upper[r.Intn(len(upper))]
			}
			if readsAsName(string(b)) {
				told++
			}
		}
		if told > c.most {
			t.Errorf("%s: %d of %d random keys are told, at most %d", c.name, told, n, c.most)
		}
	}
	if readsAsName("sessions_" + "pvcklvvv" + "xydmatmu") {
		t.Error("a part of 16 small letters is told")
	}
}

// A value that begins with a backslash is no value: what stands before it is not told as a name.
func TestLineShapesCountNoPairWhoseValueBeginsWithABackslash(t *testing.T) {
	line := "YWRtaW4" + `=\r\nHost: cGFzcw=\r\n`
	s := shapesOfLines(textLines(line, line), false)
	b, _ := json.Marshal(s)
	if strings.Contains(string(b), "YWRtaW4") || strings.Contains(string(b), "cGFzcw") {
		t.Errorf("told: %s", b)
	}
}
