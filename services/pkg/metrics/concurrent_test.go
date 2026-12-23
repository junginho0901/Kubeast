package metrics

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

// gateWriter fails every write after limit bytes, and on its second failed write (the first one is already counted by
// the handler) tells the test and waits until the test lets the scrape go on.
type gateWriter struct {
	*cutWriter
	fails   int
	reached chan struct{}
	release chan struct{}
}

func (g *gateWriter) Write(b []byte) (int, error) {
	n, err := g.cutWriter.Write(b)
	if err != nil {
		g.fails++
		if g.fails == 2 {
			close(g.reached)
			<-g.release
		}
	}
	return n, err
}

// A scrape that is still running when another one ends must not have its errors logged for the other one, and the other
// one must not see them in its own count.
func TestHandler_ConcurrentScrapesKeepTheirOwnErrors(t *testing.T) {
	buf := logged(t)
	m := New("concurrent")
	h := m.Handler()

	slow := &gateWriter{
		cutWriter: &cutWriter{ResponseRecorder: httptest.NewRecorder(), limit: 4096},
		reached:   make(chan struct{}),
		release:   make(chan struct{}),
	}
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		h.ServeHTTP(slow, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	}()
	<-slow.reached

	// a clean scrape runs and ends while the first one is part way with errors already counted
	clean := httptest.NewRecorder()
	h.ServeHTTP(clean, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if clean.Code != http.StatusOK {
		t.Fatalf("clean scrape = %d", clean.Code)
	}
	if got := buf.String(); got != "" {
		t.Fatalf("a clean scrape logged the errors of another scrape:\n%s", got)
	}

	close(slow.release)
	wg.Wait()
	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	if len(lines) != 1 || !strings.Contains(lines[0], "scrape error") || !strings.Contains(lines[0], "broken pipe") {
		t.Fatalf("the scrape that had the errors logs one line when it ends, got %d:\n%s", len(lines), buf.String())
	}
}

// Many scrapes at once, some with a cut answer and some whole, each ends with at most its own one line.
func TestHandler_ManyScrapesAtOnceLogOneLineEach(t *testing.T) {
	buf := logged(t)
	m := New("many")
	h := m.Handler()
	const cut, whole = 8, 8
	var wg sync.WaitGroup
	for i := 0; i < cut+whole; i++ {
		wg.Add(1)
		go func(broken bool) {
			defer wg.Done()
			var w http.ResponseWriter = httptest.NewRecorder()
			if broken {
				w = &cutWriter{ResponseRecorder: httptest.NewRecorder(), limit: 4096}
			}
			h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/metrics", nil))
		}(i < cut)
	}
	wg.Wait()
	if n := strings.Count(buf.String(), "scrape error"); n != cut {
		t.Fatalf("%d cut scrapes logged %d lines:\n%s", cut, n, buf.String())
	}
	for _, line := range strings.Split(strings.TrimSpace(buf.String()), "\n") {
		if !strings.Contains(line, "errors=") {
			t.Fatalf("line without its count: %s", line)
		}
	}
}
