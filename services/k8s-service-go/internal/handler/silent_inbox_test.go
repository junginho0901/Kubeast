package handler_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// An alert inbox that could not be read says the same name was not checked, not that there is none.
func TestSaveSaysAnUnreadInbox(t *testing.T) {
	rig := newEngineRig()
	rig.store.inboxErr = errors.New("boom")
	writer := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"a": engineWriter}}
	w := rig.do(writer, "POST", "/api/v1/alertengine/rules", `{"cluster_ids":["a"],"name":"r","expr":"up == 0"}`)
	if !strings.Contains(w.Body.String(), "same_name_unchecked") {
		t.Errorf("%d %s", w.Code, w.Body)
	}
}
