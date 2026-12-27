package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/dbmigrate"
	"github.com/junginho0901/kubeast/services/session-service-go/internal/repository"
)

// PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL, as the repository's tests (skipped when unset).
func answerDatabase(t *testing.T) *pgxpool.Pool {
	t.Helper()
	raw := os.Getenv("DBMIGRATE_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("DBMIGRATE_TEST_DATABASE_URL not set: needs a PostgreSQL server")
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, raw)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	name := fmt.Sprintf("session_answer_test_%d", time.Now().UnixNano())
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		t.Fatalf("create database: %v", err)
	}
	u, _ := url.Parse(raw)
	u.Path = "/" + name
	pool, err := pgxpool.New(ctx, u.String())
	if err != nil {
		t.Fatalf("pool: %v", err)
	}
	t.Cleanup(func() {
		pool.Close()
		_, _ = admin.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)")
		admin.Close(ctx)
	})
	if _, err := dbmigrate.Up(ctx, pool); err != nil {
		t.Fatalf("migrations: %v", err)
	}
	return pool
}

// The page's save of an answer while ai-service's save of the same one is under way (its session row locked, its
// message not committed yet): the page's waits, then sees that the question is answered and adds nothing.
func TestSaveMessages_AnAnswerBeingSavedElsewhereIsNotSavedTwice(t *testing.T) {
	pool := answerDatabase(t)
	ctx := context.Background()
	repo := repository.New(pool)
	if _, err := repo.CreateSession(ctx, "s1", "u1", "default", "t"); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.AddMessage(ctx, "s1", "user", "well?", nil, nil); err != nil {
		t.Fatal(err)
	}

	other, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Rollback(ctx)
	for _, q := range []string{
		`SELECT 1 FROM sessions WHERE id = 's1' FOR NO KEY UPDATE`,
		`INSERT INTO messages (session_id, role, content, created_at) VALUES ('s1', 'assistant', 'from the server', now() AT TIME ZONE 'utc')`,
	} {
		if _, err := other.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}

	h := &SessionHandler{repo: repo}
	w := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		h.SaveMessages(w, sessionRequest(http.MethodPost, "s1",
			`{"messages":[{"role":"assistant","content":"from the page","stopped":true,"answers":"well?"}]}`,
			auth.TokenPayload{UserID: "u1"}))
	}()
	select {
	case <-done:
		t.Fatalf("the page's save did not wait for the other one: %s", w.Body)
	case <-time.After(500 * time.Millisecond):
	}
	if err := other.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("the page's save never returned")
	}

	var answers int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM messages WHERE role = 'assistant'`).Scan(&answers); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusOK || answers != 1 {
		t.Errorf("status %d %s, %d answers, want 200 and 1", w.Code, w.Body, answers)
	}
}

// A card approved or rejected while its answer was still being written has its report saved first. The page's save of the
// stopped answer still goes in, dated before the report, once; the next question then follows both.
func TestSaveMessages_AStoppedAnswerIsSavedBeforeItsCardsReport(t *testing.T) {
	pool := answerDatabase(t)
	ctx := context.Background()
	repo := repository.New(pool)
	h := &SessionHandler{repo: repo}
	// the calls as the page sends them: a card it has not heard the end of is pending, one past its time expired
	for marker, status := range map[string]string{"ran": "pending", "rejected": "expired"} {
		sid := "s-" + marker
		if _, err := repo.CreateSession(ctx, sid, "u1", "default", "t"); err != nil {
			t.Fatal(err)
		}
		if _, err := repo.AddMessage(ctx, sid, "user", "restart it", nil, nil); err != nil {
			t.Fatal(err)
		}
		report := json.RawMessage(`{"` + marker + `":"ap-` + marker + `"}`)
		if _, err := repo.AddMessage(ctx, sid, "assistant", "the report", nil, &report); err != nil {
			t.Fatal(err)
		}
		body := `{"messages":[{"role":"assistant","content":"awaits approval","stopped":true,"answers":"restart it",` +
			`"tool_calls":[{"function":"k8s_patch_resource","approval_id":"ap-` + marker + `","approval_status":"` + status + `"}]}]}`
		for range 2 {
			w := httptest.NewRecorder()
			h.SaveMessages(w, sessionRequest(http.MethodPost, sid, body, auth.TokenPayload{UserID: "u1"}))
			if w.Code != http.StatusOK {
				t.Fatalf("%s: status %d %s", marker, w.Code, w.Body)
			}
		}
		if _, err := repo.AddMessage(ctx, sid, "user", "and now?", nil, nil); err != nil {
			t.Fatal(err)
		}
		var order []string
		var stopped bool
		rows, err := pool.Query(ctx, `SELECT content, COALESCE((usage->>'stopped')::bool, false) FROM messages
			WHERE session_id = $1 ORDER BY created_at, id`, sid)
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var content string
			var s bool
			if err := rows.Scan(&content, &s); err != nil {
				t.Fatal(err)
			}
			order, stopped = append(order, content), stopped || s
		}
		want := []string{"restart it", "awaits approval", "the report", "and now?"}
		if !slices.Equal(order, want) || !stopped {
			t.Errorf("%s: rows %v stopped %v, want %v", marker, order, stopped, want)
		}
	}
}

// An answer with no usage is the conversation's newest message too: it is not saved a second time.
func TestAddAnswer_AnAnswerWithNoUsageIsNotSavedTwice(t *testing.T) {
	pool := answerDatabase(t)
	ctx := context.Background()
	repo := repository.New(pool)
	if _, err := repo.CreateSession(ctx, "s1", "u1", "default", "t"); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.AddMessage(ctx, "s1", "user", "well?", nil, nil); err != nil {
		t.Fatal(err)
	}
	for _, want := range []bool{true, false} {
		if added, err := repo.AddAnswer(ctx, "s1", "well?", "assistant", "yes", nil, nil); err != nil || added != want {
			t.Fatalf("added %v %v, want %v", added, err, want)
		}
	}
}
