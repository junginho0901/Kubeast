package grafana

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// Panels that share an id are named p1, p1-2, p1-3 … in their order, a name another panel's title gave is passed over,
// and the queries without a refId of a panel take the first free names from A on.
func TestPanelAndQueryNamesTakeTheFirstFreeOnes(t *testing.T) {
	raw := []byte(`{"title":"T","schemaVersion":39,"panels":[{"id":1},{"id":1},{"title":"p1 3"},{"id":1},{"id":1},` +
		`{"id":7,"type":"timeseries","targets":[{"expr":"a"},{"refId":"A","expr":"b"},{"expr":"c"},{"refId":"C","expr":"d"},{"expr":"e"}]}]}`)
	d, _, err := Import(raw)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, it := range d.Spec.Layout.Items {
		names = append(names, it.Panel)
	}
	if want := []string{"p1", "p1-2", "p1-3", "p1-4", "p1-5", "p7"}; !slices.Equal(names, want) {
		t.Fatalf("panel names %v, want %v", names, want)
	}
	var refs []string
	for _, q := range d.Spec.Panels["p7"].Queries {
		refs = append(refs, q.RefID)
	}
	if want := []string{"B", "A", "D", "C", "E"}; !slices.Equal(refs, want) {
		t.Fatalf("refIds %v, want %v", refs, want)
	}
}

// Many panels of one id, and many queries of one panel without a refId, are named in one pass each.
func TestManyPanelsOfOneIdAreNamedInOrder(t *testing.T) {
	const n = 50000
	raw := []byte(`{"title":"T","schemaVersion":39,"panels":[` + strings.TrimSuffix(strings.Repeat(`{"id":1},`, n), ",") + `]}`)
	d, _, err := Import(raw)
	if err != nil {
		t.Fatal(err)
	}
	items := d.Spec.Layout.Items
	if len(items) != n || items[0].Panel != "p1" || items[n-1].Panel != fmt.Sprintf("p1-%d", n) {
		t.Fatalf("%d panels, first %q, last %q", len(items), items[0].Panel, items[len(items)-1].Panel)
	}
	targets := strings.TrimSuffix(strings.Repeat(`{"expr":"up"},`, 3000), ",")
	d, _, err = Import([]byte(`{"title":"T","schemaVersion":39,"panels":[{"id":1,"type":"timeseries","targets":[` + targets + `]}]}`))
	if err != nil {
		t.Fatal(err)
	}
	qs := d.Spec.Panels["p1"].Queries
	if len(qs) != 3000 || qs[0].RefID != "A" || qs[2999].RefID != refID(2999) {
		t.Fatalf("%d queries, first %q, last %q", len(qs), qs[0].RefID, qs[len(qs)-1].RefID)
	}
}

// A library panel referenced by many panels, or a schema v2 element placed by many layout items, is written out once
// for each: past model.MaxStoredBytes the import stops with a *TooLargeError, and fewer references import.
func TestADefinitionWrittenOutPastTheStoredCapStopsTheImport(t *testing.T) {
	content := strings.Repeat("x", 100<<10)
	classic := func(refs int) []byte {
		panels := make([]string, refs)
		for i := range panels {
			panels[i] = fmt.Sprintf(`{"id":%d,"gridPos":{"x":0,"y":%d,"w":1,"h":1},"libraryPanel":{"uid":"big","name":"Big"}}`, i+1, i)
		}
		return []byte(`{"title":"Many","schemaVersion":39,"__elements":{"big":{"uid":"big","name":"Big","kind":1,` +
			`"model":{"type":"text","title":"Big","options":{"content":"` + content + `"}}}},"panels":[` + strings.Join(panels, ",") + `]}`)
	}
	v2 := func(refs int) []byte {
		items := make([]string, refs)
		for i := range items {
			items[i] = fmt.Sprintf(`{"kind":"GridLayoutItem","spec":{"x":0,"y":%d,"width":1,"height":1,"element":{"kind":"ElementReference","name":"big"}}}`, i)
		}
		return []byte(`{"apiVersion":"dashboard.grafana.app/v2","kind":"Dashboard","metadata":{"name":"many"},"spec":{"title":"Many",` +
			`"elements":{"big":{"kind":"Panel","spec":{"id":1,"title":"Big","vizConfig":{"kind":"VizConfig","group":"text","spec":{"options":{"content":"` +
			content + `"}}}}}},"layout":{"kind":"GridLayout","spec":{"items":[` + strings.Join(items, ",") + `]}}}}`)
	}
	for _, form := range []struct {
		name string
		raw  func(int) []byte
	}{{"classic", classic}, {"v2", v2}} {
		if d, _, err := Import(form.raw(30)); err != nil || len(d.Spec.Panels) != 30 {
			t.Errorf("%s, 30 references: %v", form.name, err)
		}
		var tooLarge *TooLargeError
		_, _, err := Import(form.raw(400))
		if !errors.As(err, &tooLarge) || tooLarge.Max != model.MaxStoredBytes || tooLarge.Bytes <= model.MaxStoredBytes ||
			tooLarge.Bytes > model.MaxStoredBytes+200<<10 {
			t.Errorf("%s, 400 references: %v (%+v), want a *TooLargeError at the first reference past the cap", form.name, err, tooLarge)
		}
	}
}

// An import whose context is done stops with the context's error, the classic form and the schema v2 one.
func TestAnImportStopsWhenItsContextIsDone(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	for _, f := range []string{"edge-cases.json", "grafana-13.3.0-v2/native/v2-features.v2.json"} {
		if _, _, err := ImportContext(ctx, load(t, f)); !errors.Is(err, context.Canceled) {
			t.Errorf("%s with a cancelled context: %v, want %v", f, err, context.Canceled)
		}
		if _, _, err := ImportContext(context.Background(), load(t, f)); err != nil {
			t.Errorf("%s: %v", f, err)
		}
	}
}
