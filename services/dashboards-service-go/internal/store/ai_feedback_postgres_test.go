package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
)

func mark(user, dashboard, value, reason string) AIFeedback {
	return AIFeedback{ID: uuid.NewString(), UserID: user, Cluster: "c1", DashboardID: dashboard, Surface: "editor", Task: "explain_panel",
		AnswerID: uuid.NewString(), Value: value, Reason: reason, Model: "m-1"}
}

func TestPostgres_AMarkIsOneRowPerPersonAndAnswerAndAChangedMindIsTheSameRow(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	d := create(t, s, testDoc("one", "team-a"), "u1", Shared)
	f := mark("u1", d.Doc.Metadata.ID, "down", "wrong")
	if changed, err := s.AIFeedbackPut(ctx, f); err != nil || changed {
		t.Fatalf("first = %v %v", changed, err)
	}
	again := f
	again.ID, again.Value, again.Reason, again.Model, again.Surface = uuid.NewString(), "up", "", "other", "view"
	if changed, err := s.AIFeedbackPut(ctx, again); err != nil || !changed {
		t.Fatalf("again = %v %v", changed, err)
	}
	var n int
	var value, reason, model, surface string
	if err := s.Pool.QueryRow(ctx, `SELECT count(*), max(value), max(reason), max(model), max(surface) FROM dash_ai_feedback`).Scan(&n, &value, &reason, &model, &surface); err != nil {
		t.Fatal(err)
	}
	if n != 1 || value != "up" || reason != "" || model != "m-1" || surface != "editor" {
		t.Fatalf("rows = %d %s %q %s %s", n, value, reason, model, surface)
	}
	// another person's mark of the same answer is a row of its own
	other := f
	other.ID, other.UserID = uuid.NewString(), "u2"
	if _, err := s.AIFeedbackPut(ctx, other); err != nil {
		t.Fatal(err)
	}
	if err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM dash_ai_feedback`).Scan(&n); err != nil || n != 2 {
		t.Fatalf("rows = %d %v", n, err)
	}
}

func TestPostgres_TheChecksHoldTheListsAndAnEmptyDashboardIsNull(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	if _, err := s.AIFeedbackPut(ctx, mark("u1", "", "up", "wrong")); err == nil {
		t.Fatal("a reason on a good mark was stored")
	}
	bad := mark("u1", "", "down", "wrong")
	bad.Task = "delete"
	if _, err := s.AIFeedbackPut(ctx, bad); err == nil {
		t.Fatal("a task off the list was stored")
	}
	for _, task := range AIFeedbackTasks {
		ok := mark("u1", "", "up", "")
		ok.Task = task
		if _, err := s.AIFeedbackPut(ctx, ok); err != nil {
			t.Fatalf("task %s of the list was refused: %v", task, err)
		}
	}
	if _, err := s.AIFeedbackPut(ctx, mark("u1", "", "down", "slow")); err != nil {
		t.Fatal(err)
	}
	var isNull bool
	if err := s.Pool.QueryRow(ctx, `SELECT dashboard_id IS NULL FROM dash_ai_feedback`).Scan(&isNull); err != nil || !isNull {
		t.Fatalf("dashboard_id null = %v %v", isNull, err)
	}
}

func TestPostgres_ADashboardRemovedLeavesTheMarkWithNoDashboard(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	d := create(t, s, testDoc("gone", "team-a"), "u1", Shared)
	if _, err := s.AIFeedbackPut(ctx, mark("u1", d.Doc.Metadata.ID, "up", "")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Pool.Exec(ctx, `DELETE FROM dash_dashboards WHERE id = $1`, d.Doc.Metadata.ID); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM dash_ai_feedback WHERE dashboard_id IS NULL`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("rows = %d %v", n, err)
	}
}

func TestPostgres_APersonPastTheDayLimitAddsNoNewRowButMayChangeAnOld(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	first := mark("u1", "", "up", "")
	if _, err := s.AIFeedbackPut(ctx, first); err != nil {
		t.Fatal(err)
	}
	// fill the day to the limit with rows made at once
	if _, err := s.Pool.Exec(ctx, `INSERT INTO dash_ai_feedback (id, user_id, cluster_id, surface, task, answer_id, value)
		SELECT gen_random_uuid(), 'u1', 'c1', 'view', 'adjust', gen_random_uuid(), 'up' FROM generate_series(1, $1)`, MaxAIFeedbackPerDay-1); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AIFeedbackPut(ctx, mark("u1", "", "up", "")); !errors.Is(err, ErrAIFeedbackLimit) {
		t.Fatalf("past the limit = %v", err)
	}
	first.Value, first.Reason = "down", "unclear"
	if changed, err := s.AIFeedbackPut(ctx, first); err != nil || !changed {
		t.Fatalf("change past the limit = %v %v", changed, err)
	}
	if _, err := s.AIFeedbackPut(ctx, mark("u2", "", "up", "")); err != nil {
		t.Fatalf("another person = %v", err)
	}
}

func TestPostgres_PruneDropsTheRowsPastTheirKeepAlone(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	old, fresh := mark("u1", "", "up", ""), mark("u1", "", "up", "")
	for _, f := range []AIFeedback{old, fresh} {
		if _, err := s.AIFeedbackPut(ctx, f); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Pool.Exec(ctx, `UPDATE dash_ai_feedback SET created_at = now() - interval '100 days' WHERE answer_id = $1`, old.AnswerID); err != nil {
		t.Fatal(err)
	}
	n, err := s.AIFeedbackPrune(ctx, time.Now().AddDate(0, 0, -90))
	if err != nil || n != 1 {
		t.Fatalf("pruned = %d %v", n, err)
	}
	var left string
	if err := s.Pool.QueryRow(ctx, `SELECT answer_id::text FROM dash_ai_feedback`).Scan(&left); err != nil || left != fresh.AnswerID {
		t.Fatalf("left = %s %v", left, err)
	}
}

func TestPostgres_TheSummaryCountsPerTaskAndModelInsideThePeriodAlone(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	old := mark("u1", "", "down", "wrong")
	for _, f := range []AIFeedback{mark("u1", "", "up", ""), mark("u2", "", "down", "slow"), mark("u3", "", "down", "slow"), old} {
		if _, err := s.AIFeedbackPut(ctx, f); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Pool.Exec(ctx, `UPDATE dash_ai_feedback SET created_at = now() - interval '40 days' WHERE answer_id = $1`, old.AnswerID); err != nil {
		t.Fatal(err)
	}
	got, err := s.AIFeedbackSummary(ctx, time.Now().AddDate(0, 0, -30), time.Now().Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Rows) != 1 || got.Rows[0].Up != 1 || got.Rows[0].Down != 2 || got.Rows[0].Model != "m-1" || got.Truncated ||
		len(got.Reasons) != 1 || got.Reasons[0].Reason != "slow" || got.Reasons[0].Count != 2 {
		t.Fatalf("summary = %+v", got)
	}
}

func TestPostgres_TwoPodsPruningAtOnceDropEachOldRowOnceAndKeepTheRest(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	if _, err := s.Pool.Exec(ctx, `INSERT INTO dash_ai_feedback (id, user_id, cluster_id, surface, task, answer_id, value, created_at)
		SELECT gen_random_uuid(), 'u1', 'c1', 'view', 'adjust', gen_random_uuid(), 'up', now() - (g || ' days')::interval FROM generate_series(1, 120, 5) g`); err != nil {
		t.Fatal(err)
	}
	cut := time.Now().AddDate(0, 0, -90)
	counts := make(chan int64, 2)
	for i := 0; i < 2; i++ {
		go func() {
			n, err := s.AIFeedbackPrune(ctx, cut)
			if err != nil {
				t.Error(err)
			}
			counts <- n
		}()
	}
	total := <-counts + <-counts
	var left, old int64
	if err := s.Pool.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE created_at < $1) FROM dash_ai_feedback`, cut).Scan(&left, &old); err != nil {
		t.Fatal(err)
	}
	// ages 1,6,...,116 days: those past 90 are 91,96,...,116 = 6 rows; 18 stay
	if total != 6 || left != 18 || old != 0 {
		t.Fatalf("dropped %d, left %d, old left %d", total, left, old)
	}
}
