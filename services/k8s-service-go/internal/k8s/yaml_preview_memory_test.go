package k8s

import (
	"fmt"
	"runtime"
	"strings"
	"testing"

	"github.com/hexops/gotextdiff"
	"github.com/hexops/gotextdiff/myers"
	"github.com/hexops/gotextdiff/span"
)

// allocatedWhile is what f allocated in all: the diff's search keeps every one of its per-step arrays until it ends, so
// that is also what it held at the end.
func allocatedWhile(f func()) uint64 {
	var a, b runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&a)
	f()
	runtime.ReadMemStats(&b)
	return b.TotalAlloc - a.TotalAlloc
}

func configMapWith(lines func(i int) string, n int) map[string]interface{} {
	var b strings.Builder
	for i := 0; i < n; i++ {
		b.WriteString(lines(i))
		b.WriteString("\n")
	}
	return map[string]interface{}{
		"apiVersion": "v1", "kind": "ConfigMap",
		"metadata": map[string]interface{}{"name": "big", "namespace": "default"},
		"data":     map[string]interface{}{"dashboard.json": b.String()},
	}
}

// A person who pastes a long file into a ConfigMap, or rewrites it whole, asks for a diff whose search the library does
// with a copy of its work array at every step: 7 000 lines added or 3 500 all changed took hundreds of MiB.
func TestPreviewOfAVeryLargeChangeIsBoundedInMemoryAndSaysSo(t *testing.T) {
	const limit = 96 << 20
	small := configMapWith(func(i int) string { return fmt.Sprint("line ", i) }, 5)
	for name, c := range map[string]struct{ from, to map[string]interface{} }{
		"7000 lines added to a small ConfigMap": {small, configMapWith(func(i int) string { return fmt.Sprint("added line ", i) }, 7000)},
		"3500 lines all changed":                {configMapWith(func(i int) string { return fmt.Sprint("old ", i) }, 3500), configMapWith(func(i int) string { return fmt.Sprint("new ", i) }, 3500)},
	} {
		var got *YAMLPreview
		var err error
		// what the library's own diff took on the same two texts, for the record (run with -v)
		from, _ := previewText(c.from, false, false)
		to, _ := previewText(c.to, false, false)
		t.Logf("%s: the whole texts' library diff (what Unified was) allocated %d MiB", name, allocatedWhile(func() { _ = gotextdiff.ToUnified("a", "b", from, myers.ComputeEdits(span.URIFromPath("a"), from, to)) })>>20)
		bytes := allocatedWhile(func() { got, err = previewOf(c.from, c.to, false, false, nil, nil) })
		t.Logf("%s: %d MiB allocated", name, bytes>>20)
		if err != nil {
			t.Fatal(err)
		}
		if bytes > limit {
			t.Fatalf("%s: %d MiB allocated for one preview", name, bytes>>20)
		}
		if !got.TooLarge || got.Diff != "" || got.Unchanged == nil || *got.Unchanged {
			t.Fatalf("%s: a diff too large to work out says so, and is not 'unchanged': %+v", name, got)
		}
		if got.ChangedFrom == 0 && got.ChangedTo == 0 {
			t.Fatalf("%s: it names the lines it did not compare", name)
		}
	}
}
