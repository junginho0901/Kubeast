package api

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// An import that stores up to the save cap answers 201, and what it answers holds the id and version a save sends back
// as well: saving it again as it is must not be refused for those bytes.
func TestAnImportAtTheSaveCapCanBeSavedAgainAsItIs(t *testing.T) {
	imp := func(hs *harness, size int) (int, model.Dashboard) {
		rec := hs.do(writer, http.MethodPost, "/import", padded(t, size))
		var e envelope
		if rec.Code == http.StatusCreated {
			if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
				t.Fatal(err)
			}
		}
		hs.rows.take()
		return rec.Code, e.Dashboard
	}
	// the dashboard is stored twice, so each byte of the body adds two to what is stored: close in on the cap
	size := model.MaxSpecBytes/2 - 4096
	var hs *harness
	var got model.Dashboard
	var stored int
	for try := 0; try < 6; try++ {
		hs = newHarness(t)
		var code int
		code, got = imp(hs, size)
		if code != http.StatusCreated {
			t.Fatalf("an import of %d bytes = %d", size, code)
		}
		stored, _ = model.SpecSize(&got)
		if model.MaxSpecBytes-stored < 6 {
			break
		}
		// an import keeps the bytes a numbered name can take (longestName, 3 here), so aim 4 or 5 under the cap
		size += (model.MaxSpecBytes - stored - 4) / 2
	}
	spec := stored
	stored, _ = model.StoredSize(&got)
	t.Logf("stored %d, as a save sends it %d, cap %d", stored, spec, model.MaxSpecBytes)
	if spec > model.MaxSpecBytes || model.MaxSpecBytes-spec > 8 {
		t.Fatalf("the import is %d bytes as a save sends it, want just under %d", spec, model.MaxSpecBytes)
	}
	rec := hs.do(writer, http.MethodPut, "/"+got.Metadata.ID, map[string]any{"dashboard": got})
	if rec.Code != http.StatusOK {
		t.Errorf("saving the import again as it is = %d %.300s", rec.Code, rec.Body.String())
	}
}
