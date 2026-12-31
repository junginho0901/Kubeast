package grafana

import (
	"encoding/json"
	"os"
	"slices"
	"testing"
)

// The units the import says are converted are the rows of the screens' unit table, both ways.
func TestDrawnUnitsAreTheUnitTable(t *testing.T) {
	src, err := os.ReadFile("../../../../../frontend/src/utils/units.json")
	if err != nil {
		t.Fatal(err)
	}
	var table struct {
		Prefixes []string `json:"prefixes"`
		Units    []struct {
			ID string `json:"id"`
		} `json:"units"`
	}
	if err := json.Unmarshal(src, &table); err != nil {
		t.Fatal(err)
	}
	// no unit at all is drawn too
	rows := map[string]bool{"": true}
	for _, u := range table.Units {
		rows[u.ID] = true
		if !drawnUnits[u.ID] {
			t.Errorf("the screens convert %q, which the import says is not converted", u.ID)
		}
	}
	for id := range drawnUnits {
		if !rows[id] {
			t.Errorf("the import says %q is converted, which the screens' table does not hold", id)
		}
	}
	if !slices.Equal(table.Prefixes, unitPrefixes) {
		t.Errorf("the screens read the prefixes %v, the import %v", table.Prefixes, unitPrefixes)
	}
}

// The import and the screens read the same date formats: unitText.cases.json lists some of each, and both are held to it.
func TestTheDateFormatsTheScreensWrite(t *testing.T) {
	src, err := os.ReadFile("../../../../../frontend/src/utils/unitText.cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases struct {
		Formats struct {
			Written    []string `json:"written"`
			NotWritten []string `json:"notWritten"`
		} `json:"formats"`
	}
	if err := json.Unmarshal(src, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases.Formats.Written) == 0 || len(cases.Formats.NotWritten) == 0 {
		t.Fatal("no formats to compare")
	}
	for _, f := range cases.Formats.Written {
		if !writesMoment(f) {
			t.Errorf("%q is written by the screens, the import says it is not", f)
		}
	}
	for _, f := range cases.Formats.NotWritten {
		if writesMoment(f) {
			t.Errorf("%q is not written by the screens, the import says it is", f)
		}
	}
}
