package answerheaders

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

const casesFile = "../../ai-service/tests/fixtures/answer_header_cases.json"

func TestFaultsCases(t *testing.T) {
	raw, err := os.ReadFile(casesFile)
	if err != nil {
		t.Fatal(err)
	}
	var table struct {
		Cases []struct {
			Name    string
			Headers [][2]string
			Body    string
			Faults  int
		}
	}
	if err := json.Unmarshal(raw, &table); err != nil {
		t.Fatal(err)
	}
	if len(table.Cases) < 10 {
		t.Fatalf("%d cases read", len(table.Cases))
	}
	for _, c := range table.Cases {
		h := http.Header{}
		for _, kv := range c.Headers {
			h.Add(kv[0], kv[1])
		}
		if got := Faults(h, []byte(c.Body)); len(got) != c.Faults {
			t.Errorf("%s: %d faults %q, want %d", c.Name, len(got), got, c.Faults)
		}
	}
}

// headerCall is x.Set("Name", …) or x.Add("Name", …): the header's name, and whether x is a response writer's Header()
// (a request's or a held header is a field, not a call).
func headerCall(call *ast.CallExpr) (name string, answers, ok bool) {
	selector, isSelector := call.Fun.(*ast.SelectorExpr)
	if !isSelector || len(call.Args) != 2 || selector.Sel.Name != "Set" && selector.Sel.Name != "Add" {
		return "", false, false
	}
	name, isText := text(call.Args[0])
	if !isText {
		return "", false, false
	}
	if of, isCall := selector.X.(*ast.CallExpr); isCall {
		if header, isSelector := of.Fun.(*ast.SelectorExpr); isSelector {
			answers = header.Sel.Name == "Header"
		}
	}
	return http.CanonicalHeaderKey(name), answers, true
}

func text(e ast.Expr) (string, bool) {
	lit, ok := e.(*ast.BasicLit)
	if !ok || lit.Kind != token.STRING {
		return "", false
	}
	s, err := strconv.Unquote(lit.Value)
	return s, err == nil
}

// sourceFaults is what the calls of a file would send that has Faults, whichever route they answer.
func sourceFaults(file *ast.File, at func(token.Pos) string) (faults []string, cacheControls int) {
	ast.Inspect(file, func(n ast.Node) bool {
		call, ok := n.(*ast.CallExpr)
		if !ok {
			return true
		}
		if selector, ok := call.Fun.(*ast.SelectorExpr); ok && selector.Sel.Name == "Error" && len(call.Args) == 3 {
			if pkg, ok := selector.X.(*ast.Ident); ok && pkg.Name == "http" {
				if body, isText := text(call.Args[1]); isText && json.Valid([]byte(body)) && strings.HasPrefix(body, "{") {
					faults = append(faults, at(call.Pos())+": http.Error sends JSON as text/plain; response.Error names its type")
				}
			}
		}
		name, answers, ok := headerCall(call)
		if !ok || !answers {
			return true
		}
		value, isText := text(call.Args[1])
		switch {
		case name == "Cache-Control":
			cacheControls++
			if !isText || value != "no-store" {
				faults = append(faults, at(call.Pos())+": a Cache-Control that is not no-store")
			}
		case slices.Contains(PageHeaders, name), name == "X-Content-Type-Options", name == "Expires", name == "Pragma":
			faults = append(faults, at(call.Pos())+": "+name+" is the gateway's to send")
		case name == "Content-Type" && isText && strings.HasPrefix(value, "text/") && !strings.Contains(value, "charset=utf-8"):
			faults = append(faults, at(call.Pos())+": "+value+" names no charset")
		}
		return true
	})
	return faults, cacheControls
}

// Every Go source of the services is read, so a new route's answers are held whether or not a test asks the route.
func TestNoServiceSetsAHeaderTheGatewayDoesNotCountOn(t *testing.T) {
	fset := token.NewFileSet()
	files, cacheControls := 0, 0
	err := filepath.WalkDir("../..", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if d.Name() == "testdata" {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		file, err := parser.ParseFile(fset, path, nil, 0)
		if err != nil {
			return err
		}
		files++
		faults, n := sourceFaults(file, func(p token.Pos) string { return fset.Position(p).String() })
		cacheControls += n
		for _, f := range faults {
			t.Error(f)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	// k8s-service's five event streams and the probes
	if files < 300 || cacheControls < 6 {
		t.Fatalf("%d files and %d Cache-Control sets were read: the walk lost some", files, cacheControls)
	}
}

func TestSourceFaults(t *testing.T) {
	src := `package p
func a(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("cache-control", "no-cache")
	w.Header().Add("Cache-Control", value)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Frame-Options", "SAMEORIGIN")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Type", "text/csv")
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	http.Error(w, "{\"detail\":\"no\"}", 401)
	http.Error(w, "no", 401)
	req.Header.Set("Cache-Control", "no-cache")
	req.Header.Set("Content-Type", "text/xml")
}`
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, "a.go", src, 0)
	if err != nil {
		t.Fatal(err)
	}
	faults, cacheControls := sourceFaults(file, func(p token.Pos) string { return strconv.Itoa(fset.Position(p).Line) })
	lines := make([]string, 0, len(faults))
	for _, f := range faults {
		line, _, _ := strings.Cut(f, ":")
		lines = append(lines, line)
	}
	if got := strings.Join(lines, " "); got != "3 4 6 7 8 10" || cacheControls != 3 {
		t.Fatalf("faults on lines %s (%d Cache-Control sets), want 3 4 6 7 8 10 (3): %q", got, cacheControls, faults)
	}
}
