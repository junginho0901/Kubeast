package store

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"
)

func savedView(owner, title string) SavedView {
	return SavedView{ID: uuid.NewString(), Owner: owner, Cluster: "c1", Signal: "logs", Title: title, Visibility: Private, State: []byte(`{"q":"x"}`)}
}

func TestPostgres_SavedViewsAreSeenByVisibilityAndKeptWithinTheirLimits(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	mine, err := s.SavedViewCreate(ctx, savedView("u1", "Web Errors"))
	if err != nil {
		t.Fatal(err)
	}
	shared := savedView("u2", "web slow")
	shared.Visibility = Shared
	shared.Signal = "traces"
	if _, err := s.SavedViewCreate(ctx, shared); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SavedViewCreate(ctx, savedView("u2", "web private")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SavedViewCreate(ctx, savedView("u1", "web errors")); !errors.Is(err, ErrSavedViewNameTaken) {
		t.Fatalf("the title in another case = %v", err)
	}

	got, next, err := s.SavedViewList(ctx, SavedViewQuery{Viewer: "u1", Clusters: Clusters{Every: true}, Text: "web"})
	if err != nil || next != "" || len(got) != 2 {
		t.Fatalf("u1's list = %+v %q %v", got, next, err)
	}
	if got, _, _ := s.SavedViewList(ctx, SavedViewQuery{Viewer: "u1", Clusters: Clusters{Only: []string{"c2"}}}); len(got) != 0 {
		t.Fatalf("another cluster's list = %+v", got)
	}
	if got, _, _ := s.SavedViewList(ctx, SavedViewQuery{Viewer: "u1", Clusters: Clusters{Every: true}, Signal: "traces"}); len(got) != 1 {
		t.Fatalf("signal filter = %+v", got)
	}
	page, next, err := s.SavedViewList(ctx, SavedViewQuery{Viewer: "u1", Clusters: Clusters{Every: true}, Limit: 1})
	if err != nil || len(page) != 1 || next == "" {
		t.Fatalf("page 1 = %+v %q %v", page, next, err)
	}
	if rest, next, err := s.SavedViewList(ctx, SavedViewQuery{Viewer: "u1", Clusters: Clusters{Every: true}, Limit: 1, After: next}); err != nil || len(rest) != 1 || rest[0].ID == page[0].ID || next != "" {
		t.Fatalf("page 2 = %+v %q %v", rest, next, err)
	}

	title := "renamed"
	before, after, err := s.SavedViewUpdate(ctx, mine.ID, SavedViewPatch{Title: &title}, nil)
	if err != nil || before.Title != "Web Errors" || after.Title != "renamed" || string(after.State) == "" || !after.UpdatedAt.After(before.UpdatedAt) {
		t.Fatalf("update = %+v %+v %v", before, after, err)
	}
	refused := errors.New("refused")
	if _, _, err := s.SavedViewUpdate(ctx, mine.ID, SavedViewPatch{Title: &title}, func(SavedViewSummary) error { return refused }); !errors.Is(err, refused) {
		t.Fatalf("a refused update = %v", err)
	}
	if _, err := s.SavedViewDelete(ctx, mine.ID, func(SavedViewSummary) error { return refused }); !errors.Is(err, refused) {
		t.Fatalf("a refused delete = %v", err)
	}
	if gone, err := s.SavedViewDelete(ctx, mine.ID, nil); err != nil || gone.ID != mine.ID {
		t.Fatalf("delete = %+v %v", gone, err)
	}
	if _, err := s.SavedViewGet(ctx, mine.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("get after delete = %v", err)
	}

	// an owner keeps at most MaxSavedViewsPerOwner
	for i := 0; i < MaxSavedViewsPerOwner; i++ {
		v := savedView("u3", uuid.NewString())
		if _, err := s.SavedViewCreate(ctx, v); err != nil {
			t.Fatalf("view %d: %v", i, err)
		}
	}
	if _, err := s.SavedViewCreate(ctx, savedView("u3", "one more")); !errors.Is(err, ErrSavedViewLimit) {
		t.Fatalf("past the cap = %v", err)
	}
}
