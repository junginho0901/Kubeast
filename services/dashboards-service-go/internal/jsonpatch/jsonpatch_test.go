package jsonpatch

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
)

func ops(t *testing.T, raw string) []Operation {
	t.Helper()
	var out []Operation
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// same compares two JSON texts as values.
func same(t *testing.T, got []byte, want string) {
	t.Helper()
	g, err := decode(got)
	if err != nil {
		t.Fatalf("%s is not JSON: %v", got, err)
	}
	w, err := decode([]byte(want))
	if err != nil {
		t.Fatal(err)
	}
	if !equal(g, w) {
		t.Fatalf("got %s, want %s", got, want)
	}
}

// The examples of RFC 6902 Appendix A that succeed.
func TestTheRFCsExamplesApply(t *testing.T) {
	for _, c := range []struct{ name, doc, patch, want string }{
		{"A.1 add an object member", `{"foo":"bar"}`, `[{"op":"add","path":"/baz","value":"qux"}]`, `{"baz":"qux","foo":"bar"}`},
		{"A.2 add an array element", `{"foo":["bar","baz"]}`, `[{"op":"add","path":"/foo/1","value":"qux"}]`, `{"foo":["bar","qux","baz"]}`},
		{"A.3 remove an object member", `{"baz":"qux","foo":"bar"}`, `[{"op":"remove","path":"/baz"}]`, `{"foo":"bar"}`},
		{"A.4 remove an array element", `{"foo":["bar","qux","baz"]}`, `[{"op":"remove","path":"/foo/1"}]`, `{"foo":["bar","baz"]}`},
		{"A.5 replace a value", `{"baz":"qux","foo":"bar"}`, `[{"op":"replace","path":"/baz","value":"boo"}]`, `{"baz":"boo","foo":"bar"}`},
		{"A.6 move a value", `{"foo":{"bar":"baz","waldo":"fred"},"qux":{"corge":"grault"}}`, `[{"op":"move","from":"/foo/waldo","path":"/qux/thud"}]`,
			`{"foo":{"bar":"baz"},"qux":{"corge":"grault","thud":"fred"}}`},
		{"A.7 move an array element", `{"foo":["all","grass","cows","eat"]}`, `[{"op":"move","from":"/foo/1","path":"/foo/3"}]`, `{"foo":["all","cows","eat","grass"]}`},
		{"A.8 test a value", `{"baz":"qux","foo":["a",2,"c"]}`, `[{"op":"test","path":"/baz","value":"qux"},{"op":"test","path":"/foo/1","value":2}]`, `{"baz":"qux","foo":["a",2,"c"]}`},
		{"A.10 add a nested member object", `{"foo":"bar"}`, `[{"op":"add","path":"/child","value":{"grandchild":{}}}]`, `{"foo":"bar","child":{"grandchild":{}}}`},
		{"A.14 ~ escape ordering", `{"/":9,"~1":10}`, `[{"op":"test","path":"/~01","value":10}]`, `{"/":9,"~1":10}`},
		{"A.16 add an array value", `{"foo":["bar"]}`, `[{"op":"add","path":"/foo/-","value":["abc","def"]}]`, `{"foo":["bar",["abc","def"]]}`},
		{"copy", `{"a":{"b":1}}`, `[{"op":"copy","from":"/a","path":"/c"},{"op":"replace","path":"/c/b","value":2}]`, `{"a":{"b":1},"c":{"b":2}}`},
		{"replace the whole document", `{"a":1}`, `[{"op":"replace","path":"","value":[1]}]`, `[1]`},
		{"a null value", `{"a":1}`, `[{"op":"add","path":"/b","value":null}]`, `{"a":1,"b":null}`},
		{"numbers keep their text", `{"a":1.50}`, `[{"op":"add","path":"/b","value":10000000000000000000000}]`, `{"a":1.5,"b":1e22}`},
	} {
		t.Run(c.name, func(t *testing.T) {
			got, err := Apply([]byte(c.doc), ops(t, c.patch))
			if err != nil {
				t.Fatal(err)
			}
			same(t, got, c.want)
		})
	}
}

func TestANumberKeepsTheDigitsItWasWrittenWith(t *testing.T) {
	got, err := Apply([]byte(`{"a":0.1000000000000000055511151231257827}`), ops(t, `[{"op":"add","path":"/b","value":12345678901234567890}]`))
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"a":0.1000000000000000055511151231257827,"b":12345678901234567890}`; string(got) != want {
		t.Fatalf("got %s, want %s", got, want)
	}
}

// What RFC 6902 says is an error, and what this package refuses besides: the index of the operation and the reason.
func TestAnOperationThatCannotApplyIsAnErrorAndChangesNothing(t *testing.T) {
	doc := `{"foo":"bar","list":[1,2],"obj":{"x":1}}`
	for _, c := range []struct{ name, patch, reason string }{
		{"A.9 a test that fails", `[{"op":"test","path":"/foo","value":"baz"}]`, "test failed"},
		{"A.12 add to a member that is not there", `[{"op":"add","path":"/baz/bat","value":"qux"}]`, `nothing is at "/baz"`},
		{"A.15 a number is not a string", `[{"op":"test","path":"/foo","value":1}]`, "test failed"},
		{"remove what is not there", `[{"op":"remove","path":"/nope"}]`, `nothing is at "/nope"`},
		{"replace what is not there", `[{"op":"replace","path":"/nope","value":1}]`, `nothing is at "/nope"`},
		{"an index past the end", `[{"op":"add","path":"/list/3","value":1}]`, "past the array's end"},
		{"a leading zero", `[{"op":"remove","path":"/list/01"}]`, "not an array index"},
		{"a dash to remove", `[{"op":"remove","path":"/list/-"}]`, "not an array index"},
		{"a member of a string", `[{"op":"add","path":"/foo/x","value":1}]`, "not inside an object or an array"},
		{"no value", `[{"op":"add","path":"/x"}]`, "add needs a value"},
		{"no op", `[{"path":"/x","value":1}]`, "op is required"},
		{"an op that is none", `[{"op":"merge","path":"/x","value":1}]`, `op "merge" is none of`},
		{"a path that is no pointer", `[{"op":"add","path":"x","value":1}]`, "is not a JSON Pointer"},
		{"a ~ that is no escape", `[{"op":"add","path":"/a~2","value":1}]`, "has a ~"},
		{"move inside itself", `[{"op":"move","from":"/obj","path":"/obj/y"}]`, "inside itself"},
		{"the whole document removed", `[{"op":"remove","path":""}]`, "cannot be removed"},
		{"the second fails after the first", `[{"op":"add","path":"/ok","value":1},{"op":"remove","path":"/nope"}]`, "operation 1:"},
	} {
		t.Run(c.name, func(t *testing.T) {
			_, err := Apply([]byte(doc), ops(t, c.patch))
			var pe *Error
			if !errors.As(err, &pe) {
				t.Fatalf("err = %v, want a patch Error", err)
			}
			if !strings.Contains(err.Error(), c.reason) {
				t.Fatalf("err = %q, want it to say %q", err, c.reason)
			}
		})
	}
	if _, err := Apply([]byte(`{"a":`), nil); err == nil {
		t.Fatal("a document that is not JSON applied")
	}
	long := make([]Operation, MaxOperations+1)
	if _, err := Apply([]byte(`{}`), long); err == nil || !strings.Contains(err.Error(), "at most") {
		t.Fatalf("%d operations: err = %v", len(long), err)
	}
}

func TestTheDocumentGivenIsNotChanged(t *testing.T) {
	doc := []byte(`{"a":{"b":[1,2]}}`)
	before := string(doc)
	if _, err := Apply(doc, ops(t, `[{"op":"remove","path":"/a/b/0"},{"op":"add","path":"/c","value":1}]`)); err != nil {
		t.Fatal(err)
	}
	if string(doc) != before {
		t.Fatalf("the document became %s", doc)
	}
}

// The size ApplyWithin keeps is the document's length as Apply writes it, after every kind of operation.
func TestTheSizeKeptIsTheDocumentsLengthAfterEachOperation(t *testing.T) {
	doc := `{"a":{"b":[1,"two",null,true]},"s":"q\"uote\\ <b>&amp; tab\t nl\n bell\u0007 ü 한 😀  ","n":1.50,"e":{}}`
	patch := ops(t, `[
		{"op":"add","path":"/new","value":{"k":["v",2]}},
		{"op":"add","path":"/a/b/1","value":"in"},
		{"op":"add","path":"/a/b/-","value":false},
		{"op":"add","path":"/e/only","value":1},
		{"op":"add","path":"/a","value":{"b":[3]}},
		{"op":"replace","path":"/a/b/0","value":"three"},
		{"op":"replace","path":"/s","value":"x\u0001y"},
		{"op":"remove","path":"/e/only"},
		{"op":"remove","path":"/new/k/0"},
		{"op":"copy","from":"/new","path":"/new/self"},
		{"op":"copy","from":"/a/b","path":"/a/b/0"},
		{"op":"move","from":"/new/self","path":"/moved"},
		{"op":"move","from":"/a/b/0","path":"/a/b/1"},
		{"op":"move","from":"/moved","path":"/n"},
		{"op":"test","path":"/n/k/0","value":2},
		{"op":"move","from":"/a","path":""},
		{"op":"add","path":"","value":{"z":["after the root"]}}
	]`)
	root, err := decode([]byte(doc))
	if err != nil {
		t.Fatal(err)
	}
	p := &patcher{root: root, size: size(root), max: 1 << 20}
	for i, op := range patch {
		if err := p.apply(op); err != nil {
			t.Fatalf("operation %d: %v", i, err)
		}
		var out strings.Builder
		enc := json.NewEncoder(&out)
		enc.SetEscapeHTML(false)
		if err := enc.Encode(p.root); err != nil {
			t.Fatal(err)
		}
		if got := len(strings.TrimRight(out.String(), "\n")); p.size != got {
			t.Fatalf("after operation %d (%s %s) the size kept is %d, the document %d bytes: %s", i, op.Op, op.Path, p.size, got, out.String())
		}
	}
}

// A copy whose path is inside its value doubles it: the copy that would pass the bound is refused before it copies,
// and so is any operation that would.
func TestApplyWithinRefusesTheOperationThatWouldPassTheBound(t *testing.T) {
	var copies strings.Builder
	copies.WriteString(`[{"op":"add","path":"/o","value":{"k":"0123456789abcdef"}}`)
	for i := 0; i < 40; i++ {
		fmt.Fprintf(&copies, `,{"op":"copy","from":"/o","path":"/o/c%d"}`, i)
	}
	copies.WriteString(`]`)
	_, err := ApplyWithin([]byte(`{}`), ops(t, copies.String()), 1<<20)
	var pe *Error
	if !errors.As(err, &pe) || !strings.Contains(pe.Reason, "past the 1048576 it may take") {
		t.Fatalf("err = %v, want a refusal past the bound", err)
	}
	// A 24-byte value doubled with each copy: the copy that passes 1 MiB is the 16th (index 16, the add being 0).
	if pe.Index != 16 {
		t.Fatalf("refused at operation %d", pe.Index)
	}
	if _, err := Apply([]byte(`{}`), ops(t, copies.String())[:12]); err != nil {
		t.Fatalf("without a bound the same copies apply: %v", err)
	}
	for _, c := range []struct{ name, doc, patch string }{
		{"an add", `{"a":"` + strings.Repeat("x", 90) + `"}`, `[{"op":"add","path":"/b","value":"` + strings.Repeat("y", 20) + `"}]`},
		{"a replace", `{"a":"x"}`, `[{"op":"replace","path":"/a","value":"` + strings.Repeat("y", 200) + `"}]`},
		{"a move to a longer name", `{"a":"` + strings.Repeat("x", 89) + `"}`, `[{"op":"move","from":"/a","path":"/` + strings.Repeat("b", 20) + `"}]`},
	} {
		if _, err := ApplyWithin([]byte(c.doc), ops(t, c.patch), 100); err == nil || !strings.Contains(err.Error(), "past the 100") {
			t.Fatalf("%s: err = %v, want a refusal past 100 bytes", c.name, err)
		}
	}
	// A document already past the bound may still shrink.
	if got, err := ApplyWithin([]byte(`{"a":"`+strings.Repeat("x", 200)+`","b":1}`), ops(t, `[{"op":"remove","path":"/b"}]`), 100); err != nil || len(got) > 210 {
		t.Fatalf("a shrinking patch: %s %v", got, err)
	}
}

// A copy over a member takes its place: the two are not counted together.
func TestACopyOverAMemberCountsItOnce(t *testing.T) {
	doc := []byte(`{"a":[` + strings.Repeat("0,", 39) + `0],"b":[` + strings.Repeat("0,", 39) + `0]}`)
	ops := []Operation{{Op: "copy", From: "/a", Path: "/b"}}
	if _, err := ApplyBounded(doc, ops, 0, 100); err != nil {
		t.Fatalf("copy over a member = %v", err)
	}
	ops[0].Path = "/c"
	if _, err := ApplyBounded(doc, ops, 0, 100); err == nil {
		t.Fatal("a copy beside it past the values was taken")
	}
}
