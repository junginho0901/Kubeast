package handler

import (
	"bytes"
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

	m, err := security.NewJWTManager(t.TempDir(), "iss", "aud", 5, false)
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

// stalledDatabase completes PostgreSQL's startup, giving each connection a process ID (the order it was accepted in)
// and a secret key (BackendKeyData), and then reads every message without answering, as a server whose queries do not
// end. It counts the connections it accepted, the messages sent after the startup and the connections the client
// closed, and keeps the process IDs of the cancel requests that carried that connection's key.
type stalledDatabase struct {
	accepted, queried, closed, strayCancels atomic.Int32
	// keepCancels, when set, keeps the connection of each cancel request open until it is closed, as a server slow to
	// take them.
	keepCancels chan struct{}

	mu       sync.Mutex
	canceled []uint32
}

// cancelKey is the secret key the stalled database gives the connection with process ID pid.
func cancelKey(pid uint32) []byte { return []byte{'k', 'e', 'y', byte(pid)} }

// canceledIDs returns the process IDs the cancel requests named with their key, in the order they came.
func (db *stalledDatabase) canceledIDs() []uint32 {
	db.mu.Lock()
	defer db.mu.Unlock()
	return append([]uint32(nil), db.canceled...)
}

func startStalledDatabase(t *testing.T, set ...func(*stalledDatabase, *pgxpool.Config)) (*stalledDatabase, *pgxpool.Pool) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	db := &stalledDatabase{}
	cfg, err := pgxpool.ParseConfig("postgres://kubeast:pw@" + ln.Addr().String() + "/kubeast?sslmode=disable")
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range set {
		f(db, cfg)
	}
	var mu sync.Mutex
	var conns []net.Conn
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			pid := uint32(db.accepted.Add(1))
			mu.Lock()
			conns = append(conns, c)
			mu.Unlock()
			go db.serve(c, pid)
		}
	}()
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

func (db *stalledDatabase) serve(c net.Conn, pid uint32) {
	defer c.Close()
	be := pgproto3.NewBackend(c, c)
	msg, err := be.ReceiveStartupMessage()
	if err != nil {
		return
	}
	if cancel, ok := msg.(*pgproto3.CancelRequest); ok {
		// kept before the connection closes: pgx waits for that close before it ends the cut connection
		db.mu.Lock()
		if bytes.Equal(cancel.SecretKey, cancelKey(cancel.ProcessID)) {
			db.canceled = append(db.canceled, cancel.ProcessID)
		} else {
			db.strayCancels.Add(1)
		}
		db.mu.Unlock()
		if db.keepCancels != nil {
			<-db.keepCancels
		}
		return
	}
	be.Send(&pgproto3.AuthenticationOk{})
	be.Send(&pgproto3.ParameterStatus{Name: "client_encoding", Value: "UTF8"})
	be.Send(&pgproto3.ParameterStatus{Name: "standard_conforming_strings", Value: "on"})
	be.Send(&pgproto3.BackendKeyData{ProcessID: pid, SecretKey: cancelKey(pid)})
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
// with the 503 and Retry-After, pgx sends a cancel request naming that connection's process ID and key on a connection
// of its own before it closes the cut one (pgconn asyncClose), and the pool opens a new one for the next read
// (audit-log-plan D4).
func TestTokenVersion_AQueryThatDoesNotEndIsCutCanceledAndItsConnectionReplaced(t *testing.T) {
	const timeout = 500 * time.Millisecond
	was := security.TokenVersionReadTimeout
	security.TokenVersionReadTimeout = timeout
	t.Cleanup(func() { security.TokenVersionReadTimeout = was })

	m, err := security.NewJWTManager(t.TempDir(), "iss", "aud", 5, false)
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

	// the cut connection's Terminate comes after the server has closed the cancel request's connection, so once it is
	// closed the counts below are whole
	serve("the first read")
	waitClosed(1)
	if got := db.canceledIDs(); db.accepted.Load() != 2 || db.queried.Load() == 0 || len(got) != 1 || got[0] != 1 || db.strayCancels.Load() != 0 {
		t.Fatalf("the first read: %d connections, %d messages after startup, cancel requests for process IDs %v (%d with another key); want it cut on its connection (process ID 1) while its query ran and one cancel request for it on a second connection",
			db.accepted.Load(), db.queried.Load(), got, db.strayCancels.Load())
	}

	serve("the next read")
	waitClosed(2)
	if got := db.canceledIDs(); db.accepted.Load() != 4 || len(got) != 2 || got[1] != 3 || db.strayCancels.Load() != 0 {
		t.Fatalf("the next read: %d connections in all, cancel requests for process IDs %v (%d with another key); want a new connection (process ID 3) in the closed one's place, cut and canceled on a fourth",
			db.accepted.Load(), got, db.strayCancels.Load())
	}
}

// The connection of a cut read keeps its place in the pool until it is closed, which waits for its cancel request: the
// pool opens no other in its place before (audit-log-plan D4).
func TestTokenVersion_ACutReadKeepsItsPlaceInThePoolUntilItsConnectionIsClosed(t *testing.T) {
	const timeout = 300 * time.Millisecond
	was := security.TokenVersionReadTimeout
	security.TokenVersionReadTimeout = timeout
	t.Cleanup(func() { security.TokenVersionReadTimeout = was })
	keep := make(chan struct{})
	db, pool := startStalledDatabase(t, func(db *stalledDatabase, cfg *pgxpool.Config) {
		db.keepCancels = keep
		cfg.MaxConns = 1
	})
	release := sync.OnceFunc(func() { close(keep) })
	t.Cleanup(release)

	_, err := security.ReadTokenVersion(context.Background(), security.ReadForInternalRoute, repository.New(pool).SessionStateFor, "u1", "")
	if err == nil {
		t.Fatal("a query that does not end was answered")
	}
	waitFor := func(what string, cond func() bool) {
		t.Helper()
		for end := time.Now().Add(5 * time.Second); !cond(); time.Sleep(10 * time.Millisecond) {
			if time.Now().After(end) {
				t.Fatalf("within 5s: no %s", what)
			}
		}
	}
	waitFor("cancel request", func() bool { return len(db.canceledIDs()) == 1 })
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	if conn, err := pool.Acquire(ctx); err == nil {
		conn.Release()
		t.Fatal("the pool gave the cut connection's place to another before it was closed")
	}
	if n := db.accepted.Load(); n != 2 {
		t.Fatalf("%d connections, want the read's and its cancel request's", n)
	}
	release()
	waitFor("close of the cut connection", func() bool { return db.closed.Load() == 1 })
	conn, err := pool.Acquire(context.Background())
	if err != nil {
		t.Fatalf("the place after the close: %v", err)
	}
	conn.Release()
	if n := db.accepted.Load(); n != 3 {
		t.Fatalf("%d connections, want a new one in the place given back", n)
	}
}
