package api

import (
	"net/http"
	"testing"
)

// An administrator of the cluster removes another's shared view and changes none; a private one stays unknown to them.
func TestAnAdministratorRemovesAnothersSharedViewOnly(t *testing.T) {
	vh := newViewHarness(t)
	body := viewBody("of the wall")
	body["visibility"] = "shared"
	shared, _ := vh.add(writer, body)
	private, _ := vh.add(writer, viewBody("mine alone"))
	vh.rows.take()

	if rec := vh.do(otherWriter, http.MethodDelete, "/saved-views/"+shared.ID, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("another writer removes = %d", rec.Code)
	}
	if rec := vh.do(admin, http.MethodPatch, "/saved-views/"+shared.ID, map[string]any{"title": "taken"}); rec.Code != http.StatusForbidden {
		t.Fatalf("an administrator changes = %d", rec.Code)
	}
	if rec := vh.do(admin, http.MethodDelete, "/saved-views/"+private.ID, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("an administrator removes a private one = %d", rec.Code)
	}
	vh.rows.take()
	if rec := vh.do(admin, http.MethodDelete, "/saved-views/"+shared.ID, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("an administrator removes = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, vh.rows.take()); row.ActorUserID != admin.UserID || field(t, row.Before, "owner_user_id") != writer.UserID {
		t.Fatalf("row = %+v before %s", row, row.Before)
	}
}

// can_delete says in each answer what the removal route would.
func TestASavedViewSaysWhoMayRemoveIt(t *testing.T) {
	vh := newViewHarness(t)
	body := viewBody("of the wall")
	body["visibility"] = "shared"
	v, _ := vh.add(writer, body)
	if !v.CanDelete {
		t.Fatal("the owner may remove their own")
	}
	for _, c := range []struct {
		p    auditPerson
		want bool
	}{{writer, true}, {admin, true}, {otherWriter, false}, {reader, false}} {
		l, _ := vh.list(c.p, "")
		if len(l.Items) != 1 || l.Items[0].CanDelete != c.want {
			t.Errorf("list for %s = %+v", c.p.UserID, l.Items)
		}
	}
}
