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
