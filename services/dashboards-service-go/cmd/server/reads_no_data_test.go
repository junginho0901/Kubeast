package main

import (
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

const modulePath = "github.com/junginho0901/kubeast/services/dashboards-service-go/"

// The server holds no code that reads a metrics, log or trace store: the panels' data is read by k8s-service's query pool
// as the person who looks, which is where a store shared by several clusters is refused for a cluster with no cluster
// value. internal/eval (the dasheval command's store reads) is not among what the server links.
func TestTheServerDoesNotLinkTheStoreReaders(t *testing.T) {
	forbidden := map[string]bool{"internal/eval": true}
	seen := map[string]bool{}
	var walk func(dir string)
	walk = func(dir string) {
		if seen[dir] {
			return
		}
		seen[dir] = true
		entries, err := os.ReadDir(filepath.Join("..", "..", dir))
		if err != nil {
			t.Fatalf("%s: %v", dir, err)
		}
		for _, e := range entries {
			if e.IsDir() || !strings.HasSuffix(e.Name(), ".go") || strings.HasSuffix(e.Name(), "_test.go") {
				continue
			}
			f, err := parser.ParseFile(token.NewFileSet(), filepath.Join("..", "..", dir, e.Name()), nil, parser.ImportsOnly)
			if err != nil {
				t.Fatal(err)
			}
			for _, imp := range f.Imports {
				p, _ := strconv.Unquote(imp.Path.Value)
				if !strings.HasPrefix(p, modulePath) {
					continue
				}
				rel := strings.TrimPrefix(p, modulePath)
				if forbidden[rel] {
					t.Errorf("%s/%s links %s", dir, e.Name(), rel)
				}
				walk(rel)
			}
		}
	}
	walk("cmd/server")
}
