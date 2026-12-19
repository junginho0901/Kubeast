package handler

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// A pool with an address nothing answers at, a user, a database and a password: the error its Ping gives is the driver's own.
func unreachablePool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	pool, err := pgxpool.New(context.Background(), "postgres://leak_user:leak_pw_9@127.0.0.1:1/leak_db?connect_timeout=1")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}

// /health takes no sign-in: a database that does not answer reads "error" and the driver's text (host, user,
// database name) goes to the log, once while it stays down.
func TestHealthAnswerHoldsNoDriverText(t *testing.T) {
	var logs bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })

	h := NewHealthHandler(unreachablePool(t))
	for i := 0; i < 2; i++ {
		w := httptest.NewRecorder()
		h.Health(w, httptest.NewRequest(http.MethodGet, "/health", nil))
		body := w.Body.String()
		for _, secret := range []string{"leak_user", "leak_db", "127.0.0.1", "leak_pw_9", "failed to connect", "lookup", "dial"} {
			if strings.Contains(body, secret) {
				t.Errorf("/health answers %q: %s", secret, body)
			}
		}
		if !strings.Contains(body, `"database":"error"`) || !strings.Contains(body, `"status":"degraded"`) {
			t.Errorf("/health = %s, want the database read as error and the service degraded", body)
		}
	}
	if !strings.Contains(logs.String(), "leak_user") {
		t.Errorf("the log lacks the driver's text: %s", logs.String())
	}
	if n := strings.Count(logs.String(), "health: database ping failed"); n != 1 {
		t.Errorf("a database that stays down is logged %d times in two asks, want 1", n)
	}
}

type pingFails struct{ err error }

func (p *pingFails) Ping(context.Context) error { return p.err }

// The database back reads connected, and a second outage is logged again.
func TestHealthLogsEachOutageOnce(t *testing.T) {
	var logs bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })

	p := &pingFails{err: errors.New("down")}
	h := NewHealthHandler(p)
	ask := func() string {
		w := httptest.NewRecorder()
		h.Health(w, httptest.NewRequest(http.MethodGet, "/health", nil))
		return w.Body.String()
	}
	ask()
	ask()
	p.err = nil
	if body := ask(); !strings.Contains(body, `"database":"connected"`) {
		t.Errorf("/health = %s, want connected", body)
	}
	p.err = errors.New("down again")
	ask()
	if n := strings.Count(logs.String(), "health: database ping failed"); n != 2 {
		t.Errorf("two outages logged %d times, want 2", n)
	}
}

// A caller that left before the answer is not the database's fault: nothing is logged and the outage is not counted.
func TestHealthIgnoresACallerThatLeft(t *testing.T) {
	var logs bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })

	h := NewHealthHandler(&pingFails{err: context.Canceled})
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	h.Health(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/health", nil).WithContext(ctx))
	if logs.Len() != 0 || h.down.Load() {
		t.Errorf("a caller that left was logged or counted: %q down=%v", logs.String(), h.down.Load())
	}
}
