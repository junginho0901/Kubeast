package main

import (
	"context"
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"net/http"
	"net/http/httptest"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// muxPaths are the paths main.go serves (mux.HandleFunc, mux.Handle).
func muxPaths(t *testing.T) []string {
	t.Helper()
	file, err := parser.ParseFile(token.NewFileSet(), "main.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	var paths []string
	ast.Inspect(file, func(n ast.Node) bool {
		call, ok := n.(*ast.CallExpr)
		if !ok || len(call.Args) != 2 {
			return true
		}
		sel, ok := call.Fun.(*ast.SelectorExpr)
		if !ok || (sel.Sel.Name != "HandleFunc" && sel.Sel.Name != "Handle") {
			return true
		}
		if x, ok := sel.X.(*ast.Ident); !ok || x.Name != "mux" {
			return true
		}
		if lit, ok := call.Args[0].(*ast.BasicLit); ok && lit.Kind == token.STRING {
			p, err := strconv.Unquote(lit.Value)
			if err != nil {
				t.Fatal(err)
			}
			paths = append(paths, p)
		}
		return true
	})
	sort.Strings(paths)
	return paths
}

// Every path of tool-server's server is a read, the tool call (whose body names only the fields of ToolCallRequest) or a
// write that takes no body: a new path fails here until it is one of them.
func TestEveryPathOfTheServerSaysWhatBodyItTakes(t *testing.T) {
	reads := map[string]bool{"/health": true, "/livez": true, "/readyz": true, "/metrics": true, "/tools/list": true}
	bodies := map[string]bool{"/tools/call": true}
	noBodies := map[string]bool{"/internal/invalidate": true}
	paths := muxPaths(t)
	if len(paths) < 7 {
		t.Fatalf("only %v found in main.go", paths)
	}
	for _, p := range paths {
		if !reads[p] && !bodies[p] && !noBodies[p] {
			t.Errorf("%s: a read, a body of its own fields or no body? Add it to one of the three", p)
		}
	}
}

// A tool call naming a field of its own beside name, arguments and masks, or a field masks does not hold, is a 400
// naming it and runs nothing; the arguments are the tool's and take any field, which the tool's own checks read.
func TestAToolCallNamingAFieldItDoesNotReadIsRefused(t *testing.T) {
	ran := false
	tools := map[string]ToolDefinition{"k8s_get_resources": {
		Name: "k8s_get_resources",
		Handler: func(context.Context, map[string]interface{}, http.Header) (string, error) {
			ran = true
			return "", nil
		},
	}}
	call := func(body string) (int, string) {
		rec := httptest.NewRecorder()
		handleCall(rec, httptest.NewRequest(http.MethodPost, "/tools/call", strings.NewReader(body)), tools)
		var answer ToolCallResponse
		_ = json.Unmarshal(rec.Body.Bytes(), &answer)
		return rec.Code, answer.Error
	}
	for body, field := range map[string]string{
		`{"name":"k8s_get_resources","arguments":{"cluster":"c"},"kubeast_unknown_field":1}`:              "kubeast_unknown_field",
		`{"name":"k8s_get_resources","arguments":{"cluster":"c"},"masks":{"key":"k","shown":true}}`:       "shown",
		`{"name":"k8s_get_resources","arguments":{"cluster":"c"},"masks":{"key":"k","table":{}}} {"x":1}`: "",
	} {
		code, text := call(body)
		want := "invalid json: the body holds more than one JSON value"
		if field != "" {
			want = `invalid json: unknown field "` + field + `"`
		}
		if code != http.StatusBadRequest || text != want || ran {
			t.Errorf("%s: %d %q ran=%v, want 400 %q", body, code, text, ran, want)
		}
	}
	// the arguments' own fields and every field of masks are read past the body: the call is refused later, for its cluster
	code, text := call(`{"name":"k8s_get_resources","arguments":{"resource_type":"pods","anything":{"x":1}},"masks":{"key":"k","table":{"email":{"ab":1}},"after":{"email":1},"reveal":true}}`)
	if code != http.StatusBadRequest || text != "cluster is required" || ran {
		t.Fatalf("its own fields: %d %q ran=%v", code, text, ran)
	}
	if code, text := call(`{"name":`); code != http.StatusBadRequest || text != "invalid json" {
		t.Fatalf("not JSON: %d %q", code, text)
	}
}

// The internal invalidation takes no body: a body naming a field is a 400 naming it and drops nothing.
func TestTheInvalidationRefusesAFieldItDoesNotRead(t *testing.T) {
	h := invalidateHandler("an-internal-token-of-32-characters!")
	ask := func(body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, "/internal/invalidate?cluster=c", strings.NewReader(body))
		r.Header.Set("X-Internal-Token", "an-internal-token-of-32-characters!")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	if w := ask(`{"cluster":"c"}`); w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), `unknown field \"cluster\"`) {
		t.Fatalf("a field: %d %s", w.Code, w.Body)
	}
	for _, body := range []string{"", "{}"} {
		if w := ask(body); w.Code != http.StatusNoContent {
			t.Fatalf("%q: %d %s", body, w.Code, w.Body)
		}
	}
}
