package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/audit"
)

func teamConfig(t config.TeamSyncConfig) config.OIDCConfig {
	t.Enabled = true
	if t.MaxGroups == 0 {
		t.MaxGroups = 200
	}
	return config.OIDCConfig{
		TeamSync:            t,
		RoleMapping:         map[string]string{"kubeast-admins": "Admin"},
		ClusterGroupPrefix:  "kubeast:cluster:",
		ClusterGroupMapping: map[string]string{"ops@example.com": "prod:Read"},
	}
}

func teamNames2(ts []repository.SyncTeam) []string { return teamNames(ts) }

func TestTeamsOfTakesEveryGroupButTheGrantGroupsWhenNoFilterIsSet(t *testing.T) {
	o := teamConfig(config.TeamSyncConfig{})
	groups := []string{"platform", "kubeast-admins", "kubeast:cluster:prod:Read", "ops@example.com", "/eng/backend", "platform", "11111111-2222"}
	got, tooMany := teamsOf(o, groups)
	if tooMany || !reflect.DeepEqual(teamNames2(got), []string{"/eng/backend", "11111111-2222", "platform"}) {
		t.Fatalf("teams %v tooMany %v", teamNames2(got), tooMany)
	}
	// a group with no name mapping (an Entra object ID) is a team named by its value
	if got[1].ExternalID != "11111111-2222" || got[1].Name != "11111111-2222" {
		t.Fatalf("%+v", got[1])
	}
}

func TestTeamsOfWithAPrefixTakesOnlyThatPrefix(t *testing.T) {
	o := teamConfig(config.TeamSyncConfig{Prefix: "kubeast:team:"})
	got, _ := teamsOf(o, []string{"kubeast:team: platform ", "kubeast:team:", "kubeast:team:   ", "other", "kubeast-admins"})
	if !reflect.DeepEqual(got, []repository.SyncTeam{{ExternalID: "kubeast:team: platform ", Name: "platform"}}) {
		t.Fatalf("%+v", got)
	}
}

func TestTeamsOfWithAMappingTakesOnlyTheListedAndNamesThem(t *testing.T) {
	o := teamConfig(config.TeamSyncConfig{Mapping: map[string]string{"00000000-aaaa": "platform", "dev@example.com": "dev"}})
	got, _ := teamsOf(o, []string{"00000000-aaaa", "dev@example.com", "other"})
	if !reflect.DeepEqual(got, []repository.SyncTeam{{ExternalID: "dev@example.com", Name: "dev"}, {ExternalID: "00000000-aaaa", Name: "platform"}}) {
		t.Fatalf("%+v", got)
	}
	// the list wins over the prefix, which still takes its own groups
	o = teamConfig(config.TeamSyncConfig{Prefix: "t:", Mapping: map[string]string{"t:x": "renamed"}})
	got, _ = teamsOf(o, []string{"t:x", "t:y"})
	if !reflect.DeepEqual(teamNames2(got), []string{"renamed", "y"}) {
		t.Fatalf("%+v", got)
	}
}

func TestTeamsOfNeverTakesAClusterGrantGroup(t *testing.T) {
	// a prefix filter that the chart refuses but a hand-edited env could set, and a mapping onto one
	o := teamConfig(config.TeamSyncConfig{Mapping: map[string]string{"kubeast:cluster:prod:Read": "x", "ops@example.com": "y"}})
	if got, _ := teamsOf(o, []string{"kubeast:cluster:prod:Read", "ops@example.com"}); len(got) != 0 {
		t.Fatalf("%+v", got)
	}
}

func TestTeamsOfLeavesOutLongNamesAndRepeatedNames(t *testing.T) {
	o := teamConfig(config.TeamSyncConfig{Mapping: map[string]string{"a": "same", "b": "same", "c": strings.Repeat("가", 101), "d": strings.Repeat("가", 100)}})
	got, skipped := teamsOfCounting2(o, []string{"b", "a", "c", "d"})
	if len(got) != 2 || got[1].Name != strings.Repeat("가", 100) || got[0] != (repository.SyncTeam{ExternalID: "a", Name: "same"}) || skipped != 2 {
		t.Fatalf("%+v skipped %d", got, skipped)
	}
}

func teamsOfCounting2(o config.OIDCConfig, g []string) ([]repository.SyncTeam, int) {
	t, _, s := teamsOfCounting(o, g)
	return t, s
}

func TestTeamsOfPastMaxGroupsTakesNone(t *testing.T) {
	o := teamConfig(config.TeamSyncConfig{MaxGroups: 3})
	if got, tooMany := teamsOf(o, []string{"a", "b", "c"}); len(got) != 3 || tooMany {
		t.Fatalf("at the limit: %v %v", got, tooMany)
	}
	if got, tooMany := teamsOf(o, []string{"a", "b", "c", "d"}); len(got) != 0 || !tooMany {
		t.Fatalf("past the limit: %v %v", got, tooMany)
	}
}

func TestTeamsOfOffIsNothing(t *testing.T) {
	o := teamConfig(config.TeamSyncConfig{})
	o.TeamSync.Enabled = false
	if got, _ := teamsOf(o, []string{"a"}); len(got) != 0 {
		t.Fatalf("%v", got)
	}
}

type fakeTeamStore struct {
	calls  int
	pruned int
	keep   []string
	got    []repository.SyncTeam
	res    repository.TeamSyncResult
	err    error
}

func (f *fakeTeamStore) SyncUserTeams(_ context.Context, _ string, teams []repository.SyncTeam) (repository.TeamSyncResult, error) {
	f.calls++
	f.got = teams
	return f.res, f.err
}

func (f *fakeTeamStore) PruneUserTeams(_ context.Context, _ string, keep []string) (repository.TeamSyncResult, error) {
	f.pruned++
	f.keep = keep
	return f.res, f.err
}

func syncCase(t config.TeamSyncConfig, fs *fakeTeamStore) (*AuthHandler, *memAuditStore, *model.User, *http.Request) {
	store := &memAuditStore{}
	h := &AuthHandler{auditStore: store, cfg: config.Config{OIDC: teamConfig(t)}, teams: fs}
	return h, store, &model.User{ID: "u1", Email: "a@example.com"}, httptest.NewRequest(http.MethodGet, "/api/v1/auth/oidc/callback", nil)
}

func TestSyncTeamsWritesWhenTheGroupsAreKnown(t *testing.T) {
	fs := &fakeTeamStore{res: repository.TeamSyncResult{Added: 1, Created: 1}}
	h, store, user, r := syncCase(config.TeamSyncConfig{}, fs)
	h.syncTeams(r, user, oidcClaims{HasGroups: true, Groups: []string{"platform"}})
	if fs.calls != 1 || len(fs.got) != 1 || fs.got[0].Name != "platform" {
		t.Fatalf("store %+v", fs)
	}
	if len(store.written) != 1 || store.written[0].Action != "user.team.sync" || store.written[0].Result == audit.ResultFailure {
		t.Fatalf("audit %+v", store.written)
	}
	var after map[string]any
	_ = json.Unmarshal(store.written[0].After, &after)
	if after["via"] != "oidc" || after["added"] != float64(1) || after["created"] != float64(1) {
		t.Fatalf("after %v", after)
	}
	if strings.Contains(string(store.written[0].After), "groups") {
		t.Fatal("the audit row holds no group list")
	}
}

func TestSyncTeamsAuditNamesTheTeamsAddedAndRemovedUpToTwenty(t *testing.T) {
	many := []string{}
	for i := 0; i < 25; i++ {
		many = append(many, fmt.Sprintf("t%02d", i))
	}
	fs := &fakeTeamStore{res: repository.TeamSyncResult{Added: 25, Removed: 1, AddedTeams: many, RemovedTeams: []string{"old"}}}
	h, store, user, r := syncCase(config.TeamSyncConfig{}, fs)
	h.syncTeams(r, user, oidcClaims{HasGroups: true, Groups: []string{"platform"}})
	var after struct {
		Added        int      `json:"added"`
		AddedTeams   []string `json:"added_teams"`
		RemovedTeams []string `json:"removed_teams"`
	}
	if len(store.written) != 1 || json.Unmarshal(store.written[0].After, &after) != nil {
		t.Fatalf("audit %+v", store.written)
	}
	if after.Added != 25 || len(after.AddedTeams) != 20 || after.AddedTeams[0] != "t00" || !reflect.DeepEqual(after.RemovedTeams, []string{"old"}) {
		t.Fatalf("%+v", after)
	}
}

func TestSyncTeamsWithNoChangeWritesNoRow(t *testing.T) {
	fs := &fakeTeamStore{}
	h, store, user, r := syncCase(config.TeamSyncConfig{}, fs)
	h.syncTeams(r, user, oidcClaims{HasGroups: true, Groups: []string{"platform"}})
	if fs.calls != 1 || len(store.written) != 0 {
		t.Fatalf("calls %d rows %d", fs.calls, len(store.written))
	}
}

func TestSyncTeamsWithOnlySkippedNamesWritesNoRow(t *testing.T) {
	// a name too long for a team is skipped at every login: nothing changed, so no row (docs/audit-log-plan.md: a login that changed teams)
	fs := &fakeTeamStore{res: repository.TeamSyncResult{Skipped: 1}}
	h, store, user, r := syncCase(config.TeamSyncConfig{}, fs)
	h.syncTeams(r, user, oidcClaims{HasGroups: true, Groups: []string{"platform", strings.Repeat("가", nameMax+1)}})
	if fs.calls != 1 || len(store.written) != 0 {
		t.Fatalf("calls %d rows %d", fs.calls, len(store.written))
	}
}

func TestSyncTeamsWithoutKnownGroupsWritesNothing(t *testing.T) {
	// no groups claim, or a Google lookup that failed: the teams stay as they were
	fs := &fakeTeamStore{}
	h, store, user, r := syncCase(config.TeamSyncConfig{}, fs)
	h.syncTeams(r, user, oidcClaims{HasGroups: false, Groups: []string{"platform"}})
	if fs.calls != 0 || len(store.written) != 0 {
		t.Fatalf("calls %d rows %d", fs.calls, len(store.written))
	}
}

func TestSyncTeamsWithNoGroupsAtAllEmptiesTheTeams(t *testing.T) {
	fs := &fakeTeamStore{res: repository.TeamSyncResult{Removed: 2}}
	h, store, user, r := syncCase(config.TeamSyncConfig{}, fs)
	h.syncTeams(r, user, oidcClaims{HasGroups: true})
	if fs.calls != 1 || len(fs.got) != 0 || len(store.written) != 1 {
		t.Fatalf("calls %d got %v rows %d", fs.calls, fs.got, len(store.written))
	}
}

func TestSyncTeamsOffWritesNothing(t *testing.T) {
	fs := &fakeTeamStore{}
	h, store, user, r := syncCase(config.TeamSyncConfig{}, fs)
	h.cfg.OIDC.TeamSync.Enabled = false
	h.syncTeams(r, user, oidcClaims{HasGroups: true, Groups: []string{"platform"}})
	if fs.calls != 0 || len(store.written) != 0 {
		t.Fatalf("calls %d rows %d", fs.calls, len(store.written))
	}
}

func TestSyncTeamsFailureLeavesAFailureRowAndNoPanic(t *testing.T) {
	fs := &fakeTeamStore{err: errors.New("db down")}
	h, store, user, r := syncCase(config.TeamSyncConfig{}, fs)
	h.syncTeams(r, user, oidcClaims{HasGroups: true, Groups: []string{"platform"}})
	if len(store.written) != 1 || store.written[0].Result != audit.ResultFailure || store.written[0].Error != "db down" {
		t.Fatalf("audit %+v", store.written)
	}
}

func TestSyncTeamsPastMaxGroupsMakesNoTeamButDropsTheGroupsLeft(t *testing.T) {
	fs := &fakeTeamStore{res: repository.TeamSyncResult{Removed: 1, RemovedTeams: []string{"security"}}}
	h, store, user, r := syncCase(config.TeamSyncConfig{MaxGroups: 2}, fs)
	h.syncTeams(r, user, oidcClaims{HasGroups: true, Groups: []string{"a", "b", "c"}})
	if fs.calls != 0 || fs.pruned != 1 || !reflect.DeepEqual(fs.keep, []string{"a", "b", "c"}) {
		t.Fatalf("sync %d prune %d keep %v", fs.calls, fs.pruned, fs.keep)
	}
	if len(store.written) != 1 || store.written[0].Result != audit.ResultFailure {
		t.Fatalf("audit %+v", store.written)
	}
	var after map[string]any
	_ = json.Unmarshal(store.written[0].After, &after)
	if after["over_max_groups"] != true || after["removed"] != float64(1) || !reflect.DeepEqual(after["removed_teams"], []any{"security"}) {
		t.Fatalf("after %v", after)
	}
}

func TestSyncTeamsPastMaxGroupsWhenThePruneFailsStillMarksTheRow(t *testing.T) {
	fs := &fakeTeamStore{err: errors.New("db down")}
	h, store, user, r := syncCase(config.TeamSyncConfig{MaxGroups: 2}, fs)
	h.syncTeams(r, user, oidcClaims{HasGroups: true, Groups: []string{"a", "b", "c"}})
	var after map[string]any
	_ = json.Unmarshal(store.written[0].After, &after)
	if len(store.written) != 1 || after["over_max_groups"] != true || after["prune_failed"] != true {
		t.Fatalf("audit %+v", store.written)
	}
}

func TestLookupGroupsReachTheTeamSyncWithoutJoiningTheRoleGroups(t *testing.T) {
	fs := &fakeTeamStore{}
	h, _, _, _ := syncCase(config.TeamSyncConfig{}, fs)
	h.cfg.OIDC.RoleMapping = map[string]string{"admins@example.com": "Admin"}
	h.SetGoogleGroups(fakeGroups{groups: map[string][]string{"a@example.com": {"admins@example.com", "eng@example.com", "ops@example.com"}}})
	claims := oidcClaims{Email: "a@example.com"}
	h.addGoogleGroups(context.Background(), &claims)
	if !reflect.DeepEqual(claims.Groups, []string{"admins@example.com", "ops@example.com"}) || !reflect.DeepEqual(claims.TeamGroups, []string{"eng@example.com"}) {
		t.Fatalf("groups %v team groups %v (a cluster grant group is no team)", claims.Groups, claims.TeamGroups)
	}
	// the sync takes both: the role group is a team only when a filter says so
	h.cfg.OIDC.TeamSync.Mapping = map[string]string{"eng@example.com": "eng", "admins@example.com": "admins"}
	got, _ := teamsOf(h.cfg.OIDC, append(claims.Groups, claims.TeamGroups...))
	if !reflect.DeepEqual(teamNames2(got), []string{"admins", "eng"}) {
		t.Fatalf("%v", teamNames2(got))
	}
}

func TestGraphGroupsReachTheTeamSync(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"value":["oid-1","oid-2","oid-3"]}`))
	}))
	defer srv.Close()
	h, _, _, _ := syncCase(config.TeamSyncConfig{Mapping: map[string]string{"oid-2": "platform"}}, &fakeTeamStore{})
	h.cfg.OIDC.RoleMapping = map[string]string{"oid-1": "Admin"}
	h.cfg.OIDC.EntraGroups = config.EntraGroupsConfig{Enabled: true, GraphURL: srv.URL}
	claims := oidcClaims{Email: "a@example.com", GroupsElsewhere: true}
	h.addEntraGraphGroups(context.Background(), &claims, "token")
	if !reflect.DeepEqual(claims.Groups, []string{"oid-1"}) || !reflect.DeepEqual(claims.TeamGroups, []string{"oid-2"}) || claims.GroupsElsewhere {
		t.Fatalf("%+v", claims)
	}
}

func TestAdminOIDCGroupsPreviewNamesTheTeams(t *testing.T) {
	h := googleGroupsHandler(&memAuditStore{}, directory)
	h.cfg.OIDC.TeamSync = config.TeamSyncConfig{Enabled: true, MaxGroups: 200, Mapping: map[string]string{"all@example.com": "everyone"}}
	w := httptest.NewRecorder()
	h.AdminOIDCGroups(w, adminGroupsRequest("member-user@example.com"))
	var out struct {
		Teams []string `json:"teams"`
	}
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &out) != nil || !reflect.DeepEqual(out.Teams, []string{"everyone"}) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
}
