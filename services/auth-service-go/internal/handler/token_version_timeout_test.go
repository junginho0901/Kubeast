package handler

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// silentDatabase accepts connections and never answers, as a database behind a dropped route or a hung server.
func silentDatabase(t *testing.T) *pgxpool.Pool {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var conns []net.Conn
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			mu.Lock()
			conns = append(conns, c)
			mu.Unlock()
		}
	}()
	// pgxpool's own connect timeout stays at its default (two minutes), as in the service
	cfg, err := pgxpool.ParseConfig("postgres://kubeast:pw@" + ln.Addr().String() + "/kubeast?sslmode=disable")
	if err != nil {
		t.Fatal(err)
	}
	pool, err := pgxpool.NewWithConfig(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	t.Cleanup(func() { // first: a connect still waiting ends on the closed socket, so pool.Close does not wait for it
		_ = ln.Close()
		mu.Lock()
		defer mu.Unlock()
		for _, c := range conns {
			_ = c.Close()
		}
	})
	return pool
}

// A database that does not answer ends the version read at security.TokenVersionReadTimeout with the 503 and
// Retry-After the validators bridge from what they last read, not at the caller's own timeout.
func TestTokenVersion_ADatabaseThatDoesNotAnswerIsRefusedAtTheReadTimeout(t *testing.T) {
	const timeout = 200 * time.Millisecond
	was := security.TokenVersionReadTimeout
	security.TokenVersionReadTimeout = timeout
	t.Cleanup(func() { security.TokenVersionReadTimeout = was })

	m, err := security.NewJWTManager(t.TempDir(), "iss", "aud", 5)
	if err != nil {
		t.Fatal(err)
	}
	token, err := m.CreateToken("u1", "u1@example.com", "Read", auth.PermissionMatrix{}, nil, nil, 3)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	// registered before the database's cleanups, so it runs after them: the request ends before the timeout is put back
	t.Cleanup(func() {
		select {
		case <-done:
		case <-time.After(5 * time.Second):
		}
	})
	h := &AuthHandler{jwtMgr: m, repo: repository.New(silentDatabase(t))}
	r := chi.NewRouter()
	r.Get("/internal/token-version/{userID}", h.TokenVersion)
	req := httptest.NewRequest(http.MethodGet, "/internal/token-version/u1", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()

	start := time.Now()
	go func() {
		defer close(done)
		r.ServeHTTP(rec, req)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the version read was not cut within 5s")
	}
	took := time.Since(start)
	if rec.Code != http.StatusServiceUnavailable || rec.Header().Get("Retry-After") != strconv.Itoa(auth.SessionUnreadableRetryAfter) {
		t.Fatalf("got %d (Retry-After %q) %s, want 503 with Retry-After", rec.Code, rec.Header().Get("Retry-After"), rec.Body)
	}
	if took < timeout || took > timeout+2*time.Second {
		t.Fatalf("answered after %v, want at the %v read timeout", took, timeout)
	}
}
