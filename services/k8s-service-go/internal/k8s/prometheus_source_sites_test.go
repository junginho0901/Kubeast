package k8s

import (
	"context"
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"maps"
	"path"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// emptyImporter gives every import as an empty package: the types of this package's own values still resolve.
type emptyImporter struct{}

func (emptyImporter) Import(p string) (*types.Package, error) {
	pkg := types.NewPackage(p, path.Base(p))
	pkg.MarkComplete()
	return pkg, nil
}

// A promSource says where and how a cluster's metrics are read, what narrows the read included. It is made in the
// places listed here and nowhere else (a literal, new, a var of the type, or a copy of one): whatever every read must
// be held to is set on each of them (or once after them, in getPromSource), so a new one is added to this list only
// with that done.
func TestEveryPlaceThatMakesAPromSourceIsKnown(t *testing.T) {
	want := map[string]int{
		"prometheus_source.go:pickPromSource": 3,
		"prometheus_stores.go:source":         2,
	}
	names, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	fset := token.NewFileSet()
	var files []*ast.File
	for _, name := range names {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(fset, name, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		files = append(files, f)
	}
	info := &types.Info{Types: map[ast.Expr]types.TypeAndValue{}}
	conf := types.Config{Importer: emptyImporter{}, Error: func(error) {}}
	_, _ = conf.Check("k8s", fset, files, info) // errors: what the empty imports leave unresolved
	isSource := func(e ast.Expr) bool {
		named, ok := info.Types[e].Type.(*types.Named)
		return ok && named.Obj().Name() == "promSource"
	}
	got := map[string]int{}
	for _, f := range files {
		name := fset.Position(f.Pos()).Filename
		for _, d := range f.Decls {
			where := name + ":package"
			if fn, ok := d.(*ast.FuncDecl); ok {
				where = name + ":" + fn.Name.Name
			}
			ast.Inspect(d, func(n ast.Node) bool {
				switch n := n.(type) {
				case *ast.CompositeLit:
					if isSource(n) {
						got[where]++
					}
				case *ast.StarExpr: // *src read as a value is a copy
					if info.Types[n].IsValue() && isSource(n) {
						got[where]++
					}
				case *ast.CallExpr:
					if id, ok := n.Fun.(*ast.Ident); ok && id.Name == "new" && len(n.Args) == 1 && isSource(n.Args[0]) {
						got[where]++
					}
				case *ast.ValueSpec:
					if n.Type != nil && isSource(n.Type) {
						got[where]++
					}
				}
				return true
			})
		}
	}
	if !maps.Equal(got, want) {
		t.Fatalf("promSource is made in %v, want %v", got, want)
	}
}

// A read held to namespaces is narrowed to them whichever of the five kinds of store it takes.
func TestEveryKindOfMetricsStoreIsReadWithinTheNamespaces(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "true")
	t.Setenv("PROMETHEUS_DISCOVER", "true")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("PROMETHEUS_NAMESPACE_LABEL", "")
	proxy := &promServiceInfo{Namespace: "monitoring", Name: "prometheus", Port: 9}
	found := &promCache{}
	found.keep(proxy, time.Now())
	stores := promStoresOf("a", []cluster.Store{
		{Signal: cluster.SignalMetrics, Name: "url", Kind: "prometheus", URL: "http://central", ClusterValue: "beta"},
		{Signal: cluster.SignalMetrics, Name: "svc", Kind: "prometheus", Service: "monitoring/thanos:9090"},
	})
	const (
		shared = `up{cluster="beta",namespace="shop"}`
		own    = `up{namespace="shop"}`
	)
	for name, c := range map[string]struct {
		b     *clientBundle
		store string
		want  string
	}{
		"address":          {&clientBundle{id: "a", promExt: &promExternal{baseURL: "http://m", labelValue: "beta"}}, "", shared},
		"Service":          {&clientBundle{id: "a", promSvc: proxy}, "", own},
		"found Service":    {&clientBundle{id: "a", prom: found}, "", own},
		"named by address": {&clientBundle{id: "a", promStores: stores}, "url", shared},
		"named by Service": {&clientBundle{id: "a", promStores: stores}, "svc", own},
	} {
		s := &Service{}
		s.defaultBundle.Store(c.b)
		ctx := WithPromSource(WithPromNamespaces(context.Background(), []string{"shop"}), c.store)
		src := s.getPromSource(ctx)
		if src == nil || src.refused != nil {
			t.Errorf("%s: %+v", name, src)
			continue
		}
		if got, err := src.scoped(ctx, "up"); err != nil || got != c.want {
			t.Errorf("%s: %q %v, want %q", name, got, err, c.want)
		}
	}
}
