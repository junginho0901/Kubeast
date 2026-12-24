package api

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

// On PostgreSQL: the uses of a library panel and a playlist's dashboards carry a team dashboard's teams, and a
// temporary dashboard that has ended counts as gone from a playlist.
func TestPostgres_TeamsOfUsesAndPlaylistsAndEndedDashboards(t *testing.T) {
	pool := freshMigratedDatabase(t)
	ctx := context.Background()
	pg := store.PG{Pool: pool}
	var team int
	if err := pool.QueryRow(ctx, `INSERT INTO organizations (type, name) VALUES ('team', 'infra') RETURNING id`).Scan(&team); err != nil {
		t.Fatal(err)
	}
	lib, err := pg.LibraryCreate(ctx, store.LibraryPanel{ID: uuid.NewString(), Name: "cpu", Cluster: "c1", Owner: "u1", Visibility: store.Shared, Panel: libPanel("up")})
	if err != nil {
		t.Fatal(err)
	}
	keep := store.Retention{Keep: 5}
	teamDoc := linkedDoc("web", lib.ID, "a")
	teamDoc.Metadata.ID = uuid.NewString()
	if _, err := pg.Create(ctx, store.Dashboard{Doc: teamDoc, Owner: "u1", Visibility: store.Team, Teams: []store.TeamRef{{ID: team}}}, "", keep); err != nil {
		t.Fatal(err)
	}
	ended := doc("ended")
	ended.Metadata.ID = uuid.NewString()
	later := time.Now().Add(time.Hour)
	if _, err := pg.Create(ctx, store.Dashboard{Doc: ended, Owner: "u1", Visibility: store.Shared, ExpiresAt: &later}, "", keep); err != nil {
		t.Fatal(err)
	}

	uses, err := pg.LibraryUses(ctx, lib.ID)
	if err != nil || len(uses) != 1 || len(uses[0].Teams) != 1 || uses[0].Teams[0].ID != team {
		t.Fatalf("uses = %+v, %v", uses, err)
	}

	ids := []string{teamDoc.Metadata.ID, ended.Metadata.ID}
	heads, err := pg.PlaylistHeads(ctx, ids)
	if err != nil || len(heads) != 2 || len(heads[ids[0]].Teams) != 1 {
		t.Fatalf("heads = %+v, %v", heads, err)
	}
	made, err := pg.PlaylistCreate(ctx, store.Playlist{ID: uuid.NewString(), Name: "wall", Cluster: "c1", Owner: "u1", Visibility: store.Shared, IntervalSeconds: 30, ItemIDs: ids})
	if err != nil {
		t.Fatal(err)
	}
	// it ends while the playlist names it
	if _, err := pool.Exec(ctx, `UPDATE dash_dashboards SET expires_at = now() - interval '1 hour' WHERE id = $1`, ended.Metadata.ID); err != nil {
		t.Fatal(err)
	}
	got, err := pg.PlaylistGet(ctx, made.ID)
	if err != nil || got.Gone != 1 || len(got.Items) != 1 || len(got.Items[0].Teams) != 1 {
		t.Fatalf("playlist = %+v, %v", got, err)
	}
}
