package api

import (
	"encoding/json"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

func tinyPanels(n int) string {
	panels := strings.TrimSuffix(strings.Repeat(`{"type":"timeseries"},`, n), ",")
	return `{"cluster": "c1", "grafana": {"title": "d", "schemaVersion": 36, "panels": [` + panels + `]}}`
}

// A file already past the cap as it was read is refused before the defaults are written into its panels: the size said
// is the size without them.
func TestImportRefusesAnOverCapFileBeforeTheDefaults(t *testing.T) {
	rec := newHarness(t).do(reader, http.MethodPost, "/import/preview", tinyPanels(24800))
	var out struct{ Detail string }
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	said := regexp.MustCompile(`would be (\d+) bytes`).FindStringSubmatch(out.Detail)
	if rec.Code != http.StatusRequestEntityTooLarge || said == nil {
		t.Fatalf("%d %.300s", rec.Code, rec.Body.String())
	}
	if n, _ := strconv.Atoi(said[1]); n > 5_000_000 {
		t.Errorf("%d bytes: the defaults were written first", n)
	}
}

// A file that fits as it is read and not with the defaults is taken without them, by the preview and by the import.
func TestImportTakesAFileTheDefaultsWouldPushPastTheCap(t *testing.T) {
	body := tinyPanels(8331)
	hs := newHarness(t)
	check := func(path string, code int) []byte {
		rec := hs.do(writer, http.MethodPost, path, body)
		got := rec.Body.String()
		if rec.Code != code || !strings.Contains(got, "No Grafana default written (the dashboard would be too large to store)") || strings.Contains(got, "kubeast.filled") {
			t.Fatalf("%s: %d %.300s", path, rec.Code, got)
		}
		return rec.Body.Bytes()
	}
	check("/import/preview", http.StatusOK)
	// and what was stored can be saved again as it is read
	var stored struct {
		Dashboard model.Dashboard `json:"dashboard"`
	}
	if err := json.Unmarshal(check("/import", http.StatusCreated), &stored); err != nil {
		t.Fatal(err)
	}
	rec := hs.do(writer, http.MethodPut, "/"+stored.Dashboard.Metadata.ID, map[string]any{"dashboard": stored.Dashboard})
	if rec.Code != http.StatusOK {
		t.Errorf("save: %d %.300s", rec.Code, rec.Body.String())
	}
}
