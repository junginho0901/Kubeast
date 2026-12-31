package security

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strings"
	"testing"
)

// The product says with every session token when its person last proved who they are: CreateSessionToken. CreateToken
// and CreateTokenAt say nothing of it and are for tests.
func TestTheProductMakesSessionTokensWithTheirProof(t *testing.T) {
	seen := 0
	err := filepath.WalkDir("../..", func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		set := token.NewFileSet()
		file, err := parser.ParseFile(set, path, nil, 0)
		if err != nil {
			return err
		}
		for _, decl := range file.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			// CreateToken is made of CreateTokenAt
			if ok && filepath.Base(path) == "jwt.go" && fn.Name.Name == "CreateToken" {
				continue
			}
			ast.Inspect(decl, func(n ast.Node) bool {
				sel, ok := n.(*ast.SelectorExpr)
				if !ok {
					return true
				}
				switch sel.Sel.Name {
				case "CreateToken", "CreateTokenAt":
					t.Errorf("%s: %s", set.Position(sel.Pos()), sel.Sel.Name)
				case "CreateSessionToken":
					seen++
				}
				return true
			})
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if seen < 4 {
		t.Errorf("%d calls of CreateSessionToken found: the walk missed the product code", seen)
	}
}
