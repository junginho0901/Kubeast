package grafana

import (
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// drawnKinds are the panel kinds the screens draw (frontend/src/modules/dashboards/model.ts DRAWN_KINDS), each a kind
// of the model.
func drawnKinds(t *testing.T) map[string]bool {
	t.Helper()
	src, err := os.ReadFile("../../../../../frontend/src/modules/dashboards/model.ts")
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`DRAWN_KINDS = \[([^\]]*)\]`).FindSubmatch(src)
	if m == nil {
		t.Fatal("no DRAWN_KINDS in the screens' model")
	}
	out := map[string]bool{}
	for _, q := range regexp.MustCompile(`'([a-zA-Z-]+)'`).FindAllSubmatch(m[1], -1) {
		kind := string(q[1])
		if !model.PanelKinds[kind] {
			t.Errorf("the screens draw %q, which the model does not hold", kind)
		}
		out[kind] = true
	}
	return out
}

// The panels the screens do not draw yet: the corpus counted by kind (the count the release notes give), and none of
// the Tempo and Loki panels the screens now draw.
func TestThePanelsTheScreensDoNotDrawYet(t *testing.T) {
	drawn := drawnKinds(t)
	if len(drawn) < 18 || !drawn["nativehistogram"] || !drawn["traces"] || !drawn["heatmap"] || !drawn["histogram"] || !drawn["barchart"] || !drawn["piechart"] {
		t.Fatalf("the screens draw %v, want at least the seventeen kinds with traces, heatmap, histogram, barchart and piechart", drawn)
	}
	notDrawn, panels := map[string]int{}, 0
	for _, f := range append(corpusFiles(t), tempoLoki) {
		d, _, err := Import(mustRead(t, f))
		if err != nil {
			t.Fatalf("%s: %v", f, err)
		}
		for _, p := range d.Spec.Panels {
			panels++
			if !drawn[p.Kind] {
				notDrawn[p.Kind]++
				if f == tempoLoki {
					t.Errorf("%s: a %s panel is not drawn", f, p.Kind)
				}
			}
		}
	}
	var kinds []string
	total := 0
	for k, n := range notDrawn {
		kinds = append(kinds, k)
		total += n
	}
	sort.Strings(kinds)
	var parts []string
	for _, k := range kinds {
		parts = append(parts, k+" "+strconv.Itoa(notDrawn[k]))
	}
	t.Logf("panels %d, not drawn %d (%s)", panels, total, strings.Join(parts, ", "))
}

// A kind the model holds under its own name and the screens do not draw is in the report's not drawn list, in both
// document formats: NotDrawnKinds is exactly the difference between the two lists.
func TestAnImportCountsTheKindsTheScreensDoNotDraw(t *testing.T) {
	drawn := drawnKinds(t)
	for kind := range model.PanelKinds {
		if want := kind != model.Unsupported && !drawn[kind]; model.NotDrawnKinds[kind] != want {
			t.Errorf("NotDrawnKinds[%q] = %v, want %v", kind, model.NotDrawnKinds[kind], want)
		}
	}
	for kind := range model.NotDrawnKinds {
		if !model.PanelKinds[kind] {
			t.Errorf("NotDrawnKinds holds %q, which the model does not", kind)
		}
		classic := `{"title":"n","panels":[{"id":1,"type":"` + kind + `","title":"a","gridPos":{"x":0,"y":0,"w":12,"h":8}},` +
			`{"id":2,"type":"stat","title":"b","gridPos":{"x":12,"y":0,"w":12,"h":8}}]}`
		v2 := `{"apiVersion":"dashboard.grafana.app/v2","kind":"Dashboard","metadata":{"name":"n"},"spec":{"title":"n",` +
			`"elements":{"panel-1":{"kind":"Panel","spec":{"id":1,"title":"a","vizConfig":{"kind":"VizConfig","group":"` + kind + `","version":"13.3.0","spec":{}}}}},` +
			`"layout":{"kind":"GridLayout","spec":{"items":[{"kind":"GridLayoutItem","spec":{"x":0,"y":0,"width":12,"height":8,"element":{"kind":"ElementReference","name":"panel-1"}}}]}}}}`
		for name, raw := range map[string]string{"classic": classic, "v2": v2} {
			d, r, err := Import([]byte(raw))
			if err != nil {
				t.Fatalf("%s %s: %v", name, kind, err)
			}
			if len(r.Unsupported) != 1 || !strings.Contains(r.Unsupported[0].Reason, kind+" panels are kept but not drawn yet") {
				t.Errorf("%s %s: not drawn %v, want the one %s panel", name, kind, r.Unsupported, kind)
			}
			kept := 0
			for _, p := range d.Spec.Panels {
				if p.Kind == kind {
					kept++
				}
			}
			if kept != 1 {
				t.Errorf("%s %s: %d panels keep the kind, want 1", name, kind, kept)
			}
		}
	}
}
