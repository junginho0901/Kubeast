package grafana

import (
	"encoding/json"
	"testing"
)

// The link texts of a Grafana dashboard that name the point, the row, the time range and the variables come out of an
// import and an export as they went in: the console writes them when the link is followed, never in the stored text.
func TestLinkVariablesSurviveImportAndExport(t *testing.T) {
	raw := mustRead(t, "testdata/link-variables.json")
	first, again, out := importExport(t, "link-variables", raw)
	if diff := diffPaths("", withoutSource(t, first), withoutSource(t, again), 8); len(diff) > 0 {
		t.Errorf("the export imports differently at %v", diff)
	}
	urls := func(b []byte) []string {
		var d struct {
			Links  []struct{ URL string } `json:"links"`
			Panels []struct {
				FieldConfig struct {
					Defaults struct {
						Links []struct {
							Title string `json:"title"`
							URL   string `json:"url"`
						} `json:"links"`
					} `json:"defaults"`
				} `json:"fieldConfig"`
			} `json:"panels"`
		}
		if err := json.Unmarshal(b, &d); err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, l := range d.Links {
			got = append(got, l.URL)
		}
		for _, p := range d.Panels {
			for _, l := range p.FieldConfig.Defaults.Links {
				got = append(got, l.Title, l.URL)
			}
		}
		return got
	}
	want, got := urls(raw), urls(out)
	if len(want) != 7 {
		t.Fatalf("fixture holds %d link texts, want 7", len(want))
	}
	if len(got) != len(want) {
		t.Fatalf("export holds %d link texts, want %d: %v", len(got), len(want), got)
	}
	for i := range want {
		if want[i] != got[i] {
			t.Errorf("link text %d: %q, want %q", i, got[i], want[i])
		}
	}
}
