package store

import (
	"context"
	"testing"
)

// A library panel's and variable's edit_access (00074) is read by every read of the row, the one a write holds too; a
// write that names none keeps it.
func TestPostgres_LibraryEditAccessIsReadWithEveryRow(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	all := LibraryListQuery{Viewer: "u1", Clusters: Clusters{Every: true}, Limit: 10}
	is := func(where, got, want string) {
		t.Helper()
		if got != want {
			t.Errorf("%s edit_access = %q, want %q", where, got, want)
		}
	}

	p := newLibrary(t, s, "cpu", "")
	is("a new panel's", p.EditAccess, EditInherit)
	closed := p
	closed.EditAccess = EditOwner
	p, err := s.LibraryUpdate(ctx, p.ID, 1, closed, func(h Held) error { is("the held panel's", h.EditAccess, EditInherit); return nil })
	if err != nil {
		t.Fatal(err)
	}
	is("the saved panel's", p.EditAccess, EditOwner)
	unnamed := p
	unnamed.EditAccess = ""
	if p, err = s.LibraryUpdate(ctx, p.ID, 2, unnamed, func(h Held) error { is("the held panel's", h.EditAccess, EditOwner); return nil }); err != nil {
		t.Fatal(err)
	}
	is("a save without it left the panel's", p.EditAccess, EditOwner)
	got, err := s.LibraryGet(ctx, p.ID)
	if err != nil {
		t.Fatal(err)
	}
	is("LibraryGet", got.EditAccess, EditOwner)
	many, err := s.LibraryMany(ctx, []string{p.ID}, nil)
	if err != nil {
		t.Fatal(err)
	}
	is("LibraryMany", many[p.ID].EditAccess, EditOwner)
	list, _, err := s.LibraryList(ctx, all)
	if err != nil || len(list) != 1 {
		t.Fatalf("LibraryList = %+v, %v", list, err)
	}
	is("LibraryList", list[0].EditAccess, EditOwner)

	v := newVariable(t, s, "job", "c1", Shared, "u1")
	is("a new variable's", v.EditAccess, EditInherit)
	change := v
	change.EditAccess = EditOwner
	if v, err = s.LibraryVariableUpdate(ctx, v.ID, 1, change, nil); err != nil {
		t.Fatal(err)
	}
	change = v
	change.EditAccess = ""
	if v, err = s.LibraryVariableUpdate(ctx, v.ID, 2, change, func(h Held) error { is("the held variable's", h.EditAccess, EditOwner); return nil }); err != nil {
		t.Fatal(err)
	}
	is("a save without it left the variable's", v.EditAccess, EditOwner)
	vars, _, err := s.LibraryVariableList(ctx, all)
	if err != nil || len(vars) != 1 {
		t.Fatalf("LibraryVariableList = %+v, %v", vars, err)
	}
	is("LibraryVariableList", vars[0].EditAccess, EditOwner)
	byID, err := s.LibraryVariableMany(ctx, []string{v.ID})
	if err != nil {
		t.Fatal(err)
	}
	is("LibraryVariableMany", byID[v.ID].EditAccess, EditOwner)
}
