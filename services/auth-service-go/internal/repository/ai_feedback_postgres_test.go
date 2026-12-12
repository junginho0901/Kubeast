package repository

import (
	"context"
	"testing"
	"time"
)

func TestPostgresAIFeedbackByModel_CountsMarksPerModelInThePeriod(t *testing.T) {
	pool := freshMigratedDatabase(t)
	ctx := context.Background()
	seed := []string{
		`INSERT INTO sessions (id, user_id, title) VALUES ('s1', 'u1', 't')`,
		`INSERT INTO messages (id, session_id, role, content) VALUES (1, 's1', 'assistant', 'a'), (2, 's1', 'assistant', 'b'), (3, 's1', 'assistant', 'c')`,
		`INSERT INTO ai_answer_feedback (message_id, user_id, value, model) VALUES
		   (1, 'u1', 'up', 'm1'), (2, 'u1', 'down', 'm1'), (3, 'u2', 'down', 'm2')`,
		`INSERT INTO ai_answer_feedback (message_id, user_id, value, model, updated_at) VALUES
		   (1, 'u9', 'up', 'm1', NOW() - interval '40 days')`,
	}
	for _, q := range seed {
		if _, err := pool.Exec(ctx, q); err != nil {
			t.Fatalf("seed: %v\n%s", err, q)
		}
	}
	repo := &Repository{pool: pool}
	got, err := repo.AIFeedbackByModel(ctx, time.Now().Add(-24*time.Hour), time.Now().Add(time.Hour), 10)
	if err != nil {
		t.Fatal(err)
	}
	want := []AIFeedbackRow{{Model: "m1", Up: 1, Down: 1}, {Model: "m2", Up: 0, Down: 1}}
	if len(got) != len(want) || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("got %+v, want %+v", got, want)
	}
	// deleting a message takes its marks with it
	if _, err := pool.Exec(ctx, `DELETE FROM sessions WHERE id = 's1'`); err != nil {
		t.Fatal(err)
	}
	got, err = repo.AIFeedbackByModel(ctx, time.Now().Add(-24*time.Hour), time.Now().Add(time.Hour), 10)
	if err != nil || len(got) != 0 {
		t.Fatalf("after the chat is deleted: %+v, %v", got, err)
	}
}
