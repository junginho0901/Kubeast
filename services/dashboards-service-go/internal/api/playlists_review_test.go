package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A team member plays a team dashboard; a person outside the team neither adds it nor sees it in a playlist.
func TestAPlaylistHoldsATeamDashboardForItsTeam(t *testing.T) {
	th := newTeamHarness(t)
	id := th.shareWithInfra().Dashboard.Metadata.ID
	body := map[string]any{"name": "wall", "cluster": "c1", "visibility": "shared", "dashboards": []string{id}}
	member := auth.TokenPayload{UserID: infraTwo.UserID, Perms: auth.PermissionMatrix{"c1": {"resource.*.read", "resource.dashboard.write"}}}
	pl := th.playlist(member, body)
	if pl.Hidden != 0 || len(pl.Items) != 1 {
		t.Fatalf("a member's playlist = %+v", pl)
	}
	rec := th.do(dataOne, http.MethodGet, "/playlists/"+pl.ID, nil)
	var got playlistEnvelope
	_ = json.Unmarshal(rec.Body.Bytes(), &got)
	if rec.Code != http.StatusOK || got.Hidden != 1 || len(got.Items) != 0 {
		t.Fatalf("outside the team = %d %+v", rec.Code, got)
	}
	body["name"] = "other"
	if rec := th.do(dataOne, http.MethodPost, "/playlists", body); rec.Code != http.StatusBadRequest {
		t.Fatalf("outside the team adds it = %d %s", rec.Code, rec.Body.String())
	}
}

// Ids written in capitals are taken as the store writes them, so they name the same dashboard and library panel.
func TestAnIDInCapitalsNamesTheSameThing(t *testing.T) {
	const id = "0000abcd-0000-4000-8000-00000000000f"
	body := &playlistBody{Name: "wall", Cluster: "c1", Visibility: "private", Dashboards: []string{strings.ToUpper(id)}}
	if p := playlistProblems(body); len(p) != 0 || body.Dashboards[0] != id {
		t.Fatalf("playlist ids = %v, problems %v", body.Dashboards, p)
	}
	sent := linkedDoc("web", strings.ToUpper(id), "lp")
	if got := lowerLibraryIDs(sent).Spec.Panels["lp"].Library.ID; got != id || sent.Spec.Panels["lp"].Library.ID == id {
		t.Fatalf("library id = %s, sent now %s", got, sent.Spec.Panels["lp"].Library.ID)
	}
}
