package repository_test

import (
	"context"
	"fmt"
	"reflect"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
)

func syncedTeamNames(t *testing.T, pool *pgxpool.Pool, user string) []string {
	t.Helper()
	rows, err := pool.Query(context.Background(), `SELECT o.name FROM auth_user_teams t JOIN organizations o ON o.id = t.team_id WHERE t.user_id = $1 ORDER BY o.name`, user)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			t.Fatal(err)
		}
		out = append(out, n)
	}
	return out
}

func addUser(t *testing.T, pool *pgxpool.Pool, id string, role int, team *string) {
	t.Helper()
	exec(t, pool, `INSERT INTO auth_users (id, name, email, role_id, auth_source, team) VALUES ($1, $1, $2, $3, 'oidc', $4)`, id, id+"@example.com", role, team)
}

func TestPostgresSyncUserTeams(t *testing.T) {
	pool := migratedDatabase(t)
	ctx := context.Background()
	repo := repository.New(pool)
	role := roleID(t, pool, "Member")
	hand := "platform"
	exec(t, pool, `INSERT INTO organizations (type, name) VALUES ('team', 'platform')`)
	addUser(t, pool, "u1", role, &hand)
	addUser(t, pool, "u2", role, nil)

	// made, then found again; a team by hand with the same name lives beside it
	res, err := repo.SyncUserTeams(ctx, "u1", []repository.SyncTeam{{ExternalID: "g-platform", Name: "platform"}, {ExternalID: "g-dev", Name: "dev"}})
	if err != nil || res != (repository.TeamSyncResult{Created: 2, Added: 2}) {
		t.Fatalf("first: %+v %v", res, err)
	}
	res, err = repo.SyncUserTeams(ctx, "u2", []repository.SyncTeam{{ExternalID: "g-dev", Name: "dev"}})
	if err != nil || res != (repository.TeamSyncResult{Added: 1}) {
		t.Fatalf("second user, team reused: %+v %v", res, err)
	}
	var n int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM organizations WHERE name = 'platform'`).Scan(&n)
	if n != 2 {
		t.Fatalf("platform rows %d, want the hand-made and the synced", n)
	}

	// a rename in the mapping keeps the team's id
	var devID int
	_ = pool.QueryRow(ctx, `SELECT id FROM organizations WHERE external_id = 'g-dev'`).Scan(&devID)
	res, err = repo.SyncUserTeams(ctx, "u1", []repository.SyncTeam{{ExternalID: "g-platform", Name: "platform"}, {ExternalID: "g-dev", Name: "developers"}})
	var devID2 int
	_ = pool.QueryRow(ctx, `SELECT id FROM organizations WHERE external_id = 'g-dev' AND name = 'developers'`).Scan(&devID2)
	if err != nil || res.Renamed != 1 || res.Added != 0 || devID2 != devID {
		t.Fatalf("rename: %+v %v ids %d %d", res, err, devID, devID2)
	}

	// a name another group holds: the later is left out, nothing else changes
	res, err = repo.SyncUserTeams(ctx, "u1", []repository.SyncTeam{{ExternalID: "g-platform", Name: "platform"}, {ExternalID: "g-other", Name: "developers"}})
	if err != nil || res.Skipped != 1 || res.Created != 0 || res.Removed != 1 {
		t.Fatalf("name taken: %+v %v", res, err)
	}

	// a group left: its membership goes, the team stays, the hand-set team is untouched
	res, err = repo.SyncUserTeams(ctx, "u1", nil)
	if err != nil || res.Removed != 1 || len(syncedTeamNames(t, pool, "u1")) != 0 {
		t.Fatalf("emptied: %+v %v %v", res, err, syncedTeamNames(t, pool, "u1"))
	}
	var team *string
	_ = pool.QueryRow(ctx, `SELECT team FROM auth_users WHERE id = 'u1'`).Scan(&team)
	if team == nil || *team != "platform" {
		t.Fatalf("auth_users.team = %v, the sync must not touch it", team)
	}
	if got := syncedTeamNames(t, pool, "u2"); !reflect.DeepEqual(got, []string{"developers"}) {
		t.Fatalf("u2 %v", got)
	}
}

func TestPostgresSyncUserTeamsTwoSignInsMakeOneTeam(t *testing.T) {
	pool := migratedDatabase(t)
	ctx := context.Background()
	repo := repository.New(pool)
	role := roleID(t, pool, "Member")
	for i := 0; i < 6; i++ {
		addUser(t, pool, fmt.Sprintf("c%d", i), role, nil)
	}
	var wg sync.WaitGroup
	errs := make(chan error, 6)
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, err := repo.SyncUserTeams(ctx, fmt.Sprintf("c%d", i), []repository.SyncTeam{{ExternalID: "g-new", Name: "new"}})
			errs <- err
		}(i)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	var teams, members int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM organizations WHERE external_id = 'g-new'`).Scan(&teams)
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM auth_user_teams`).Scan(&members)
	if teams != 1 || members != 6 {
		t.Fatalf("teams %d members %d", teams, members)
	}
}

func TestPostgresSyncUserTeamsPastTheTeamLimitMakesNoNewTeam(t *testing.T) {
	pool := migratedDatabase(t)
	ctx := context.Background()
	repo := repository.New(pool)
	addUser(t, pool, "u1", roleID(t, pool, "Member"), nil)
	exec(t, pool, `INSERT INTO organizations (type, name, external_id) SELECT 'oidc_team', 'n' || g, 'e' || g FROM generate_series(1, $1) g`, repository.MaxSyncedTeams)
	res, err := repo.SyncUserTeams(ctx, "u1", []repository.SyncTeam{{ExternalID: "e1", Name: "n1"}, {ExternalID: "fresh", Name: "fresh"}})
	if err != nil || res.Skipped != 1 || res.Created != 0 || res.Added != 1 {
		t.Fatalf("%+v %v", res, err)
	}
}

func TestPostgresSyncedTeamsStayOutOfTheHandTeamLists(t *testing.T) {
	pool := migratedDatabase(t)
	ctx := context.Background()
	repo := repository.New(pool)
	role := roleID(t, pool, "Member")
	addUser(t, pool, "u1", role, nil)
	exec(t, pool, `INSERT INTO organizations (type, name) VALUES ('team', 'hand')`)
	if _, err := repo.SyncUserTeams(ctx, "u1", []repository.SyncTeam{{ExternalID: "g", Name: "sso"}}); err != nil {
		t.Fatal(err)
	}
	pub, err := repo.ListOrganizations(ctx, "team")
	if err != nil || len(pub) != 1 || pub[0].Name != "hand" {
		t.Fatalf("public list %+v %v", pub, err)
	}
	if ok, _ := repo.OrganizationExists(ctx, "team", "sso"); ok {
		t.Fatal("a synced team must not pass the check a hand-set team name goes through")
	}
	// the admin list: with the sync off the synced teams are not listed
	off, _ := repo.ListOrganizationsAdmin(ctx, false)
	if len(off) != 1 {
		t.Fatalf("off: %+v", off)
	}
	all, err := repo.ListOrganizationsAdmin(ctx, true)
	if err != nil || len(all) != 2 || all[1].Type != "oidc_team" || all[1].ExternalID == nil || *all[1].ExternalID != "g" || all[1].Members != 1 || all[1].LastSyncedAt == nil {
		t.Fatalf("all: %+v %v", all, err)
	}
	members, err := repo.ListTeamMembers(ctx, all[1])
	if err != nil || len(members) != 1 || members[0].Email != "u1@example.com" {
		t.Fatalf("members %+v %v", members, err)
	}
}

func TestPostgresDeletingASyncedTeamClearsItsMembersAndTheNextSyncMakesANewOne(t *testing.T) {
	pool := migratedDatabase(t)
	ctx := context.Background()
	repo := repository.New(pool)
	addUser(t, pool, "u1", roleID(t, pool, "Member"), nil)
	if _, err := repo.SyncUserTeams(ctx, "u1", []repository.SyncTeam{{ExternalID: "g", Name: "sso"}}); err != nil {
		t.Fatal(err)
	}
	var id int
	_ = pool.QueryRow(ctx, `SELECT id FROM organizations WHERE external_id = 'g'`).Scan(&id)
	name, cleared, err := repo.DeleteOrganization(ctx, id)
	if err != nil || name != "sso" || cleared != 1 {
		t.Fatalf("delete: %q %d %v", name, cleared, err)
	}
	if got := syncedTeamNames(t, pool, "u1"); len(got) != 0 {
		t.Fatalf("members left: %v", got)
	}
	res, err := repo.SyncUserTeams(ctx, "u1", []repository.SyncTeam{{ExternalID: "g", Name: "sso"}})
	var id2 int
	_ = pool.QueryRow(ctx, `SELECT id FROM organizations WHERE external_id = 'g'`).Scan(&id2)
	if err != nil || res.Created != 1 || id2 == id {
		t.Fatalf("again: %+v %v ids %d %d (a deleted team's id is not reused)", res, err, id, id2)
	}
}
