package handler

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/profiles"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// fillGate has two others hold the whole gate, and pass it as the one read that may, until release.
func fillGate(t *testing.T, g *byteGate) (release func()) {
	t.Helper()
	var held []*reservation
	for _, person := range []string{"a", "b"} {
		r, err := g.reserve(context.Background(), person, g.budget/2)
		if err != nil {
			t.Fatal(err)
		}
		held = append(held, r)
	}
	other := &reservation{g: g, person: "c"}
	g.mu.Lock()
	g.over = other
	g.mu.Unlock()
	return func() {
		for _, r := range held {
			r.release()
		}
		other.release()
	}
}

// onGrowthWait calls then once a read waits for more room as its answer comes in; stop ends the watching.
func onGrowthWait(g *byteGate, then func()) (stop func()) {
	quit, done := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		for {
			g.mu.Lock()
			waiting := len(g.growing) > 0
			g.mu.Unlock()
			if waiting {
				then()
				return
			}
			select {
			case <-quit:
				return
			case <-time.After(time.Millisecond):
			}
		}
	}()
	return func() { close(quit); <-done }
}

// timeUp is a request whose time runs out when the test says, with the error a deadline gives.
type timeUp struct {
	context.Context
	done chan struct{}
}

func (c timeUp) Done() <-chan struct{} { return c.done }

func (c timeUp) Err() error {
	select {
	case <-c.done:
		return context.DeadlineExceeded
	default:
		return nil
	}
}

// An external store's time goes on while its answer waits for room: a read that ran out of it after waiting is answered
// 503 with a Retry-After, so that the screen asks again; one that did not wait is the store being slow.
func TestAReadThatRanOutOfTimeWaitingForRoomIsBusyNotTheStores(t *testing.T) {
	matrix := largeMatrix(200, 2499)
	slow := make(chan struct{})
	store := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(r.URL.RawQuery, "slow") {
			_, _ = io.WriteString(w, `{"status":"success",`)
			w.(http.Flusher).Flush()
			select {
			case <-slow:
			case <-r.Context().Done():
			}
			return
		}
		if strings.HasSuffix(r.URL.Path, "query_exemplars") {
			nameStore(10, 20000, nil)(w, r)
			return
		}
		_, _ = io.WriteString(w, matrix)
	}
	h := namesHandler(t, store, false)
	t.Cleanup(func() { close(slow) })
	g := newByteGate(64 << 20)
	ask := func(serve http.Handler, target string) *httptest.ResponseRecorder {
		r := logSearchRequestAs(target, "c1", "", auth.TokenPayload{UserID: "u0", Perms: auth.PermissionMatrix{"*": {"*"}}})
		ctx, cancel := context.WithTimeout(r.Context(), 700*time.Millisecond)
		defer cancel()
		w := httptest.NewRecorder()
		serve.ServeHTTP(w, r.WithContext(ctx))
		return w
	}
	// askUntilItHasWaited ends the request's time only once its read waits for room, and as long after that again as it
	// took to get there, so that the wait is a real share of the read's time on a slow machine too
	askUntilItHasWaited := func(serve http.Handler, target string) *httptest.ResponseRecorder {
		r := logSearchRequestAs(target, "c1", "", auth.TokenPayload{UserID: "u0", Perms: auth.PermissionMatrix{"*": {"*"}}})
		ctx := timeUp{Context: r.Context(), done: make(chan struct{})}
		start := time.Now()
		stop := onGrowthWait(g, func() {
			time.Sleep(time.Since(start))
			close(ctx.done)
		})
		defer stop()
		w := httptest.NewRecorder()
		serve.ServeHTTP(w, r.WithContext(ctx))
		return w
	}
	query := g.middleware(queryPoolGateWait, http.HandlerFunc(h.PoolPrometheusQueryRange))
	const times = "&start=1764140000&end=1764142499&step=1"
	if w := ask(query, "/api/v1/prometheus/query_range?query=slow"+times); w.Code == http.StatusServiceUnavailable || w.Code < 500 {
		t.Errorf("a slow store, no wait: %d %.300s", w.Code, w.Body)
	}
	// a wait for the first room, before the store is asked, takes none of the store's time
	short := fillGate(t, g)
	time.AfterFunc(20*time.Millisecond, short)
	if w := ask(query, "/api/v1/prometheus/query_range?query=slow_after_a_wait"+times); w.Code == http.StatusServiceUnavailable || w.Code < 500 {
		t.Errorf("a slow store after a wait to be admitted: %d %.300s", w.Code, w.Body)
	}
	// room for the read's first share and no more: the answer waits as it grows
	filler, err := g.reserve(context.Background(), "a", g.budget/2)
	if err != nil {
		t.Fatal(err)
	}
	second, err := g.reserve(context.Background(), "b", g.budget/2-16<<20)
	if err != nil {
		t.Fatal(err)
	}
	g.mu.Lock()
	g.over = filler
	g.mu.Unlock()
	w := askUntilItHasWaited(query, "/api/v1/prometheus/query_range?query=up"+times)
	if w.Code != http.StatusServiceUnavailable || w.Header().Get("Retry-After") == "" {
		t.Errorf("a range read that waited: %d, Retry-After %q, %.300s", w.Code, w.Header().Get("Retry-After"), w.Body)
	}
	filler.release()
	second.release()

	release := fillGate(t, g)
	defer release()
	w = askUntilItHasWaited(namesRoutes(h, g, queryPoolGateWait), exemplarsURL)
	if w.Code != http.StatusServiceUnavailable || w.Header().Get("Retry-After") == "" {
		t.Errorf("an exemplar read that waited: %d, Retry-After %q, %.300s", w.Code, w.Header().Get("Retry-After"), w.Body)
	}
}

// The log, trace and profile reads tell the room too, whether their store's time ran out while the answer waited for
// room (a trace read ends the wait) or showed at the next read of the store (a log read's client timeout).
func TestALogTraceOrProfileReadThatRanOutOfTimeWaitingForRoomIsBusy(t *testing.T) {
	// part of an answer, past what a read is admitted with, and then nothing
	store := func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "{"+strings.Repeat(" ", 8<<20))
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}
	logs := newLogQLFixture(t, store)
	traced := newTraceFixture(t, store)
	profiled := newProfileFixture(t, 5)
	profileAPI := httptest.NewServer(http.HandlerFunc(store))
	t.Cleanup(profileAPI.Close)
	cfg := profiles.LoadConfig()
	cfg.Enabled, cfg.URL, cfg.Clusters, cfg.Timeout = true, profileAPI.URL, map[string]string{"self": "kubeast"}, time.Second
	profileStore, err := profiles.New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	profiled.h.SetProfileStore(profileStore)
	logPool, tracePool, profilePool := NewQueryPool(logs.h, QueryPoolOptions{}), NewQueryPool(traced.h, QueryPoolOptions{}), NewQueryPool(profiled.h, QueryPoolOptions{})
	for _, c := range []struct {
		name, target string
		serve        http.HandlerFunc
	}{
		{"logs", logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=30m"), logPool.LogQL},
		{"traces", traceTarget("/api/v1/traces/search", `{}`) + "&since=30m", tracePool.TraceSearch},
		{"profiles", "/api/v1/profiles/render?type=" + profileType + "&service=api&since=30m", profilePool.ProfileRender},
	} {
		g := newByteGate(64 << 20)
		serve := g.middleware(queryPoolGateWait, c.serve)
		ask := func() *httptest.ResponseRecorder {
			w := httptest.NewRecorder()
			serve.ServeHTTP(w, logSearchRequestAs(c.target, "self", "", otherLogReader))
			return w
		}
		if w := ask(); w.Code != http.StatusBadGateway && w.Code != http.StatusGatewayTimeout || w.Header().Get("Retry-After") != "" {
			t.Errorf("%s: a slow store, no wait: %d, Retry-After %q, %.300s", c.name, w.Code, w.Header().Get("Retry-After"), w.Body)
		}
		// room for the read's first share and no more until after the store's time is up
		filler, err := g.reserve(context.Background(), "a", g.budget/2)
		if err != nil {
			t.Fatal(err)
		}
		second, err := g.reserve(context.Background(), "b", g.budget/2-poolReadCost(logSearchRequestAs(c.target, "self", "", otherLogReader)))
		if err != nil {
			t.Fatal(err)
		}
		g.mu.Lock()
		g.over = filler
		g.mu.Unlock()
		done := time.AfterFunc(1500*time.Millisecond, func() { filler.release(); second.release() })
		if w := ask(); w.Code != http.StatusServiceUnavailable || w.Header().Get("Retry-After") == "" {
			t.Errorf("%s: a read that waited: %d, Retry-After %q, %.300s", c.name, w.Code, w.Header().Get("Retry-After"), w.Body)
		}
		if done.Stop() {
			filler.release()
			second.release()
		}
		// a wait that took next to none of the read's time does not make a slow store's timeout busy
		filler, err = g.reserve(context.Background(), "a", g.budget/2)
		if err != nil {
			t.Fatal(err)
		}
		second, err = g.reserve(context.Background(), "b", g.budget/2-poolReadCost(logSearchRequestAs(c.target, "self", "", otherLogReader)))
		if err != nil {
			t.Fatal(err)
		}
		g.mu.Lock()
		g.over = filler
		g.mu.Unlock()
		var once sync.Once
		release := func() { once.Do(func() { filler.release(); second.release() }) }
		stop := onGrowthWait(g, release)
		if w := ask(); w.Code == http.StatusServiceUnavailable || w.Header().Get("Retry-After") != "" {
			t.Errorf("%s: a slow store after a short wait: %d, Retry-After %q, %.300s", c.name, w.Code, w.Header().Get("Retry-After"), w.Body)
		}
		stop()
		release()
	}
}
