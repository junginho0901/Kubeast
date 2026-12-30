package store

import (
	"context"
	"errors"
	"testing"
	"time"
)

// The administrators' list, their own access and the transfer (api/admin.go holds who may).
func TestPostgres_AdminListAccessAndTransfer(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	if _, err := s.Pool.Exec(ctx, `INSERT INTO auth_users (id, name, email, password_hash) VALUES ('u2', 'Two', 'two@x', '')`); err != nil {
		t.Fatal(err)
	}
	d := create(t, s, testDoc("web", "a"), "u1", Private)
	id := d.Doc.Metadata.ID
	create(t, s, testDoc("web", "a"), "u2", Private)
	keep := Retention{Keep: 50}

	rows, next, err := s.Managed(ctx, ManagedQuery{Clusters: Clusters{Every: true}, Limit: 1})
	if err != nil || len(rows) != 1 || next == "" {
		t.Fatalf("first page = %+v %q %v", rows, next, err)
	}
	rows, next, err = s.Managed(ctx, ManagedQuery{Clusters: Clusters{Every: true}, Limit: 1, After: next})
	if err != nil || len(rows) != 1 || next != "" {
		t.Fatalf("second page = %+v %q %v", rows, next, err)
	}
	rows, _, err = s.Managed(ctx, ManagedQuery{Clusters: Clusters{Every: true}, OwnerDeleted: true, Limit: 10})
	if err != nil || len(rows) != 1 || rows[0].Owner != "u1" || !rows[0].OwnerDeleted {
		t.Fatalf("owner deleted = %+v %v", rows, err)
	}
	if rows, _, err = s.Managed(ctx, ManagedQuery{Clusters: Clusters{Only: []string{"c2"}}, Limit: 10}); err != nil || len(rows) != 0 {
		t.Fatalf("another cluster = %+v %v", rows, err)
	}

	refused := errors.New("refused")
	no := func(Held) error { return refused }
	if err := s.AdminAccessOpen(ctx, id, "boss", time.Now().Add(time.Hour), no); !errors.Is(err, refused) {
		t.Fatalf("refused open = %v", err)
	}
	if err := s.AdminAccessEnd(ctx, id, "boss"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("end of none = %v", err)
	}
	for range 2 {
		if err := s.AdminAccessOpen(ctx, id, "boss", time.Now().Add(time.Hour), nil); err != nil {
			t.Fatal(err)
		}
	}
	got, err := s.Get(ctx, id)
	if err != nil || len(got.Grants) != 1 || got.Grants[0].Origin != OriginAdmin || len(got.Recent) != 1 {
		t.Fatalf("after the access = %+v %+v %v", got.Grants, got.Recent, err)
	}
	if err := s.AdminAccessEnd(ctx, id, "boss"); err != nil {
		t.Fatal(err)
	}
	if got, err = s.Get(ctx, id); err != nil || len(got.Grants) != 0 || len(got.Recent) != 1 {
		t.Fatalf("after the end = %+v %+v %v", got.Grants, got.Recent, err)
	}

	if name, err := s.FreeName(ctx, "u2", d.Doc.Metadata.Folder, []string{"web", "web-2"}); err != nil || name != "web-2" {
		t.Fatalf("free name = %q %v", name, err)
	}
	if _, err := s.TransferOwner(ctx, id, OwnerTransfer{NewOwner: "u2", By: "u1", Name: "web"}, keep, nil); !errors.Is(err, ErrNameTaken) {
		t.Fatalf("a taken name = %v", err)
	}
	if _, err := s.TransferOwner(ctx, id, OwnerTransfer{NewOwner: "u2", By: "u1", Name: "web-2"}, keep, no); !errors.Is(err, refused) {
		t.Fatalf("refused transfer = %v", err)
	}
	moved, err := s.TransferOwner(ctx, id, OwnerTransfer{NewOwner: "u2", By: "u1", Name: "web-2", Message: "Transferred to a new owner"}, keep, nil)
	if err != nil || moved.Owner != "u2" || moved.Doc.Metadata.Name != "web-2" || moved.Doc.Metadata.Version != d.Doc.Metadata.Version+1 {
		t.Fatalf("transfer = %+v %v", moved, err)
	}
	if len(moved.Grants) != 1 || moved.Grants[0].Principal != "u1" || moved.Grants[0].Origin != OriginTransfer || moved.Grants[0].Level != LevelEdit {
		t.Fatalf("what the old owner keeps = %+v", moved.Grants)
	}
}

// A transfer that writes a new version keeps the value "folder" of a dashboard under a narrowed list: written "shared",
// a release that knows no lists would show it to everyone.
func TestPostgres_ATransferKeepsTheFolderValue(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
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
	id := create(t, s, testDoc("web", "team"), "u1", Shared).Doc.Metadata.ID
	moved, err := s.TransferOwner(ctx, id, OwnerTransfer{NewOwner: "u2", By: "u1", Name: "web-2", Message: "Transferred to a new owner"}, Retention{Keep: 50}, nil)
	if err != nil || moved.Doc.Metadata.Name != "web-2" || !moved.InFolder || moved.Visibility != Shared {
		t.Fatalf("transfer = %+v %v", moved, err)
	}
	var stored string
	if err := s.Pool.QueryRow(ctx, `SELECT visibility FROM dash_dashboards WHERE id = $1`, id).Scan(&stored); err != nil || stored != "folder" {
		t.Errorf("stored = %q %v", stored, err)
	}
}
