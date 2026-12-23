package api

import (
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/audit"
)

// A path parameter of the wrong shape is a 400 before anything reads it, on every route that takes one: an escaped
// value is decoded and its dots resolved by a gateway before it picks a location, so no client may count on escaping.
func TestAnIDThatIsNoUUIDIsRefusedOnEveryRouteThatTakesOne(t *testing.T) {
	ids := []string{"d1", "..%2Fsessions", "..%2Fnamespaces%2Fkube-system%2Fpods", "00000000-0000-4000-8000-00000000001",
		"%7B00000000-0000-4000-8000-000000000001%7D", "urn:uuid:00000000-0000-4000-8000-000000000001",
		"00000000000040008000000000000001"}
	routes := []struct {
		method, suffix string
		writes         bool
		action         string
	}{
		{http.MethodGet, "", false, ""},
		{http.MethodGet, "/versions", false, ""},
		{http.MethodGet, "/versions/1", false, ""},
		{http.MethodGet, "/export", false, ""},
		{http.MethodPut, "", true, ActionUpdate},
		{http.MethodPatch, "", true, ActionUpdate},
		{http.MethodDelete, "", true, ActionDelete},
		{http.MethodPost, "/versions/1/restore", true, ActionRestore},
	}
	for _, id := range ids {
		for _, rt := range routes {
			hs := newHarness(t)
			var body any = `{"version":1,"operations":[{"op":"remove","path":"/metadata/tags"}]}`
			if rt.method == http.MethodDelete {
				body = nil
			}
			rec := hs.do(writer, rt.method, "/"+id+rt.suffix, body)
			if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), badIDDetail) {
				t.Fatalf("%s /%s%s = %d %s, want 400", rt.method, id, rt.suffix, rec.Code, rec.Body.String())
			}
			rows := hs.rows.take()
			if !rt.writes {
				if len(rows) != 0 {
					t.Fatalf("a read left rows: %+v", rows)
				}
				continue
			}
			row := one(t, rows)
			if row.Action != rt.action || row.Result != audit.ResultFailure || row.Error != errInvalid || row.TargetID != "" {
				t.Fatalf("%s /%s%s row = %+v", rt.method, id, rt.suffix, row)
			}
		}
	}
}

func TestARestoreOfAVersionThatIsNotDigitsIsRefused(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	for _, v := range []string{"+1", "-1", "1.0", "0x1", "%2B1", "1234567890"} {
		rec := hs.do(writer, http.MethodPost, "/"+id+"/versions/"+v+"/restore", nil)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("restore of version %q = %d %s, want 400", v, rec.Code, rec.Body.String())
		}
		if row := one(t, hs.rows.take()); row.Action != ActionRestore || row.Error != errInvalid || row.TargetID != id {
			t.Fatalf("restore of version %q row = %+v", v, row)
		}
		// the read of a kept version takes the same shape, and leaves no row
		if rec := hs.do(writer, http.MethodGet, "/"+id+"/versions/"+v, nil); rec.Code != http.StatusBadRequest {
			t.Fatalf("read of version %q = %d %s, want 400", v, rec.Code, rec.Body.String())
		}
		if rows := hs.rows.take(); len(rows) != 0 {
			t.Fatalf("read of version %q left rows: %+v", v, rows)
		}
	}
	// A UUID in capitals has the shape: no dashboard has this one, so it is a 404, not a 400.
	if rec := hs.do(writer, http.MethodGet, "/ABCDEF01-0000-4000-8000-00000000000A", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("an id in capitals = %d %s, want 404", rec.Code, rec.Body.String())
	}
}
