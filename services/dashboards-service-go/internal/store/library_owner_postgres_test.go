package store

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// The change of owner of a library panel: the free name, the version with a new name alone, updated_at left as it was,
// and nothing moved when it is refused (api/library_owner.go holds who may).
func TestPostgres_ALibraryItemIsGivenAnotherOwner(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	add := func(owner, name string) LibraryPanel {
		t.Helper()
		p, err := s.LibraryCreate(ctx, LibraryPanel{ID: uuid.NewString(), Name: name, Cluster: "c1", Owner: owner, Visibility: Shared, Panel: model.Panel{Kind: "stat"}})
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	mine, plain := add("u1", "cpu"), add("u1", "mem")
	add("u2", "cpu")

	name, err := s.FreeLibraryName(ctx, false, "u2", "", []string{"cpu", "cpu-2"})
	if err != nil || name != "cpu-2" {
		t.Fatalf("free name = %q %v", name, err)
	}
	if err := s.TransferLibrary(ctx, false, mine.ID, "u2", "cpu", nil); !errors.Is(err, ErrNameTaken) {
		t.Fatalf("a taken name = %v", err)
	}
	refused := errors.New("refused")
	if err := s.TransferLibrary(ctx, false, mine.ID, "u2", "cpu-2", func(Held) error { return refused }); !errors.Is(err, refused) {
		t.Fatalf("refused = %v", err)
	}
	if got, err := s.LibraryGet(ctx, mine.ID); err != nil || got.Owner != "u1" || got.Name != "cpu" || got.Version != mine.Version {
		t.Fatalf("after the refusals = %+v %v", got, err)
	}
	if err := s.TransferLibrary(ctx, false, mine.ID, "u2", "cpu-2", nil); err != nil {
		t.Fatal(err)
	}
	if got, err := s.LibraryGet(ctx, mine.ID); err != nil || got.Owner != "u2" || got.Name != "cpu-2" || got.Version != mine.Version+1 || !got.UpdatedAt.Equal(mine.UpdatedAt) {
		t.Fatalf("renamed = %+v %v", got, err)
	}
	if err := s.TransferLibrary(ctx, false, plain.ID, "u2", "mem", nil); err != nil {
		t.Fatal(err)
	}
	if got, err := s.LibraryGet(ctx, plain.ID); err != nil || got.Owner != "u2" || got.Version != plain.Version {
		t.Fatalf("under its name = %+v %v", got, err)
	}
	if err := s.TransferLibrary(ctx, true, uuid.NewString(), "u2", "x", nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a variable that is not there = %v", err)
	}
}

// A playlist's edit_access is written, and a write that names none keeps it.
func TestPostgres_APlaylistKeepsItsEditAccess(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	p, err := s.PlaylistCreate(ctx, newPlaylist("wall"))
	if err != nil || p.EditAccess != EditInherit {
		t.Fatalf("made = %+v %v", p, err)
	}
	next := p
	next.EditAccess = EditOwner
	if p, err = s.PlaylistUpdate(ctx, p.ID, 1, next, nil); err != nil || p.EditAccess != EditOwner {
		t.Fatalf("set = %+v %v", p, err)
	}
	next.EditAccess = ""
	var held Held
	if p, err = s.PlaylistUpdate(ctx, p.ID, 2, next, func(h Held) error { held = h; return nil }); err != nil || p.EditAccess != EditOwner || held.EditAccess != EditOwner {
		t.Fatalf("kept = %+v held %+v %v", p, held, err)
	}
	list, _, err := s.PlaylistList(ctx, PlaylistListQuery{Viewer: "u1", Clusters: Clusters{Every: true}, Limit: 10})
	if err != nil || len(list) != 1 || list[0].EditAccess != EditOwner {
		t.Fatalf("list = %+v %v", list, err)
	}
}
