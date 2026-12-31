package api

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

// The list's "given" tells a row someone gave the caller from one an administrator's own access opens.
func TestTheListTellsAGivenRowFromAnAdministratorsAccess(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("a"), "private").Dashboard.Metadata.ID
	later := time.Now().Add(time.Hour)
	opened := store.Grant{Kind: store.GrantUser, Principal: clusterAdmin.UserID, Origin: store.OriginAdmin, Level: store.LevelView, ExpiresAt: &later}
	shared := store.Grant{Kind: store.GrantUser, Principal: clusterAdmin.UserID, Origin: store.OriginShare, Level: store.LevelView}
	others := store.Grant{Kind: store.GrantUser, Principal: reader.UserID, Origin: store.OriginShare, Level: store.LevelView}

	for _, c := range []struct {
		name string
		rows []store.Grant
		want bool
	}{
		{"an administrator's access alone", []store.Grant{opened}, false},
		{"and another person given it", []store.Grant{opened, others}, false},
		{"and given it too", []store.Grant{opened, shared}, true},
	} {
		hs.store.rows[id].Grants = c.rows
		rec := hs.do(clusterAdmin, http.MethodGet, "/", nil)
		var l struct {
			Items []summary `json:"items"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &l); err != nil || len(l.Items) != 1 || l.Items[0].Given == nil {
			t.Fatalf("%s = %d %s", c.name, rec.Code, rec.Body.String())
		}
		if *l.Items[0].Given != c.want {
			t.Errorf("%s: given = %v", c.name, *l.Items[0].Given)
		}
	}
	// one who is given nothing of it has no row to learn from
	hs.store.rows[id].Grants = []store.Grant{opened}
	rec := hs.do(otherWriter, http.MethodGet, "/", nil)
	var l struct {
		Items []summary `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &l); err != nil || len(l.Items) != 0 {
		t.Fatalf("another = %d %s", rec.Code, rec.Body.String())
	}
}
