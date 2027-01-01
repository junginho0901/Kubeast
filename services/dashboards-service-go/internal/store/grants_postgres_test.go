package store

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/google/uuid"
)

// The grants of a dashboard (migration 00076) come with every read of its row, and the lists hold the same rule as the
// API: a person or their team given it lists it, an administrator's own access on the managed clusters alone.
func TestPostgres_GrantsAreReadWithEveryRow(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := s.Pool.Exec(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO organizations (type, name) VALUES ('team', 'infra')`)
	exec(`INSERT INTO auth_users (id, name, email, team, password_hash) VALUES ('u2', 'Two', 'two@x', NULL, ''), ('m1', 'Member', 'm1@x', 'infra', '')`)
	infra := strconv.Itoa(teamIDOf(t, s, "infra"))
	lib := newLibrary(t, s, "cpu", "uid-cpu")
	v := newVariable(t, s, "ns", "c1", Shared, "u1")
	doc := linkedTestDoc("web", map[string]string{"pa": lib.ID})
	doc.Spec.Variables = variableTestDoc("web", map[string]string{"ns": v.ID}).Spec.Variables
	d := create(t, s, doc, "u1", Private)
	id := d.Doc.Metadata.ID
	every := Clusters{Every: true}
	listed := func(q ListQuery) int {
		t.Helper()
		q.Clusters, q.Limit, q.ByTeam = every, 10, true
		rows, _, err := s.List(ctx, q)
		if err != nil {
			t.Fatal(err)
		}
		return len(rows)
	}
	if listed(ListQuery{Viewer: "u2"}) != 0 || listed(ListQuery{Viewer: "m1"}) != 0 {
		t.Fatal("a private dashboard is listed before it is given")
	}
	if was, err := s.GrantPut(ctx, id, Grant{Kind: GrantUser, Principal: "u2", Level: LevelEdit, CreatedBy: "u1"}, nil); err != nil || was != nil {
		t.Fatalf("give = %v %v", was, err)
	}
	if was, err := s.GrantPut(ctx, id, Grant{Kind: GrantTeam, Principal: infra, Level: LevelView, CreatedBy: "u1"}, nil); err != nil || was != nil {
		t.Fatalf("give the team = %v %v", was, err)
	}
	stars := ListQuery{Viewer: "u2", StarsFirst: true}
	if listed(ListQuery{Viewer: "u2"}) != 1 || listed(stars) != 1 || listed(ListQuery{Viewer: "m1"}) != 1 || listed(ListQuery{Viewer: "u3"}) != 0 {
		t.Fatal("the list of those given")
	}
	check := func(where string, grants []Grant) {
		t.Helper()
		if len(grants) != 2 || !slices.ContainsFunc(grants, func(g Grant) bool { return g.Principal == "u2" && g.Level == LevelEdit && g.Origin == OriginShare }) {
			t.Errorf("%s reads grants %+v", where, grants)
		}
	}
	got, err := s.Get(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	check("Get", got.Grants)
	head, err := s.Head(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	check("Head", head.Grants)
	// a list's row holds the lines that name its viewer or a team of theirs, no other's
	for _, viewer := range []struct{ id, principal string }{{"u2", "u2"}, {"m1", infra}} {
		rows, _, err := s.List(ctx, ListQuery{Viewer: viewer.id, Clusters: every, Limit: 10, ByTeam: true})
		if err != nil || len(rows) != 1 || len(rows[0].Grants) != 1 || rows[0].Grants[0].Principal != viewer.principal {
			t.Errorf("the list of %s = %+v %v", viewer.id, rows, err)
		}
	}
	if err := s.RecentTouch(ctx, "u2", id); err != nil {
		t.Fatal(err)
	}
	recent, err := s.RecentList(ctx, "u2")
	if err != nil || len(recent) != 1 {
		t.Fatalf("recent = %v %v", recent, err)
	}
	// as a list's row: the lines that name its reader, no other's
	if g := recent[0].Grants; len(g) != 1 || g[0].Principal != "u2" || g[0].Level != LevelEdit || g[0].Origin != OriginShare {
		t.Errorf("RecentList reads grants %+v", g)
	}
	heads, err := s.PlaylistHeads(ctx, []string{id})
	if err != nil {
		t.Fatal(err)
	}
	check("PlaylistHeads", heads[id].Grants)
	list, err := s.PlaylistCreate(ctx, Playlist{ID: uuid.NewString(), Name: "p", Cluster: "c1", Owner: "u1", Visibility: Shared, IntervalSeconds: 30, ItemIDs: []string{id}})
	if err != nil {
		t.Fatal(err)
	}
	if list, err = s.PlaylistGet(ctx, list.ID); err != nil || len(list.Items) != 1 {
		t.Fatalf("playlist = %+v %v", list, err)
	}
	check("PlaylistGet", list.Items[0].Grants)
	uses, err := s.LibraryUses(ctx, lib.ID)
	if err != nil || len(uses) != 1 {
		t.Fatalf("library uses = %v %v", uses, err)
	}
	check("LibraryUses", uses[0].Grants)
	varUses, err := s.LibraryVariableUses(ctx, v.ID)
	if err != nil || len(varUses) != 1 {
		t.Fatalf("variable uses = %v %v", varUses, err)
	}
	check("LibraryVariableUses", varUses[0].Grants)
	refused := errors.New("refused")
	var held Held
	look := func(h Held) error { held = h; return refused }
	if err := s.Delete(ctx, id, look); !errors.Is(err, refused) {
		t.Fatal(err)
	}
	check("hold", held.Grants)
	if err := s.Delete(ctx, id, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Undelete(ctx, id, 30, look); !errors.Is(err, refused) {
		t.Fatal(err)
	}
	check("holdTrashed", held.Grants)
	trash := func(viewer string) int {
		t.Helper()
		l, _, err := s.TrashList(ctx, TrashQuery{Viewer: viewer, Clusters: every, KeepDays: 30, ByTeam: true})
		if err != nil {
			t.Fatal(err)
		}
		return len(l)
	}
	if trash("u1") != 1 || trash("u2") != 1 || trash("m1") != 0 || trash("u3") != 0 {
		t.Error("the trash is the owner's and of those given edit")
	}
}

func TestPostgres_GrantsPassedAndAdministratorsRows(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	d := create(t, s, testDoc("web", "a"), "u1", Private)
	id := d.Doc.Metadata.ID
	listed := func(viewer string, manage Clusters) int {
		t.Helper()
		rows, _, err := s.List(ctx, ListQuery{Viewer: viewer, Clusters: Clusters{Every: true}, Manage: manage, Limit: 10})
		if err != nil {
			t.Fatal(err)
		}
		return len(rows)
	}
	if _, err := s.Pool.Exec(ctx, `INSERT INTO dash_dashboard_grants (dashboard_id, kind, principal, origin, level, expires_at, created_by) VALUES
		($1, 'user', 'past', 'share', 'edit', now() - interval '1 minute', 'u1'),
		($1, 'user', 'boss', 'admin', 'edit', now() + interval '1 hour', 'boss'),
		($1, 'user', 'kept', 'transfer', 'view', now() + interval '1 hour', 'u1')`, id); err != nil {
		t.Fatal(err)
	}
	if listed("past", Clusters{}) != 0 {
		t.Error("a passed row lists the dashboard")
	}
	if listed("boss", Clusters{}) != 0 || listed("boss", Clusters{Only: []string{"c2"}}) != 0 || listed("boss", Clusters{Only: []string{"c1"}}) != 1 {
		t.Error("an administrator's own access lists on the managed clusters alone")
	}
	if listed("kept", Clusters{}) != 1 {
		t.Error("a transfer row lists nothing")
	}
	got, err := s.Get(ctx, id)
	if err != nil || len(got.Grants) != 2 {
		t.Fatalf("the passed row is read: %+v %v", got.Grants, err)
	}
	if _, err := s.GrantRemove(ctx, id, GrantUser, "boss", nil); !errors.Is(err, ErrGrantAdmin) {
		t.Errorf("remove an administrator's = %v", err)
	}
	if _, err := s.GrantRemove(ctx, id, GrantUser, "past", nil); !errors.Is(err, ErrNotFound) {
		t.Errorf("remove a passed one = %v", err)
	}
	was, err := s.GrantRemove(ctx, id, GrantUser, "kept", nil)
	if err != nil || was.Origin != OriginTransfer || listed("kept", Clusters{}) != 0 {
		t.Fatalf("remove what a former owner keeps = %+v %v", was, err)
	}
	var n int
	if err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM dash_dashboard_grants WHERE principal = 'kept' AND expires_at <= now()`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("the transfer row is not kept ended: %d %v", n, err)
	}
	// the refusal of the check writes nothing
	refused := errors.New("refused")
	if _, err := s.GrantPut(ctx, id, Grant{Kind: GrantUser, Principal: "u9", Level: LevelView}, func(Held) error { return refused }); !errors.Is(err, refused) {
		t.Fatal(err)
	}
	if listed("u9", Clusters{}) != 0 {
		t.Error("a refused grant was written")
	}
}

func TestPostgres_GrantsAreAtMostFifty(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	id := create(t, s, testDoc("web", "a"), "u1", Shared).Doc.Metadata.ID
	for i := range MaxGrantsPerDashboard {
		if _, err := s.GrantPut(ctx, id, Grant{Kind: GrantUser, Principal: "p" + strconv.Itoa(i), Level: LevelView, CreatedBy: "u1"}, nil); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.GrantPut(ctx, id, Grant{Kind: GrantUser, Principal: "one-more", Level: LevelView, CreatedBy: "u1"}, nil); !errors.Is(err, ErrGrantLimit) {
		t.Errorf("one over = %v", err)
	}
	saw := LevelEdit
	if _, err := s.GrantPut(ctx, id, Grant{Kind: GrantUser, Principal: "p0", Level: LevelView, CreatedBy: "u1", Was: &saw}, nil); !errors.Is(err, ErrLineChanged) {
		t.Errorf("over another level = %v", err)
	}
	was, err := s.GrantPut(ctx, id, Grant{Kind: GrantUser, Principal: "p0", Level: LevelEdit, CreatedBy: "u1"}, nil)
	if err != nil || was == nil || was.Level != LevelView {
		t.Errorf("a change of one at the limit = %+v %v", was, err)
	}
}

func TestPostgres_GrantsAndPrivateLibraryVariables(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	private := newVariable(t, s, "ns", "c1", Private, "u1")
	d := create(t, s, variableTestDoc("one", map[string]string{"ns": private.ID}), "u1", Private)
	id := d.Doc.Metadata.ID
	var held *PrivateVariables
	if _, err := s.GrantPut(ctx, id, Grant{Kind: GrantUser, Principal: "u2", Level: LevelView}, nil); !errors.As(err, &held) || !slices.Equal(held.Names, []string{"ns"}) {
		t.Fatalf("give with a private variable = %v", err)
	}
	// a given dashboard takes no private variable in
	plain := create(t, s, variableTestDoc("two", nil), "u1", Private).Doc.Metadata.ID
	if _, err := s.GrantPut(ctx, plain, Grant{Kind: GrantUser, Principal: "u2", Level: LevelView}, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Update(ctx, plain, 1, variableTestDoc("two", map[string]string{"ns": private.ID}), Private, "u1", "x", keepAll, nil); !errors.Is(err, ErrLibraryVariableMissing) {
		t.Errorf("a given dashboard links a private variable: %v", err)
	}
	// and a variable a given dashboard uses is not made private
	shared := newVariable(t, s, "pod", "c1", Shared, "u1")
	three := create(t, s, variableTestDoc("three", map[string]string{"pod": shared.ID}), "u1", Private).Doc.Metadata.ID
	if _, err := s.GrantPut(ctx, three, Grant{Kind: GrantUser, Principal: "u2", Level: LevelView}, nil); err != nil {
		t.Fatal(err)
	}
	next := shared
	next.Visibility = Private
	var inUse *LibraryVariableInUse
	if _, err := s.LibraryVariableUpdate(ctx, shared.ID, shared.Version, next, nil); !errors.As(err, &inUse) {
		t.Errorf("a variable of a given dashboard made private = %v", err)
	}
}

func TestPostgres_GrantsNameWhomTheyNameAndPeopleAreFound(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	if _, err := s.Pool.Exec(ctx, `INSERT INTO organizations (type, name) VALUES ('team', 'infra')`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Pool.Exec(ctx, `INSERT INTO auth_users (id, name, email, password_hash) VALUES
		('u2', 'Bea Kim', 'bea@example.com', ''), ('u3', 'Ann Lee', 'ann@kim.example', ''), ('u4', 'Cho', 'cho@example.com', '')`); err != nil {
		t.Fatal(err)
	}
	infra := strconv.Itoa(teamIDOf(t, s, "infra"))
	id := create(t, s, testDoc("web", "a"), "u1", Private).Doc.Metadata.ID
	for _, g := range []Grant{{Kind: GrantUser, Principal: "u2"}, {Kind: GrantUser, Principal: "gone"}, {Kind: GrantTeam, Principal: infra}} {
		g.Level, g.CreatedBy = LevelView, "u1"
		if _, err := s.GrantPut(ctx, id, g, nil); err != nil {
			t.Fatal(err)
		}
	}
	rows, err := s.GrantList(ctx, id)
	if err != nil || len(rows) != 3 {
		t.Fatalf("list = %+v %v", rows, err)
	}
	named := map[string]Grant{}
	for _, g := range rows {
		named[g.Principal] = g
	}
	if g := named["u2"]; g.Name != "Bea Kim" || g.Email != "bea@example.com" || g.CreatedBy != "u1" || g.CreatedAt.IsZero() {
		t.Errorf("a person's row = %+v", g)
	}
	if g := named[infra]; g.Name != "infra" || g.Email != "" {
		t.Errorf("a team's row = %+v", g)
	}
	if g := named["gone"]; g.Name != "" || g.Email != "" {
		t.Errorf("the row of one who is not there = %+v", g)
	}
	people, err := s.People(ctx, []string{"u2", "gone"})
	if err != nil || len(people) != 1 || people["u2"].Email != "bea@example.com" {
		t.Errorf("people = %+v %v", people, err)
	}
	// name or email, in any case, in name order, up to the limit; a % is a letter
	found, err := s.PeopleSearch(ctx, "KIM", 10)
	if err != nil || len(found) != 2 || found[0].ID != "u3" || found[1].ID != "u2" {
		t.Errorf("search = %+v %v", found, err)
	}
	if found, err = s.PeopleSearch(ctx, "example", 1); err != nil || len(found) != 1 || found[0].ID != "u3" {
		t.Errorf("search to the limit = %+v %v", found, err)
	}
	if found, err = s.PeopleSearch(ctx, "%%", 10); err != nil || len(found) != 0 {
		t.Errorf("search of signs = %+v %v", found, err)
	}
}

// An administrator's own access makes nobody else a reader: a private variable is linked, and a used one made private.
func TestPostgres_GrantsAnAdministratorsRowIsNoOtherReader(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	private := newVariable(t, s, "ns", "c1", Private, "u1")
	shared := newVariable(t, s, "pod", "c1", Shared, "u1")
	id := create(t, s, variableTestDoc("one", map[string]string{"pod": shared.ID}), "u1", Private).Doc.Metadata.ID
	if _, err := s.Pool.Exec(ctx, `INSERT INTO dash_dashboard_grants (dashboard_id, kind, principal, origin, level, created_by)
		VALUES ($1, 'user', 'boss', 'admin', 'view', 'boss')`, id); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Update(ctx, id, 1, variableTestDoc("one", map[string]string{"ns": private.ID, "pod": shared.ID}), Private, "u1", "x", keepAll, nil); err != nil {
		t.Errorf("a private variable linked beside an administrator's row: %v", err)
	}
	next := shared
	next.Visibility = Private
	if _, err := s.LibraryVariableUpdate(ctx, shared.ID, shared.Version, next, nil); err != nil {
		t.Errorf("a variable of it made private: %v", err)
	}
}

// A grant waits for a variable that is being made private and is then refused.
func TestPostgres_GrantsWaitForAVariableBeingMadePrivate(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	v := newVariable(t, s, "ns", "c1", Shared, "u1")
	id := create(t, s, variableTestDoc("one", map[string]string{"ns": v.ID}), "u1", Private).Doc.Metadata.ID
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `UPDATE dash_library_variables SET visibility = 'private' WHERE id = $1`, v.ID); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := s.GrantPut(ctx, id, Grant{Kind: GrantUser, Principal: "u2", Level: LevelView, CreatedBy: "u1"}, nil)
		done <- err
	}()
	select {
	case err := <-done:
		t.Fatalf("the grant did not wait for the variable: %v", err)
	case <-time.After(500 * time.Millisecond):
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	var private *PrivateVariables
	if err := <-done; !errors.As(err, &private) {
		t.Fatalf("grant = %v, want the refusal of the private variable", err)
	}
}

// Of two writes that saw no line, the second waits for the first and is then refused: it compares what is committed.
func TestPostgres_AGrantWriteWaitsAndComparesWhatIsCommitted(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	id := create(t, s, testDoc("web", "a"), "u1", Private).Doc.Metadata.ID
	none := ""
	line := func(level string) Grant {
		return Grant{Kind: GrantUser, Principal: "u2", Level: level, CreatedBy: "u1", Was: &none}
	}
	done := make(chan error, 1)
	if _, err := s.GrantPut(ctx, id, line(LevelView), func(Held) error {
		go func() {
			_, err := s.GrantPut(ctx, id, line(LevelEdit), nil)
			done <- err
		}()
		select {
		case err := <-done:
			t.Errorf("the second wrote while the first held the row: %v", err)
			done <- err
		case <-time.After(500 * time.Millisecond):
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := <-done; !errors.Is(err, ErrLineChanged) {
		t.Errorf("the second = %v", err)
	}
	var level string
	if err := s.Pool.QueryRow(ctx, `SELECT level FROM dash_dashboard_grants WHERE dashboard_id = $1`, id).Scan(&level); err != nil || level != LevelView {
		t.Errorf("the line = %q %v", level, err)
	}
}
