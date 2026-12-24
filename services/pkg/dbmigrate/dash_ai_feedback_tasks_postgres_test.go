package dbmigrate

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/stdlib"
)

// 00056 adds write_transform and explain_transform to the task check of dash_ai_feedback. Down removes the rows of those
// two tasks and puts the four-value check back (a write_transform insert is refused); Up takes them again.
func TestPostgresAIFeedbackTransformTasksUpDownUp(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	p, err := newProvider(stdlib.OpenDBFromPool(pool))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 56); err != nil {
		t.Fatalf("UpTo 56: %v", err)
	}
	insert := func(task, answer string) error {
		_, err := pool.Exec(ctx, `INSERT INTO dash_ai_feedback (id, user_id, cluster_id, surface, task, answer_id, value)
			VALUES (gen_random_uuid(), 'u1', 'c1', 'editor', $1, $2, 'up')`, task, answer)
		return err
	}
	if err := insert("explain_panel", "00000000-0000-4000-8000-0000000000c1"); err != nil {
		t.Fatalf("explain_panel: %v", err)
	}
	for i, task := range []string{"write_transform", "explain_transform"} {
		if err := insert(task, []string{"00000000-0000-4000-8000-0000000000c2", "00000000-0000-4000-8000-0000000000c3"}[i]); err != nil {
			t.Fatalf("%s after 00056: %v", task, err)
		}
	}
	if _, err := p.DownTo(ctx, 55); err != nil {
		t.Fatalf("DownTo 55: %v", err)
	}
	var n int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM dash_ai_feedback`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("after Down %d rows, %v; want the explain_panel row alone", n, err)
	}
	if err := insert("write_transform", "00000000-0000-4000-8000-0000000000c4"); err == nil {
		t.Fatal("after Down a write_transform row was stored")
	}
	if v, err := Up(ctx, pool); err != nil || v != Required {
		t.Fatalf("Up after Down = %d, %v; want %d", v, err, Required)
	}
	if err := insert("explain_transform", "00000000-0000-4000-8000-0000000000c5"); err != nil {
		t.Fatalf("explain_transform after Up: %v", err)
	}
}
