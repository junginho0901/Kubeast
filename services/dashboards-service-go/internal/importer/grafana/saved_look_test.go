package grafana

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// The exported files of saved dashboards stay as they are. testdata/saved-look/ holds dashboards as they were stored
// (<name>.stored.json) and, for each of the four formats, the file and the report its export gave. The Grafana ones are
// also imported again from their source file, which has to export the same. These tests only read: after a change that
// is meant, write the baseline again and read its diff.
//
//	KUBEAST_WRITE_SAVED_LOOK=1 go test ./internal/importer/grafana -run TestSavedLookWrite
//
// That writes the exports only. The stored dashboards are kept as the importer of their day made them
// (KUBEAST_ADD_SAVED_LOOK=1 writes those that are not there yet, and nothing over one that is).
//
// The frontend draws the panels of the same stored files (frontend/src/modules/dashboards/savedLook).

const savedLookDir = "testdata/saved-look"

// savedSources is the source file of each stored dashboard that came from Grafana; kubeast-made has none, its stored file
// is written by hand.
var savedSources = map[string]func(*testing.T) []byte{
	"classic-public": func(t *testing.T) []byte { return mustRead(t, "testdata/corpus/dotdc/k8s-views-pods.json") },
	"library-panels": func(t *testing.T) []byte { return mustRead(t, "testdata/library-panels.json") },
	"v2-public":      func(t *testing.T) []byte { return pairV2(t, corpusPairs(t), "kube-prometheus__pod-total") },
	"v2-features":    func(t *testing.T) []byte { return pairV2(t, nativePairs(t), "v2-features") },
}

func pairV2(t *testing.T, pairs []pair, name string) []byte {
	t.Helper()
	for _, p := range pairs {
		if filepath.Base(p.name) == name {
			return p.v2
		}
	}
	t.Fatalf("no v2 sample %s", name)
	return nil
}

var savedFormats = []struct {
	name  string
	write func(*model.Dashboard) ([]byte, *ExportReport, error)
}{{"classic", Export}, {"classic-shared", ExportShared}, {"v2", ExportV2}, {"v2-shared", ExportV2Shared}}

// savedExports is what each format gives for d, by the baseline file it is kept in: the file, and its report (or why
// there is no file).
func savedExports(t *testing.T, name string, d *model.Dashboard) map[string][]byte {
	t.Helper()
	out := map[string][]byte{}
	reports := map[string]any{}
	for _, f := range savedFormats {
		file, rep, err := f.write(d)
		if err != nil {
			reports[f.name] = map[string]string{"error": err.Error()}
			continue
		}
		out[name+"."+f.name+".json"] = file
		reports[f.name] = inOrder(rep)
	}
	b, err := json.MarshalIndent(reports, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	out[name+".reports.json"] = append(b, '\n')
	return out
}

func readStored(t *testing.T, name string) *model.Dashboard {
	t.Helper()
	var d model.Dashboard
	if err := json.Unmarshal(mustRead(t, filepath.Join(savedLookDir, name+".stored.json")), &d); err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	return &d
}

func savedNames() []string {
	names := []string{"kubeast-made"}
	for n := range savedSources {
		names = append(names, n)
	}
	slices.Sort(names)
	return names
}

func compareSaved(t *testing.T, got map[string][]byte) {
	t.Helper()
	for file, b := range got {
		want, err := os.ReadFile(filepath.Join(savedLookDir, file))
		if err != nil {
			t.Errorf("%s: no baseline: %v", file, err)
			continue
		}
		if bytes.Equal(want, b) {
			continue
		}
		at := 0
		for at < len(want) && at < len(b) && want[at] == b[at] {
			at++
		}
		from := max(0, at-80)
		t.Errorf("%s: the export changed at byte %d\nkept:  %q\nwritten now: %q", file, at, want[from:min(len(want), at+120)], b[from:min(len(b), at+120)])
	}
}

func TestSavedLook_StoredDashboardsExportTheSame(t *testing.T) {
	files := map[string]bool{}
	for _, name := range savedNames() {
		got := savedExports(t, name, readStored(t, name))
		compareSaved(t, got)
		files[name+".stored.json"] = true
		for f := range got {
			files[f] = true
		}
	}
	entries, err := os.ReadDir(savedLookDir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if !files[e.Name()] {
			t.Errorf("%s is a baseline no export is compared with", e.Name())
		}
	}
}

func TestSavedLook_ImportedAgainExportsTheSame(t *testing.T) {
	for name, source := range savedSources {
		d, _, err := ImportWith(t.Context(), source(t), nil)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		compareSaved(t, savedExports(t, name, asStored(t, d)))
		// and is stored as the kept one: an importer that writes something new into a dashboard shows here, not in its export alone
		if !bytes.Equal(storedBytes(t, source(t)), mustRead(t, filepath.Join(savedLookDir, name+".stored.json"))) {
			t.Errorf("%s: the importer stores the dashboard differently from the kept one", name)
		}
	}
}
