package grafana

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

var update = flag.Bool("update", false, "rewrite testdata/corpus/SUMMARY.txt")

// CorpusFiles lists the published dashboards in testdata/corpus (see its
// SOURCES.md), relative to the package directory.
func corpusFiles(t *testing.T) []string {
	t.Helper()
	files, err := filepath.Glob("testdata/corpus/*/*.json")
	if err != nil || len(files) == 0 {
		t.Fatalf("no corpus files: %v", err)
	}
	sort.Strings(files)
	return files
}

// droppable: Grafana's database id and save counter, and the envelope Grafana
// 12+ wraps a served dashboard in (its instance record; source.raw keeps it).
var droppable = map[string]bool{"id": true, "version": true, "apiVersion": true, "kind": true, "metadata": true, "status": true}

// TestCorpus imports every published dashboard: each must import, validate,
// account for every key it has, give the same bytes twice and drop nothing but
// Grafana's database id and save counter. SUMMARY.txt records what each one
// needed, so a change in what the importer keeps, adjusts or cannot draw shows
// in review.
func TestCorpus(t *testing.T) {
	var summary bytes.Buffer
	unsupported := map[string]int{}
	// the override properties and the panels' own draw settings the corpus sets, by key: the frontend's
	// overrideKeysDrawn.test.ts holds each to the keys it draws or lists as not drawn
	settings := map[string]int{}
	for _, f := range corpusFiles(t) {
		name := strings.TrimPrefix(f, "testdata/corpus/")
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		d, rep, err := Import(raw)
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		if probs := model.Validate(d); len(probs) != 0 {
			t.Errorf("%s: not valid: %v", name, probs)
		}
		missing, err := unaccounted(raw, rep)
		if err != nil {
			t.Fatal(err)
		}
		if len(missing) != 0 {
			t.Errorf("%s: keys read by nobody (lost on import): %v", name, missing)
		}
		for _, p := range rep.Dropped {
			if !droppable[p] {
				t.Errorf("%s: dropped %s; only Grafana's database id, save counter and resource envelope may be dropped", name, p)
			}
		}
		first, _ := json.Marshal(d)
		again, _, _ := Import(raw)
		second, _ := json.Marshal(again)
		if !bytes.Equal(first, second) {
			t.Errorf("%s: importing twice gives different bytes", name)
		}
		for _, u := range rep.Unsupported {
			unsupported[u.Reason]++
		}
		for _, p := range d.Spec.Panels {
			for _, o := range p.Overrides {
				for k := range o.Set {
					settings["override\t"+k]++
				}
			}
			var custom map[string]json.RawMessage
			_ = json.Unmarshal(p.Ext["fieldConfig.defaults.custom"], &custom)
			for k := range custom {
				settings["custom\t"+k]++
			}
		}
		fmt.Fprintf(&summary, "%s\tpanels %d\tpreserved %d\tadjusted %d\tunsupported %d\n",
			name, rep.Panels, len(rep.Preserved), len(rep.Adjusted), len(rep.Unsupported))
	}
	reasons := make([]string, 0, len(unsupported))
	for r := range unsupported {
		reasons = append(reasons, r)
	}
	sort.Strings(reasons)
	for _, r := range reasons {
		fmt.Fprintf(&summary, "unsupported\t%d\t%s\n", unsupported[r], r)
	}
	keysSorted := make([]string, 0, len(settings))
	for k := range settings {
		keysSorted = append(keysSorted, k)
	}
	sort.Strings(keysSorted)
	for _, k := range keysSorted {
		fmt.Fprintf(&summary, "setting\t%s\t%d\n", k, settings[k])
	}
	const golden = "testdata/corpus/SUMMARY.txt"
	if *update {
		if err := os.WriteFile(golden, summary.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(golden)
	if err != nil {
		t.Fatalf("%v (write it with go test -run TestCorpus -update)", err)
	}
	if !bytes.Equal(want, summary.Bytes()) {
		t.Errorf("%s differs from this run (rewrite it with go test -run TestCorpus -update and review the diff)", golden)
		wantLines, gotLines := strings.Split(string(want), "\n"), strings.Split(summary.String(), "\n")
		for i := 0; i < max(len(wantLines), len(gotLines)); i++ {
			var w, g string
			if i < len(wantLines) {
				w = wantLines[i]
			}
			if i < len(gotLines) {
				g = gotLines[i]
			}
			if w != g {
				t.Errorf("line %d:\n  file %s\n  run  %s", i+1, w, g)
			}
		}
	}
}
