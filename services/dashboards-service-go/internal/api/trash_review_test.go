package api

import (
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

var writesOnly = auth.TokenPayload{UserID: "u-wo", Perms: auth.PermissionMatrix{"c1": {"resource.dashboard.write"}}}

// A person who may write a cluster's dashboards but not read them brings none back: the answer would be the document.
func TestAWriterWhoCannotReadUndeletesNothing(t *testing.T) {
	hs, _ := newTrashHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	hs.remove(writer, id)
	rec := hs.do(writesOnly, http.MethodPost, "/"+id+"/undelete", nil)
	if rec.Code != http.StatusForbidden || strings.Contains(rec.Body.String(), "spec") {
		t.Fatalf("undelete = %d %s", rec.Code, rec.Body.String())
	}
	if !hs.store.deleted[id] {
		t.Fatal("a refused undelete brought the dashboard back")
	}
}
