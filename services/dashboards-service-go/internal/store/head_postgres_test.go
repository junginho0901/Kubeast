package store

import (
	"context"
	"errors"
	"reflect"
	"testing"

	"github.com/google/uuid"
)

// Head answers a dashboard as the list shows it, from its metadata alone, and ErrNotFound for none, a deleted one and an
// id that is no UUID.
func TestPostgres_HeadIsTheDashboardAsTheListShowsIt(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	d := create(t, s, testDoc("web", "team-a"), "u1", Shared)
	head, err := s.Head(ctx, d.Doc.Metadata.ID)
	if err != nil {
		t.Fatal(err)
	}
	m := d.Doc.Metadata
	want := Summary{ID: m.ID, Name: m.Name, Title: m.Title, Folder: m.Folder, Tags: m.Tags, Scope: m.Scope, Owner: "u1",
		Visibility: Shared, Version: 1, UpdatedAt: d.UpdatedAt, EditAccess: EditInherit, NoFolderLists: true}
	if !reflect.DeepEqual(head, want) {
		t.Fatalf("Head = %+v, want %+v", head, want)
	}
	if err := s.Delete(ctx, m.ID, nil); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{m.ID, uuid.NewString(), "not-a-uuid"} {
		if _, err := s.Head(ctx, id); !errors.Is(err, ErrNotFound) {
			t.Errorf("Head(%s) = %v, want ErrNotFound", id, err)
		}
	}
}
