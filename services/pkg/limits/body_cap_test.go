package limits

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/response"
)

// readThenAnswer reads the whole body and answers status with its own detail, as the handlers do on a body they
// could not decode.
func readThenAnswer(status int) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		w.Header().Set("Content-Length", "34")
		response.Error(w, status, "Invalid request body")
	})
}

// A handler that answers an error after a read past the cap answers 413 with the cap in its detail, whatever status
// it wrote, and what it wrote after that status is left out.
func TestMaxBody_AnErrorAfterAReadPastTheCapIsA413(t *testing.T) {
	for _, status := range []int{http.StatusBadRequest, http.StatusUnprocessableEntity, http.StatusInternalServerError} {
		rec := httptest.NewRecorder()
		MaxBody(16)(readThenAnswer(status)).ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(strings.Repeat("x", 17))))
		want := `{"detail":"The request body is larger than 16 bytes, the most this address takes"}` + "\n"
		if rec.Code != http.StatusRequestEntityTooLarge || rec.Body.String() != want || rec.Header().Get("Content-Type") != "application/json" || rec.Header().Get("Content-Length") != "" {
			t.Errorf("%d after 17 bytes with a 16-byte cap: %d %q %v", status, rec.Code, rec.Body, rec.Header())
		}
	}
}

// What a read past the cap did not decide stays as the handler wrote it: an error for a body within the cap, an
// error written before the body was read, the handler's own 413, a success, and the answer to a request without a
// body, whose writer is the server's own.
func TestMaxBody_OtherAnswersStay(t *testing.T) {
	past := strings.Repeat("x", 17)
	for name, c := range map[string]struct {
		handler      http.Handler
		method, body string
		code         int
		answer       string
	}{
		"an error within the cap": {readThenAnswer(http.StatusBadRequest), http.MethodPost, strings.Repeat("x", 16), http.StatusBadRequest, `{"detail":"Invalid request body"}` + "\n"},
		"an error before the read": {http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			response.Error(w, http.StatusUnauthorized, "Unauthorized")
			_, _ = io.ReadAll(r.Body)
		}), http.MethodPost, past, http.StatusUnauthorized, `{"detail":"Unauthorized"}` + "\n"},
		"the handler's own 413": {http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.ReadAll(r.Body)
			response.Error(w, http.StatusRequestEntityTooLarge, "too many rows")
		}), http.MethodPost, past, http.StatusRequestEntityTooLarge, `{"detail":"too many rows"}` + "\n"},
		"a success": {http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.ReadAll(r.Body)
			_, _ = w.Write([]byte("ok"))
		}), http.MethodPost, past, http.StatusOK, "ok"},
	} {
		rec := httptest.NewRecorder()
		MaxBody(16)(c.handler).ServeHTTP(rec, httptest.NewRequest(c.method, "/", strings.NewReader(c.body)))
		if rec.Code != c.code || rec.Body.String() != c.answer {
			t.Errorf("%s: %d %q, want %d %q", name, rec.Code, rec.Body, c.code, c.answer)
		}
	}

	rec := httptest.NewRecorder()
	var seen http.ResponseWriter
	MaxBody(16)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { seen = w })).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if seen != rec {
		t.Errorf("a request without a body: the handler got %T, want the server's writer", seen)
	}
}

// An event stream behind the cap flushes, and a handler that takes the connection over gets it.
func TestMaxBody_StreamsFlushAndConnectionsAreTakenOver(t *testing.T) {
	rec := httptest.NewRecorder()
	MaxBody(16)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		_, _ = w.Write([]byte("data: 1\n\n"))
		w.(http.Flusher).Flush()
	})).ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/", strings.NewReader("{}")))
	if !rec.Flushed || rec.Body.String() != "data: 1\n\n" {
		t.Errorf("flushed %v body %q", rec.Flushed, rec.Body)
	}

	var hijacked bool
	srv := httptest.NewServer(MaxBody(16)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, buf, err := http.NewResponseController(w).Hijack()
		if err != nil {
			t.Errorf("hijack: %v", err)
			return
		}
		hijacked = true
		_, _ = buf.WriteString("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
		_ = buf.Flush()
		_ = conn.Close()
	})))
	defer srv.Close()
	resp, err := http.Post(srv.URL, "application/json", strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if !hijacked || resp.StatusCode != http.StatusNoContent {
		t.Errorf("hijacked %v status %d", hijacked, resp.StatusCode)
	}
}

func TestTooLargeDetailNamesTheCap(t *testing.T) {
	for n, want := range map[int64]string{1 << 20: "1 MiB", 4 << 20: "4 MiB", 64 << 10: "64 KiB", 4096: "4 KiB", 16: "16 bytes"} {
		if got := TooLargeDetail(n); got != "The request body is larger than "+want+", the most this address takes" {
			t.Errorf("TooLargeDetail(%d) = %q", n, got)
		}
	}
}
