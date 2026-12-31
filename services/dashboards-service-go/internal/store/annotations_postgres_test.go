package store

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"
)

func note(dashboardID, text string, at time.Time) Annotation {
	return Annotation{ID: uuid.NewString(), DashboardID: dashboardID, Text: text, At: at, Author: "u1", Tags: []string{"deploy"}}
}

func TestPostgres_AnnotationsAreReadByRangeInOrderAndGoWithTheirDashboard(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	d := create(t, s, testDoc("one", "team-a"), "u1", Shared)
	other := create(t, s, testDoc("two", "team-a"), "u1", Shared)
	id := d.Doc.Metadata.ID
	base := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)

	end := base.Add(2 * time.Hour)
	span := note(id, "span", base)
	span.End = &end
	for _, a := range []Annotation{note(id, "late", base.Add(5*time.Hour)), span, note(id, "early", base.Add(-3*time.Hour)), note(other.Doc.Metadata.ID, "elsewhere", base)} {
		if _, err := s.AnnotationCreate(ctx, a, nil); err != nil {
			t.Fatalf("create %s: %v", a.Text, err)
		}
	}

	all, more, err := s.AnnotationList(ctx, AnnotationQuery{DashboardID: id})
	if err != nil || more || len(all) != 3 || all[0].Text != "early" || all[1].Text != "span" || all[2].Text != "late" {
		t.Fatalf("all = %+v %v %v", all, more, err)
	}
	// a range note is in a window that holds only its tail; a window before everything holds the first note alone
	got, _, _ := s.AnnotationList(ctx, AnnotationQuery{DashboardID: id, From: base.Add(time.Hour), To: base.Add(90 * time.Minute)})
	if len(got) != 1 || got[0].Text != "span" || got[0].End == nil || !got[0].End.Equal(end) {
		t.Fatalf("window = %+v", got)
	}
	got, _, _ = s.AnnotationList(ctx, AnnotationQuery{DashboardID: id, To: base.Add(-2 * time.Hour)})
	if len(got) != 1 || got[0].Text != "early" || len(got[0].Tags) != 1 {
		t.Fatalf("before = %+v", got)
	}
	got, more, _ = s.AnnotationList(ctx, AnnotationQuery{DashboardID: id, Limit: 2})
	if len(got) != 2 || !more {
		t.Fatalf("limit = %+v %v", got, more)
	}

	// the delete of a dashboard keeps its notes in their table and a read of them answers none; an undelete reads them again
	if err := s.Delete(ctx, id, nil); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.AnnotationList(ctx, AnnotationQuery{DashboardID: id}); err != nil {
		t.Fatalf("list of a deleted dashboard = %v", err)
	}
	var left int
	if err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM dash_annotations WHERE dashboard_id = $1`, id).Scan(&left); err != nil || left != 3 {
		t.Fatalf("notes kept after the delete = %d %v, want 4", left, err)
	}
	if got, _, _ := s.AnnotationList(ctx, AnnotationQuery{DashboardID: id}); len(got) != 0 {
		t.Fatalf("a deleted dashboard's notes are read: %+v", got)
	}
	if left, _, _ := s.AnnotationList(ctx, AnnotationQuery{DashboardID: other.Doc.Metadata.ID}); len(left) != 1 {
		t.Fatalf("the other dashboard's notes = %+v", left)
	}
	if _, err := s.AnnotationCreate(ctx, note(id, "late", base), nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("create on a deleted dashboard = %v", err)
	}
}

func TestPostgres_AnAnnotationDeleteSaysWhatItRemovedAndRunsTheCheck(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	d := create(t, s, testDoc("one", "team-a"), "u1", Shared)
	id := d.Doc.Metadata.ID
	a, err := s.AnnotationCreate(ctx, note(id, "kept", time.Now()), nil)
	if err != nil {
		t.Fatal(err)
	}
	refused := errors.New("refused")
	if _, err := s.AnnotationDelete(ctx, id, a.ID, func(Held) error { return refused }); !errors.Is(err, refused) {
		t.Fatalf("delete with a refusing check = %v", err)
	}
	if _, err := s.AnnotationCreate(ctx, note(id, "no", time.Now()), func(Held) error { return refused }); !errors.Is(err, refused) {
		t.Fatalf("create with a refusing check = %v", err)
	}
	if got, _, _ := s.AnnotationList(ctx, AnnotationQuery{DashboardID: id}); len(got) != 1 {
		t.Fatalf("after the refusals = %+v", got)
	}
	// a note of another dashboard is not removed through this one
	other := create(t, s, testDoc("two", "team-a"), "u1", Shared)
	if _, err := s.AnnotationDelete(ctx, other.Doc.Metadata.ID, a.ID, nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("delete through another dashboard = %v", err)
	}
	gone, err := s.AnnotationDelete(ctx, id, a.ID, nil)
	if err != nil || gone.Text != "kept" || gone.Author != "u1" {
		t.Fatalf("delete = %+v %v", gone, err)
	}
	if _, err := s.AnnotationDelete(ctx, id, a.ID, nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second delete = %v", err)
	}
}

func TestPostgres_ADashboardHoldsAtMostItsLimitOfAnnotations(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	d := create(t, s, testDoc("one", "team-a"), "u1", Shared)
	id := d.Doc.Metadata.ID
	// the rows come in one statement: the limit is the add's check, not what the table can hold
	if _, err := s.Pool.Exec(ctx, `INSERT INTO dash_annotations (id, dashboard_id, at_time, text, author_user_id)
		SELECT gen_random_uuid(), $1, now(), 'n' || g, 'u1' FROM generate_series(1, $2) g`, id, MaxAnnotationsPerDashboard); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AnnotationCreate(ctx, note(id, "one too many", time.Now()), nil); !errors.Is(err, ErrAnnotationLimit) {
		t.Fatalf("add past the limit = %v", err)
	}
	// a delete makes room for one
	var first string
	if err := s.Pool.QueryRow(ctx, `SELECT id::text FROM dash_annotations WHERE dashboard_id = $1 LIMIT 1`, id).Scan(&first); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AnnotationDelete(ctx, id, first, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AnnotationCreate(ctx, note(id, "fits", time.Now()), nil); err != nil {
		t.Fatalf("add after a delete = %v", err)
	}
}

func TestPostgres_TheAnnotationTableRefusesWhatItsChecksRefuse(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	d := create(t, s, testDoc("one", "team-a"), "u1", Shared)
	id := d.Doc.Metadata.ID
	now := time.Now()
	before := now.Add(-time.Hour)
	back := note(id, "ends before it starts", now)
	back.End = &before
	long := note(id, fmt.Sprintf("%0501d", 0), now)
	tags := note(id, "tags", now)
	tags.Tags = []string{"a", "b", "c", "d", "e", "f"}
	empty := note(id, "", now)
	for name, a := range map[string]Annotation{"end before start": back, "text past 500": long, "six tags": tags, "empty text": empty} {
		if _, err := s.AnnotationCreate(ctx, a, nil); err == nil {
			t.Errorf("%s was stored", name)
		}
	}
}

// Migration 00075's two columns: a note nobody changed reads them empty, a change keeps who made it and when it was made.
func TestPostgres_AnAnnotationIsChangedAndSaysWhoChangedItLast(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	id := create(t, s, testDoc("one", "team-a"), "u1", Shared).Doc.Metadata.ID
	other := create(t, s, testDoc("two", "team-a"), "u1", Shared).Doc.Metadata.ID
	at := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	made, err := s.AnnotationCreate(ctx, note(id, "first", at), nil)
	if err != nil || made.UpdatedBy != "" || made.UpdatedAt != nil {
		t.Fatalf("create = %+v %v", made, err)
	}
	change := func(a Annotation) (Annotation, error) {
		end := at.Add(time.Hour)
		a.Text, a.End, a.Panel, a.Tags, a.UpdatedBy = "second", &end, "req-rate", []string{"rollback"}, "u2"
		return a, nil
	}
	before, after, err := s.AnnotationUpdate(ctx, id, made.ID, nil, change)
	if err != nil || before.Text != "first" || after.Text != "second" || after.Panel != "req-rate" || after.End == nil || len(after.Tags) != 1 ||
		after.Tags[0] != "rollback" || after.Author != "u1" || !after.CreatedAt.Equal(made.CreatedAt) || after.UpdatedBy != "u2" || after.UpdatedAt == nil {
		t.Fatalf("update = %+v -> %+v %v", before, after, err)
	}
	listed, _, err := s.AnnotationList(ctx, AnnotationQuery{DashboardID: id})
	if err != nil || len(listed) != 1 || listed[0].Text != "second" || listed[0].UpdatedBy != "u2" || listed[0].UpdatedAt == nil {
		t.Fatalf("list = %+v %v", listed, err)
	}
	// another dashboard's id finds no such note, and a refusal of the change or of the row leaves it
	if _, _, err := s.AnnotationUpdate(ctx, other, made.ID, nil, change); !errors.Is(err, ErrNotFound) {
		t.Errorf("another dashboard's note = %v", err)
	}
	refused := errors.New("refused")
	keep := func(a Annotation) (Annotation, error) { a.Text = "third"; return a, refused }
	if _, _, err := s.AnnotationUpdate(ctx, id, made.ID, nil, keep); !errors.Is(err, refused) {
		t.Errorf("a refused change = %v", err)
	}
	if _, _, err := s.AnnotationUpdate(ctx, id, made.ID, func(Held) error { return refused }, change); !errors.Is(err, refused) {
		t.Errorf("a refused row = %v", err)
	}
	if listed, _, _ = s.AnnotationList(ctx, AnnotationQuery{DashboardID: id}); listed[0].Text != "second" {
		t.Errorf("after the refusals = %q", listed[0].Text)
	}
}
