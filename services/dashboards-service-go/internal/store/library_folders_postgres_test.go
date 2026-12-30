package store

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// The database value "folder" of library items: written by creates, saves and changes of a list, read as "shared", and
// held to by the lists' SQL.
func TestPostgres_TheFolderValueOfTheLibrary(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	panel := func(name, folder string) LibraryPanel {
		t.Helper()
		p, err := s.LibraryCreate(ctx, LibraryPanel{ID: uuid.NewString(), Name: name, Folder: folder, Cluster: "c1", Owner: "u1",
			Visibility: Shared, Panel: model.Panel{Kind: "stat"}})
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	stored := func(table, id, want string) {
		t.Helper()
		var v string
		if err := s.Pool.QueryRow(ctx, `SELECT visibility FROM `+table+` WHERE id = $1`, id).Scan(&v); err != nil {
			t.Fatal(err)
		}
		if v != want {
			t.Errorf("%s of %s is stored %q, want %q", id, table, v, want)
		}
	}
	old := panel("old", "team")
	v, err := s.LibraryVariableCreate(ctx, LibraryVariable{ID: uuid.NewString(), UID: "job", Name: "job", Folder: "team", Cluster: "c1",
		Owner: "u1", Visibility: Shared, Variable: queryDefinition("up")})
	if err != nil {
		t.Fatal(err)
	}
	list, err := s.CreateFolder(ctx, "team", "a1")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.PutFolderGrant(ctx, list.ID, FolderGrant{Kind: GrantUser, Principal: "u2", Level: LevelView, CreatedBy: "a1"}, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RemoveFolderGrant(ctx, list.ID, GrantEveryone, "", nil); err != nil {
		t.Fatal(err)
	}
	late := panel("late", "team/x")
	for _, id := range []string{old.ID, late.ID} {
		stored("dash_library_panels", id, "folder")
	}
	stored("dash_library_variables", v.ID, "folder")
	if got, err := s.LibraryGet(ctx, late.ID); err != nil || got.Visibility != Shared || !got.InFolder {
		t.Fatalf("LibraryGet = %q %v %v", got.Visibility, got.InFolder, err)
	}
	if got, err := s.LibraryVariableByUID(ctx, []string{"job"}); err != nil || got["job"].Visibility != Shared {
		t.Errorf("by uid = %+v %v", got, err)
	}
	// a variable stored "folder" keeps its uid its own
	if _, err := s.LibraryVariableCreate(ctx, LibraryVariable{ID: uuid.NewString(), UID: "job", Name: "other", Cluster: "c1", Owner: "u9",
		Visibility: Shared, Variable: queryDefinition("up")}); !errors.Is(err, ErrLibraryVariableUIDTaken) {
		t.Errorf("a second shared variable of the uid = %v", err)
	}
	listed := func(q LibraryListQuery) int {
		t.Helper()
		q.Clusters, q.Limit = Clusters{Every: true}, 10
		panels, _, err := s.LibraryList(ctx, q)
		if err != nil {
			t.Fatal(err)
		}
		vars, _, err := s.LibraryVariableList(ctx, q)
		if err != nil {
			t.Fatal(err)
		}
		return len(panels) + len(vars)
	}
	for name, c := range map[string]struct {
		q    LibraryListQuery
		want int
	}{
		"one the list does not name": {LibraryListQuery{Viewer: "u3"}, 0},
		"one it names":               {LibraryListQuery{Viewer: "u2", FolderOpen: []string{"team", "team/x"}}, 3},
		"the owner":                  {LibraryListQuery{Viewer: "u1"}, 3},
		"an administrator":           {LibraryListQuery{Viewer: "a1", Manage: Clusters{Every: true}}, 3},
	} {
		if got := listed(c.q); got != c.want {
			t.Errorf("%s lists %d, want %d", name, got, c.want)
		}
	}
	if texts, err := s.LibraryFolders(ctx, ""); err != nil || texts["team"] != 2 || texts["team/x"] != 1 {
		t.Errorf("LibraryFolders = %v %v", texts, err)
	}

	// an update out of the narrowed list keeps "folder" without the owner's yes, and takes "shared" with it
	save := func(release bool) {
		t.Helper()
		now, err := s.LibraryGet(ctx, old.ID)
		if err != nil {
			t.Fatal(err)
		}
		now.Folder = "free"
		if _, err := s.LibraryUpdate(ctx, old.ID, now.Version, now, func(h Held) error {
			if h.Lists == nil {
				t.Error("the check is given no lists")
			}
			*h.Release = release
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	save(false)
	stored("dash_library_panels", old.ID, "folder")
	save(true)
	stored("dash_library_panels", old.ID, Shared)

	if _, err := s.DeleteFolder(ctx, list.ID); err != nil {
		t.Fatal(err)
	}
	stored("dash_library_panels", late.ID, Shared)
	stored("dash_library_variables", v.ID, Shared)
}
