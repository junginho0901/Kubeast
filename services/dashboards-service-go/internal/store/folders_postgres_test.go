package store

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"testing"
	"time"
)

// The database value "folder" (migration 00077): written by creates, saves and changes of a list, read as "shared", and
// held to by the lists' SQL.
func TestPostgres_TheFolderValueFollowsTheLists(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	stored := func(id string) (visibility string, version int) {
		t.Helper()
		if err := s.Pool.QueryRow(ctx, `SELECT visibility, version FROM dash_dashboards WHERE id = $1`, id).Scan(&visibility, &version); err != nil {
			t.Fatal(err)
		}
		return visibility, version
	}
	is := func(id, want string) {
		t.Helper()
		if v, n := stored(id); v != want || n != 1 {
			t.Errorf("%s is stored %q at version %d, want %q at 1", id, v, n, want)
		}
	}
	put := func(name, folder string) string {
		return create(t, s, testDoc(name, folder), "u1", Shared).Doc.Metadata.ID
	}
	top, sub, deleted, free := put("top", "team"), put("sub", "/team//web/"), put("gone", "team"), put("free", "team2")
	if err := s.Delete(ctx, deleted, nil); err != nil {
		t.Fatal(err)
	}
	list, err := s.CreateFolder(ctx, "team", "a1")
	if err != nil || list.Narrowed() {
		t.Fatalf("a new list = %+v %v", list, err)
	}
	is(top, Shared)
	if _, err := s.CreateFolder(ctx, "team", "a1"); !errors.Is(err, ErrFolderExists) {
		t.Errorf("a second list = %v", err)
	}
	if _, err := s.PutFolderGrant(ctx, list.ID, FolderGrant{Kind: GrantUser, Principal: "u2", Level: LevelView, CreatedBy: "a1"}, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RemoveFolderGrant(ctx, list.ID, GrantEveryone, "", nil); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{top, sub, deleted} {
		is(id, "folder")
	}
	is(free, Shared)
	// a create under the narrowed list is stored "folder"; every read answers "shared"
	late := put("late", "team/x")
	is(late, "folder")
	got, err := s.Get(ctx, late)
	if err != nil || got.Visibility != Shared || !got.InFolder {
		t.Fatalf("Get = %q in folder %v, %v", got.Visibility, got.InFolder, err)
	}
	head, err := s.Head(ctx, late)
	if err != nil || head.Visibility != Shared || !head.InFolder {
		t.Errorf("Head = %q %v %v", head.Visibility, head.InFolder, err)
	}
	heads, err := s.PlaylistHeads(ctx, []string{late})
	if err != nil || heads[late].Visibility != Shared || !heads[late].InFolder {
		t.Errorf("PlaylistHeads = %+v %v", heads[late], err)
	}

	// the lists' SQL: hidden folder texts leave the shared rows out, opened ones take the "folder" rows in
	listed := func(q ListQuery) []string {
		t.Helper()
		q.Limit = 10
		if !q.Clusters.Every && q.Clusters.Only == nil {
			q.Clusters = Clusters{Every: true}
		}
		rows, _, err := s.List(ctx, q)
		if err != nil {
			t.Fatal(err)
		}
		var names []string
		for _, r := range rows {
			names = append(names, r.Name)
		}
		slices.Sort(names)
		return names
	}
	if got := listed(ListQuery{Viewer: "u3"}); !slices.Equal(got, []string{"free"}) {
		t.Errorf("one the list does not name lists %v", got)
	}
	opened := ListQuery{Viewer: "u2", FolderOpen: []string{"team", "/team//web/", "team/x"}}
	if got := listed(opened); !slices.Equal(got, []string{"free", "late", "sub", "top"}) {
		t.Errorf("one the list names lists %v", got)
	}
	opened.StarsFirst = true
	if got := listed(opened); len(got) != 4 {
		t.Errorf("with the stars first %v", got)
	}
	if got := listed(ListQuery{Viewer: "u3", FolderHidden: []string{"team2"}}); len(got) != 0 {
		t.Errorf("a hidden folder text lists %v", got)
	}
	if got := listed(ListQuery{Viewer: "a1", Manage: Clusters{Every: true}}); len(got) != 4 {
		t.Errorf("an administrator lists %v", got)
	}
	trash := func(q TrashQuery) int {
		t.Helper()
		q.Clusters, q.KeepDays = Clusters{Every: true}, 30
		rows, _, err := s.TrashList(ctx, q)
		if err != nil {
			t.Fatal(err)
		}
		return len(rows)
	}
	if trash(TrashQuery{Viewer: "u3"}) != 0 || trash(TrashQuery{Viewer: "u2", FolderOpen: []string{"team"}}) != 1 {
		t.Error("the trash's rule of a folder row")
	}

	// a save that keeps the folder keeps the value; one out of the narrowed list without the owner's yes keeps it too
	save := func(id, folder string, release bool) {
		t.Helper()
		d, err := s.Get(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		doc := d.Doc
		doc.Metadata.Folder = folder
		if _, err := s.Update(ctx, id, doc.Metadata.Version, doc, Shared, "u1", "", keepAll, func(h Held) error {
			if h.Lists == nil {
				t.Error("the check is given no lists")
			}
			*h.Release = release
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	save(top, "elsewhere", false)
	if v, _ := stored(top); v != "folder" {
		t.Errorf("moved out unconfirmed = %q", v)
	}
	save(top, "elsewhere", true)
	if v, _ := stored(top); v != Shared {
		t.Errorf("moved out confirmed = %q", v)
	}
	// removing the list writes its rows back, the deleted one too
	if _, err := s.DeleteFolder(ctx, list.ID); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{sub, deleted, late} {
		if v, _ := stored(id); v != Shared {
			t.Errorf("%s after the list went = %q", id, v)
		}
	}
}

// A change of a list waits for a save that is deciding on it, so the save does not write a value of the lines as they
// were after the change wrote the rows.
func TestPostgres_AListChangeWaitsForASaveThatReadsIt(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	list, err := s.CreateFolder(ctx, "team", "a1")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.RemoveFolderGrant(ctx, list.ID, GrantEveryone, "", nil); err != nil {
		t.Fatal(err)
	}
	d := create(t, s, testDoc("web", "team"), "u1", Shared)
	id := d.Doc.Metadata.ID
	done := make(chan error, 1)
	if _, err := s.Update(ctx, id, d.Doc.Metadata.Version, d.Doc, Shared, "u1", "", keepAll, func(Held) error {
		go func() {
			_, err := s.DeleteFolder(ctx, list.ID)
			done <- err
		}()
		select {
		case err := <-done:
			t.Errorf("the list went while a save held it: %v", err)
			done <- err
		case <-time.After(500 * time.Millisecond):
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	var visibility string
	if err := s.Pool.QueryRow(ctx, `SELECT visibility FROM dash_dashboards WHERE id = $1`, id).Scan(&visibility); err != nil || visibility != Shared {
		t.Errorf("after both = %q %v", visibility, err)
	}
}

// A dashboard being made has no row a change of its folder's list would wait on: the lock on the list itself holds the
// change back, so that it writes the new row's value too.
func TestPostgres_AListChangeWaitsForASaveThatReadsItToMakeADashboard(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	list, err := s.CreateFolder(ctx, "team", "a1")
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	waits := func([]Folder) error {
		go func() {
			_, err := s.RemoveFolderGrant(ctx, list.ID, GrantEveryone, "", nil)
			done <- err
		}()
		for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
			select {
			case err := <-done:
				done <- err
				return errors.New("the list changed while a save held it")
			default:
			}
			var waiting int
			if err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM pg_stat_activity
				WHERE datname = current_database() AND backend_type = 'client backend' AND wait_event_type = 'Lock'`).Scan(&waiting); err != nil {
				return err
			}
			if waiting > 0 {
				return nil
			}
		}
		return errors.New("the change of the list neither waited nor ended")
	}
	d, err := s.Create(ctx, Dashboard{Doc: testDoc("web", "team"), Owner: "u1", Visibility: Shared, CheckPlace: waits}, "first", keepAll)
	if err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	var visibility string
	if err := s.Pool.QueryRow(ctx, `SELECT visibility FROM dash_dashboards WHERE id = $1`, d.Doc.Metadata.ID).Scan(&visibility); err != nil || visibility != dbFolder {
		t.Errorf("after both = %q %v", visibility, err)
	}
}

// A list below another begins with its lines; a list holds at most MaxFolderGrants lines and at most MaxFolders folders
// have one.
func TestPostgres_AListCopiesTheOneAboveAndHasLimits(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	top, err := s.CreateFolder(ctx, "team", "a1")
	if err != nil {
		t.Fatal(err)
	}
	put := func(principal string) error {
		_, err := s.PutFolderGrant(ctx, top.ID, FolderGrant{Kind: GrantUser, Principal: principal, Level: LevelView, CreatedBy: "a1"}, nil)
		return err
	}
	for i := 1; i < MaxFolderGrants; i++ {
		if err := put("u" + strconv.Itoa(i)); err != nil {
			t.Fatal(err)
		}
	}
	if err := put("one-more"); !errors.Is(err, ErrFolderGrantLimit) {
		t.Errorf("line %d = %v", MaxFolderGrants+1, err)
	}
	if err := put("u1"); err != nil {
		t.Errorf("a change of a line of a full list = %v", err)
	}
	child, err := s.CreateFolder(ctx, "team/web", "a1")
	if err != nil || len(child.Grants) != MaxFolderGrants {
		t.Fatalf("a list below = %d lines %v", len(child.Grants), err)
	}
	for i := 2; i < MaxFolders; i++ {
		if _, err := s.CreateFolder(ctx, "f"+strconv.Itoa(i), "a1"); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.CreateFolder(ctx, "one-more", "a1"); !errors.Is(err, ErrFolderLimit) {
		t.Errorf("list %d = %v", MaxFolders+1, err)
	}
}

func TestPostgres_AFolderLineOverAnotherLevelThanSeen(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	list, err := s.CreateFolder(ctx, "team", "a1")
	if err != nil {
		t.Fatal(err)
	}
	saw := LevelEdit
	if _, err := s.PutFolderGrant(ctx, list.ID, FolderGrant{Kind: GrantUser, Principal: "u2", Level: LevelView, CreatedBy: "a1", Was: &saw}, nil); !errors.Is(err, ErrLineChanged) {
		t.Errorf("over a line that is not there = %v", err)
	}
	none := ""
	if was, err := s.PutFolderGrant(ctx, list.ID, FolderGrant{Kind: GrantUser, Principal: "u2", Level: LevelView, CreatedBy: "a1", Was: &none}, nil); err != nil || was != nil {
		t.Errorf("a new line = %+v %v", was, err)
	}
	// a line that is there at another level than seen stays as it is
	if _, err := s.PutFolderGrant(ctx, list.ID, FolderGrant{Kind: GrantUser, Principal: "u2", Level: LevelManage, CreatedBy: "a1", Was: &saw}, nil); !errors.Is(err, ErrLineChanged) {
		t.Errorf("over another level = %v", err)
	}
	seen := LevelView
	if was, err := s.PutFolderGrant(ctx, list.ID, FolderGrant{Kind: GrantUser, Principal: "u2", Level: LevelEdit, CreatedBy: "a1", Was: &seen}, nil); err != nil || was == nil || was.Level != LevelView {
		t.Errorf("over the level seen = %+v %v", was, err)
	}
}

// Only a change of a narrowed list writes "shared" back, and a file read into a narrowed folder is stored "folder".
func TestPostgres_AHiddenRowAndAFileOfANarrowedFolder(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	stored := func(id string) (v string) {
		t.Helper()
		if err := s.Pool.QueryRow(ctx, `SELECT visibility FROM dash_dashboards WHERE id = $1`, id).Scan(&v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	hidden := create(t, s, testDoc("web", "team"), "u1", Shared).Doc.Metadata.ID
	if _, err := s.Pool.Exec(ctx, `UPDATE dash_dashboards SET visibility = 'folder' WHERE id = $1`, hidden); err != nil {
		t.Fatal(err)
	}
	list, err := s.CreateFolder(ctx, "team", "a1")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.PutFolderGrant(ctx, list.ID, FolderGrant{Kind: GrantUser, Principal: "u2", Level: LevelView, CreatedBy: "a1"}, nil); err != nil {
		t.Fatal(err)
	}
	if got := stored(hidden); got != "folder" {
		t.Errorf("after a line of an open list = %q", got)
	}
	if _, err := s.DeleteFolder(ctx, list.ID); err != nil {
		t.Fatal(err)
	}
	if got := stored(hidden); got != "folder" {
		t.Errorf("after an open list went = %q", got)
	}

	list, err = s.CreateFolder(ctx, "ops", "a1")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.RemoveFolderGrant(ctx, list.ID, GrantEveryone, "", nil); err != nil {
		t.Fatal(err)
	}
	res, err := s.ProvisionWrite(ctx, ProvisionFile{Source: "files", NewID: "00000000-0000-4000-8000-000000000077",
		Doc: testDoc("file", "ops/db"), Visibility: Shared, Content: "h1"}, Retention{Keep: 50})
	if err != nil {
		t.Fatal(err)
	}
	if got := stored(res.Dashboard.Doc.Metadata.ID); got != "folder" {
		t.Errorf("a file of a narrowed folder is stored %q", got)
	}
}
