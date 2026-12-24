package signallinks

import (
	"encoding/json"
	"strings"
	"testing"
)

const goodValueLink = `{"attribute":"order.id","title":"Order","url":"https://admin.example.com/orders/{{value}}"}`

func TestValueLinksAreHeldToTheRules(t *testing.T) {
	for raw, words := range map[string]string{
		`{"attribute":"order id","title":"Order","url":"https://a.example.com/{{value}}"}`:                            "not an attribute name",
		`{"attribute":"order.id","title":" ","url":"https://a.example.com/{{value}}"}`:                                "title is 1 to 100",
		`{"attribute":"order.id","title":"` + strings.Repeat("x", 101) + `","url":"https://a.example.com/{{value}}"}`: "title is 1 to 100",
		`{"attribute":"order.id","title":"O","url":"javascript:alert(1)//{{value}}"}`:                                 "http(s)",
		`{"attribute":"order.id","title":"O","url":"ftp://a.example.com/{{value}}"}`:                                  "http(s)",
		`{"attribute":"order.id","title":"O","url":"//a.example.com/{{value}}"}`:                                      "http(s)",
		`{"attribute":"order.id","title":"O","url":"https://a.example.com/orders"}`:                                   "once",
		`{"attribute":"order.id","title":"O","url":"https://a.example.com/{{value}}/{{value}}"}`:                      "once",
		`{"attribute":"order.id","title":"O","url":"https://{{value}}.example.com/x"}`:                                "after its host",
		`{"attribute":"order.id","title":"O","url":"https://a.example.com{{value}}"}`:                                 "after its host",
		`{"attribute":"order.id","title":"O","url":"https://a.example.com/{{trace}}"}`:                                "once",
		`{"attribute":"order.id","title":"O","url":"https://user:pw@a.example.com/{{value}}"}`:                        "user information",
		`{"attribute":"order.id","title":"O","url":"https://a.example.com/x y/{{value}}"}`:                            "space or control",
		`{"attribute":"order.id","title":"O","url":"https://a.example.com/x\n/{{value}}"}`:                            "space or control",
	} {
		_, err := Parse(`{"mode":"manual","manual":{"valueLinks":[` + raw + `]}}`)
		if err == nil || !strings.Contains(err.Error(), words) {
			t.Errorf("%s: %v, want an error with %q", raw, err, words)
		}
	}
	var many []string
	for i := 0; i <= MaxValueLinks; i++ {
		many = append(many, goodValueLink)
	}
	if _, err := Parse(`{"mode":"manual","manual":{"valueLinks":[` + strings.Join(many, ",") + `]}}`); err == nil || !strings.Contains(err.Error(), "at most 20") {
		t.Errorf("21 links: %v", err)
	}
	for _, ok := range []string{goodValueLink, `{"attribute":"order.id","title":"O","url":"http://a.example.com/o?id={{value}}&x=1"}`, `{"attribute":"order.id","title":"O","url":"https://a.example.com/#/orders/{{value}}"}`} {
		if _, err := Parse(`{"mode":"manual","manual":{"valueLinks":[` + ok + `]}}`); err != nil {
			t.Errorf("%s: %v", ok, err)
		}
	}
}

func TestValueLinksReachTheLinesAnswerOnlyWhileTheKindAndModeAreOn(t *testing.T) {
	c, err := Parse(`{"mode":"manual","clusters":{"o":"off"},"manual":{"valueLinks":[` + goodValueLink + `]}}`)
	if err != nil {
		t.Fatal(err)
	}
	l := c.For("x", Auto{}, Stores{})
	if !l.SpanToAddress.On || len(l.SpanValues) != 1 || l.SpanValues[0].Title != "Order" {
		t.Fatalf("%+v", l)
	}
	if off := c.For("o", Auto{}, Stores{}); off.SpanToAddress != nil || len(off.SpanValues) != 0 {
		t.Fatalf("a cluster with the mode off: %+v", off)
	}
	k, _ := Parse(`{"mode":"manual","kinds":{"spanToAddress":false},"manual":{"valueLinks":[` + goodValueLink + `]}}`)
	l = k.For("x", Auto{}, Stores{})
	if l.SpanToAddress.On || !strings.Contains(l.SpanToAddress.Reason, "kinds.spanToAddress") || len(l.SpanValues) != 0 {
		t.Fatalf("the kind turned off: %+v", l)
	}
	// auto takes the written value links over the console's rules, and with none written says so
	a, _ := Parse(`{"mode":"auto","manual":{"valueLinks":[` + goodValueLink + `]}}`)
	if al := a.For("x", Auto{Rules: consoleRules}, Stores{}); len(al.SpanValues) != 1 {
		t.Fatalf("auto: %+v", al)
	}
	none := (Config{Mode: ModeManual}).For("x", Auto{}, Stores{})
	if none.SpanToAddress.On || !strings.Contains(none.SpanToAddress.Reason, "manual.valueLinks") {
		t.Fatalf("none written: %+v", none.SpanToAddress)
	}
	b, _ := json.Marshal(l)
	if strings.Contains(string(b), "spanValues") {
		t.Fatalf("an off kind sends its rules: %s", b)
	}
}
