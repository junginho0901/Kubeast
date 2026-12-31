package store

import (
	"context"
	"errors"
	"reflect"
	"testing"
)

// A save and a delete run their check on the row they hold, as it is when they lock it, before the version is
// compared: a refusal is answered as the check gave it and changes nothing.
func TestPostgres_AWriteChecksTheRowItHolds(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	d := create(t, s, testDoc("web", "team-a"), "u1", Shared)
	id := d.Doc.Metadata.ID
	if _, err := s.Update(ctx, id, 1, d.Doc, Private, "u1", "private now", keepAll, nil); err != nil {
		t.Fatal(err)
	}

	refused := errors.New("refused")
	var seen []Held
	check := func(h Held) error {
		seen = append(seen, h)
		return refused
	}
	if _, err := s.Update(ctx, id, 9, d.Doc, Shared, "u2", "", keepAll, check); !errors.Is(err, refused) {
		t.Fatalf("a save at a wrong version that the check refuses: %v, want the check's error", err)
	}
	if err := s.Delete(ctx, id, check); !errors.Is(err, refused) {
		t.Fatalf("a delete the check refuses: %v", err)
	}
	want := Held{Owner: "u1", Visibility: Private, Cluster: "c1", Folder: "team-a", Name: "web", Version: 2, EditAccess: EditInherit, Lists: []Folder{}, Release: new(bool)}
	if len(seen) != 2 || !reflect.DeepEqual(seen[0], want) || !reflect.DeepEqual(seen[1], want) {
		t.Fatalf("the checks saw %+v, want %+v twice", seen, want)
	}
	got, err := s.Get(ctx, id)
	if err != nil || got.Visibility != Private || got.Doc.Metadata.Version != 2 {
		t.Fatalf("after the refused writes: %+v, %v", got, err)
	}
	if got := keptVersions(t, s, id); len(got) != 2 {
		t.Fatalf("the refused writes left versions %v", got)
	}

	pass := func(Held) error { return nil }
	if _, err := s.Update(ctx, id, 2, d.Doc, Private, "u1", "", keepAll, pass); err != nil {
		t.Fatalf("a save the check lets through: %v", err)
	}
	if err := s.Delete(ctx, id, pass); err != nil {
		t.Fatalf("a delete the check lets through: %v", err)
	}
	if err := s.Delete(ctx, id, pass); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a second delete: %v", err)
	}
}
