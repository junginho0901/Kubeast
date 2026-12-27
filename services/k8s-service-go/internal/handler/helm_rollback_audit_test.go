package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"helm.sh/helm/v3/pkg/release"
)

// The row of a rollback that failed names the revision it was sent from and the revision it made, and leaves out what it
// does not know rather than writing 0.
func TestFailedHelmRollbackRowNamesTheRevisions(t *testing.T) {
	for _, c := range []struct {
		title  string
		to     string
		before string
		made   any
	}{
		{"its hook failed after the revision was made", `{"revision":2}`, `{"revision":3}`, float64(4)},
		{"the target revision is not there", `{"revision":9}`, `{"revision":3}`, nil},
	} {
		t.Run(c.title, func(t *testing.T) {
			r := newHelmReasonRig(t, helmHook(release.HookPreRollback), helmReaderPerms()...)
			w := httptest.NewRecorder()
			r.h.RollbackHelmRelease(w, r.request(http.MethodPost, "/api/v1/helm/releases/team-a/app/rollback", []byte(c.to), map[string]string{"namespace": "team-a", "name": "app"}))
			if w.Code == http.StatusOK {
				t.Fatalf("the rollback was expected to fail: %s", w.Body)
			}
			row := r.lastRow()
			if string(row.Before) != c.before {
				t.Errorf("before %s, want %s", row.Before, c.before)
			}
			var after map[string]any
			if err := json.Unmarshal(row.After, &after); err != nil {
				t.Fatal(err)
			}
			if got, there := after["newRevision"]; got != c.made || there != (c.made != nil) {
				t.Errorf("after %s", row.After)
			}
		})
	}
}
