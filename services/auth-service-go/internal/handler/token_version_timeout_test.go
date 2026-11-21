package handler

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgproto3"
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

// stalledDatabase completes PostgreSQL's startup and then reads every message without answering, as a server whose
// queries do not end. It counts the connections it accepted, the messages sent after the startup, the connections the
// client closed and the cancel requests.
type stalledDatabase struct {
	accepted, queried, closed, cancels atomic.Int32
}

func startStalledDatabase(t *testing.T) (*stalledDatabase, *pgxpool.Pool) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	db := &stalledDatabase{}
	var mu sync.Mutex
	var conns []net.Conn
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			db.accepted.Add(1)
			mu.Lock()
			conns = append(conns, c)
			mu.Unlock()
			go db.serve(c)
		}
	}()
	cfg, err := pgxpool.ParseConfig("postgres://kubeast:pw@" + ln.Addr().String() + "/kubeast?sslmode=disable")
	if err != nil {
		t.Fatal(err)
	}
	pool, err := pgxpool.NewWithConfig(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	t.Cleanup(func() { // first, as for silentDatabase
		_ = ln.Close()
		mu.Lock()
		defer mu.Unlock()
		for _, c := range conns {
			_ = c.Close()
		}
	})
	return db, pool
}

func (db *stalledDatabase) serve(c net.Conn) {
	defer c.Close()
	be := pgproto3.NewBackend(c, c)
	msg, err := be.ReceiveStartupMessage()
	if err != nil {
		return
	}
	if _, ok := msg.(*pgproto3.CancelRequest); ok {
		db.cancels.Add(1)
		return
	}
	be.Send(&pgproto3.AuthenticationOk{})
	be.Send(&pgproto3.ParameterStatus{Name: "client_encoding", Value: "UTF8"})
	be.Send(&pgproto3.ParameterStatus{Name: "standard_conforming_strings", Value: "on"})
	be.Send(&pgproto3.ReadyForQuery{TxStatus: 'I'})
	if be.Flush() != nil {
		return
	}
	defer db.closed.Add(1)
	for {
		msg, err := be.Receive()
		if err != nil {
			return
		}
		if _, ok := msg.(*pgproto3.Terminate); ok {
			return
		}
		db.queried.Add(1)
	}
}

// A database that connects and then does not answer the query: the read is cut at security.TokenVersionReadTimeout
// with the 503 and Retry-After, pgx closes that connection without a cancel request, and the pool opens a new one for
// the next read (audit-log-plan D4).
func TestTokenVersion_AQueryThatDoesNotEndIsCutAndItsConnectionReplaced(t *testing.T) {
	const timeout = 500 * time.Millisecond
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
	running := make(chan struct{}, 1) // held while a request runs
	// registered before the database's cleanups, so it runs after them: a request still running ends before the
	// timeout is put back
	t.Cleanup(func() {
		select {
		case running <- struct{}{}:
		case <-time.After(5 * time.Second):
		}
	})
	db, pool := startStalledDatabase(t)
	h := &AuthHandler{jwtMgr: m, repo: repository.New(pool)}
	r := chi.NewRouter()
	r.Get("/internal/token-version/{userID}", h.TokenVersion)
	serve := func(which string) {
		t.Helper()
		running <- struct{}{}
		req := httptest.NewRequest(http.MethodGet, "/internal/token-version/u1", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		done := make(chan struct{})
		start := time.Now()
		go func() {
			defer func() { <-running }()
			defer close(done)
			r.ServeHTTP(rec, req)
		}()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Fatalf("%s: the version read was not cut within 5s", which)
		}
		took := time.Since(start)
		if rec.Code != http.StatusServiceUnavailable || rec.Header().Get("Retry-After") != strconv.Itoa(auth.SessionUnreadableRetryAfter) {
			t.Fatalf("%s: got %d (Retry-After %q) %s, want 503 with Retry-After", which, rec.Code, rec.Header().Get("Retry-After"), rec.Body)
		}
		if took < timeout || took > timeout+2*time.Second {
			t.Fatalf("%s: answered after %v, want at the %v read timeout", which, took, timeout)
		}
	}
	waitClosed := func(n int32) {
		t.Helper()
		for end := time.Now().Add(5 * time.Second); db.closed.Load() < n && time.Now().Before(end); {
			time.Sleep(10 * time.Millisecond)
		}
		if got := db.closed.Load(); got < n {
			t.Fatalf("%d connections closed within 5s, want %d (accepted %d, messages after startup %d)", got, n, db.accepted.Load(), db.queried.Load())
		}
	}

	serve("the first read")
	waitClosed(1)
	if db.accepted.Load() != 1 || db.queried.Load() == 0 {
		t.Fatalf("the first read: %d connections (%d cancel requests), %d messages after startup; want it cut on its one connection while its query ran",
			db.accepted.Load(), db.cancels.Load(), db.queried.Load())
	}

	serve("the next read")
	waitClosed(2)
	if n := db.accepted.Load(); n != 2 {
		t.Fatalf("the next read: %d connections in all, want a new one in the closed one's place", n)
	}
	if n := db.cancels.Load(); n != 0 {
		t.Fatalf("%d cancel requests, want none: D4 says the query is left to run on the server", n)
	}
}
