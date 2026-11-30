package security

import (
	"bytes"
	"context"
	"errors"
	"fmt"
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

const cutLine = "token version reads cut at their timeout"

// captureLog sends the default slog logger to a buffer until the test ends; slog.SetDefault also moves the log
// package's output, which is put back too.
func captureLog(t *testing.T) *bytes.Buffer {
	t.Helper()
	var logged bytes.Buffer
	wasLogger, wasOut, wasFlags := slog.Default(), log.Writer(), log.Flags()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logged, nil)))
	t.Cleanup(func() { slog.SetDefault(wasLogger); log.SetOutput(wasOut); log.SetFlags(wasFlags) })
	return &logged
}

// freshPacing starts p's log pacing anew, and again when the test ends, so no other test meets what this one left.
func freshPacing(t *testing.T, p *TokenVersionReadPlace) {
	t.Helper()
	reset := func() { p.cuts.Store(0); p.nextLog.Store(0) }
	reset()
	t.Cleanup(reset)
}

// The middleware gives the version read TokenVersionReadTimeout: a read that answers within it passes as before, and
// one that does not end is refused at it with 503 and Retry-After, which the console does not read as signed out, and
// logged with fixed values only. A read the client's leaving ends, or the request's own deadline before the read
// timeout, is refused too and not logged as cut.
func TestAuthMiddleware_AVersionReadThatDoesNotEndIsRefusedAtTheReadTimeout(t *testing.T) {
	const timeout = 200 * time.Millisecond
	was := TokenVersionReadTimeout
	TokenVersionReadTimeout = timeout
	t.Cleanup(func() { TokenVersionReadTimeout = was })
	logged := captureLog(t)
	freshPacing(t, ReadInMiddleware)

	m := newTestManager(t)
	tok, err := m.CreateToken("u1", "u1@example.com", "admin", auth.PermissionMatrix{"*": {"*"}}, nil, nil, 3)
	if err != nil {
		t.Fatal(err)
	}
	hang := false
	leave := func() {}        // called once a read that does not end has started
	left := time.Duration(-1) // time left on the read's context, -1 for none
	lookup := func(ctx context.Context, userID, apiKeyID string) (auth.SessionState, error) {
		deadline, ok := ctx.Deadline()
		if !ok {
			left = -1
			return auth.SessionState{}, errors.New("the read has no deadline")
		}
		left = time.Until(deadline)
		if hang {
			leave()
			<-ctx.Done()
			return auth.SessionState{}, ctx.Err()
		}
		return auth.SessionState{Version: 3}, nil
	}
	mw := AuthMiddleware(m, lookup, "kubeast.token")
	serve := func(ctx context.Context) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil).WithContext(ctx)
		req.Header.Set("Authorization", "Bearer "+tok)
		mw(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) })).ServeHTTP(rec, req)
		return rec
	}

	if rec := serve(context.Background()); rec.Code != http.StatusOK || left <= 0 || left > timeout {
		t.Fatalf("a read that answers: %d with %v left on its context, want 200 within %v", rec.Code, left, timeout)
	}
	if strings.Contains(logged.String(), cutLine) {
		t.Fatalf("a read that answers was logged as cut: %s", logged.String())
	}

	hang = true
	requestCtx, leaveRequest := context.WithCancel(context.Background())
	defer leaveRequest()
	leave = leaveRequest
	if rec := serve(requestCtx); rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("a read the client's leaving ends: %d %s, want 503", rec.Code, rec.Body)
	}
	leave = func() {}
	if strings.Contains(logged.String(), cutLine) {
		t.Fatalf("a read the client's leaving ended was logged as cut: %s", logged.String())
	}

	requestCtx, endRequest := context.WithTimeout(context.Background(), timeout/2)
	defer endRequest()
	if rec := serve(requestCtx); rec.Code != http.StatusServiceUnavailable || left <= 0 || left > timeout/2 {
		t.Fatalf("a read the request's own deadline ends: %d with %v left on its context, want 503 within %v", rec.Code, left, timeout/2)
	}
	if strings.Contains(logged.String(), cutLine) {
		t.Fatalf("a read the request's own deadline ended was logged as cut: %s", logged.String())
	}

	start := time.Now()
	rec := serve(context.Background())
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
	for _, attr := range []string{"where=middleware", "timeout=200ms", "cuts_since_last_line=1", "reason=deadline_exceeded"} {
		if !strings.Contains(logged.String(), attr) {
			t.Fatalf("the cut read's line has no %s: %s", attr, logged.String())
		}
	}
	if strings.Contains(logged.String(), "err=") {
		t.Fatalf("the cut read's line carries the read's error text: %s", logged.String())
	}
}

// A read that takes a while and answers within TokenVersionReadTimeout (2 s) decides as one that answers at once: the
// tokens that stand pass, and an older version, a signed-out sign-in, a user who is gone and a deleted API key are
// refused as revoked, not as a version that could not be read. None is logged as cut.
func TestAuthMiddleware_ASlowVersionReadWithinTheTimeoutDecidesAsAFastOne(t *testing.T) {
	if TokenVersionReadTimeout != 2*time.Second {
		t.Fatalf("TokenVersionReadTimeout = %v, want 2s", TokenVersionReadTimeout)
	}
	logged := captureLog(t)
	freshPacing(t, ReadInMiddleware)
	m := newTestManager(t)
	perms := auth.PermissionMatrix{"*": {"*"}}
	signedOut := time.Unix(1763100000, 0)
	sign := func(userID string, version int, at time.Time) string {
		tok, err := m.CreateTokenAt(userID, "u@example.com", "admin", perms, nil, nil, version, at)
		if err != nil {
			t.Fatal(err)
		}
		return tok
	}
	ofKey := func(keyID string) string {
		tok, err := m.CreateAPIKeyToken("u1", "u@example.com", "admin", perms, nil, nil, 3, keyID)
		if err != nil {
			t.Fatal(err)
		}
		return tok
	}
	for _, takes := range []time.Duration{0, TokenVersionReadTimeout / 8} {
		mw := AuthMiddleware(m, func(ctx context.Context, userID, apiKeyID string) (auth.SessionState, error) {
			select {
			case <-time.After(takes):
			case <-ctx.Done():
				return auth.SessionState{}, ctx.Err()
			}
			if userID != "u1" || apiKeyID == "deleted" {
				return auth.SessionState{}, fmt.Errorf("%w: no rows in result set", auth.ErrSubjectGone)
			}
			return auth.SessionState{Version: 3, SignedOut: []int64{signedOut.Unix()}}, nil
		}, "kubeast.token")
		for _, c := range []struct {
			name, token string
			want        int
		}{
			{"a sign-in that stands", sign("u1", 3, signedOut.Add(time.Second)), http.StatusOK},
			{"a key that stands", ofKey("kept"), http.StatusOK},
			{"an older version", sign("u1", 2, signedOut.Add(time.Second)), http.StatusUnauthorized},
			{"a signed-out sign-in", sign("u1", 3, signedOut), http.StatusUnauthorized},
			{"a user who is gone", sign("gone", 3, signedOut.Add(time.Second)), http.StatusUnauthorized},
			{"a deleted key", ofKey("deleted"), http.StatusUnauthorized},
		} {
			if code := callWithToken(t, mw, c.token); code != c.want {
				t.Errorf("%s, the read taking %v: got %d, want %d", c.name, takes, code, c.want)
			}
		}
	}
	if strings.Contains(logged.String(), cutLine) {
		t.Errorf("a read within the timeout was logged as cut: %s", logged.String())
	}
}

// The log of cut reads: the first line at once, none for the cuts within tokenVersionCutLogEvery of it, then one line
// counting the cuts since the last line, this one included, and never the read's error text.
func TestTokenVersionReadPlace_CutReadsAreLoggedOnceAnIntervalWithTheirCount(t *testing.T) {
	logged := captureLog(t)
	place := &TokenVersionReadPlace{where: "test"}
	start := paceEpoch.Add(time.Minute)
	lines := func() int { return strings.Count(logged.String(), cutLine) }

	place.noteCut(start, time.Second, context.DeadlineExceeded)
	if n := lines(); n != 1 || !strings.Contains(logged.String(), "cuts_since_last_line=1") || !strings.Contains(logged.String(), "where=test") {
		t.Fatalf("the first cut: %d lines, want 1 at once counting 1: %s", n, logged.String())
	}

	place.noteCut(start.Add(time.Second), time.Second, context.DeadlineExceeded)
	place.noteCut(start.Add(tokenVersionCutLogEvery-time.Nanosecond), time.Second, context.DeadlineExceeded)
	if n := lines(); n != 1 {
		t.Fatalf("cuts within %v of the first line: %d lines, want still 1: %s", tokenVersionCutLogEvery, n, logged.String())
	}

	connectFailed := errors.New("failed to connect to `user=kubeast database=kubeast`: 10.0.0.5:5432")
	place.noteCut(start.Add(tokenVersionCutLogEvery), time.Second, connectFailed)
	got := logged.String()
	if n := lines(); n != 2 || !strings.Contains(got, "cuts_since_last_line=3") || !strings.Contains(got, "reason=other_error") {
		t.Fatalf("a cut %v after the first line: %d lines, want a second one counting the 3 since the first: %s", tokenVersionCutLogEvery, n, got)
	}
	if strings.Contains(got, "database=") || strings.Contains(got, "10.0.0.5") {
		t.Fatalf("a cut read's error text was logged: %s", got)
	}
}
