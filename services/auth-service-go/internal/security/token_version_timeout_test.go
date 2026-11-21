package security

import (
	"bytes"
	"context"
	"errors"
	"log"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The middleware gives the version read TokenVersionReadTimeout: a read that answers within it passes as before, and
// one that does not end is refused at it with 503 and Retry-After, which the console does not read as signed out, and
// logged once.
func TestAuthMiddleware_AVersionReadThatDoesNotEndIsRefusedAtTheReadTimeout(t *testing.T) {
	const timeout = 200 * time.Millisecond
	was := TokenVersionReadTimeout
	TokenVersionReadTimeout = timeout
	t.Cleanup(func() { TokenVersionReadTimeout = was })
	var logged bytes.Buffer
	wasLogger, wasOut, wasFlags := slog.Default(), log.Writer(), log.Flags()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logged, nil)))
	t.Cleanup(func() { slog.SetDefault(wasLogger); log.SetOutput(wasOut); log.SetFlags(wasFlags) })
	const cutLine = "token version read cut at its timeout"

	m := newTestManager(t)
	tok, err := m.CreateToken("u1", "u1@example.com", "admin", auth.PermissionMatrix{"*": {"*"}}, nil, nil, 3)
	if err != nil {
		t.Fatal(err)
	}
	hang := false
	left := time.Duration(-1) // time left on the read's context, -1 for none
	lookup := func(ctx context.Context, userID, apiKeyID string) (auth.SessionState, error) {
		deadline, ok := ctx.Deadline()
		if !ok {
			left = -1
			return auth.SessionState{}, errors.New("the read has no deadline")
		}
		left = time.Until(deadline)
		if hang {
			<-ctx.Done()
			return auth.SessionState{}, ctx.Err()
		}
		return auth.SessionState{Version: 3}, nil
	}
	mw := AuthMiddleware(m, lookup, "kubeast.token")
	serve := func() *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		mw(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) })).ServeHTTP(rec, req)
		return rec
	}

	if rec := serve(); rec.Code != http.StatusOK || left <= 0 || left > timeout {
		t.Fatalf("a read that answers: %d with %v left on its context, want 200 within %v", rec.Code, left, timeout)
	}
	if strings.Contains(logged.String(), cutLine) {
		t.Fatalf("a read that answers was logged as cut: %s", logged.String())
	}

	hang = true
	start := time.Now()
	rec := serve()
	took := time.Since(start)
	if rec.Code != http.StatusServiceUnavailable || rec.Header().Get("Retry-After") != strconv.Itoa(auth.SessionUnreadableRetryAfter) {
		t.Fatalf("a read that does not end: %d (Retry-After %q) %s, want 503 with Retry-After", rec.Code, rec.Header().Get("Retry-After"), rec.Body)
	}
	if took < timeout || took > timeout+2*time.Second {
		t.Fatalf("refused after %v, want at the %v read timeout", took, timeout)
	}
	if n := strings.Count(logged.String(), cutLine); n != 1 {
		t.Fatalf("logged %d cut reads, want 1: %s", n, logged.String())
	}
}
