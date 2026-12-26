package alertengine

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestOwnerLocksSayWhoIsLockedAndKeepTheAnswer(t *testing.T) {
	calls, fail := 0, false
	auth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls++
		if fail {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"a": map[string]any{"exists": true, "dormant_locked": true}, "b": map[string]any{"exists": true}})
	}))
	defer auth.Close()
	locks := NewOwnerLocks(auth.URL, "token")
	at := time.Now()
	locks.checks.now = func() time.Time { return at }
	for range 2 {
		got := locks.Locked(context.Background(), []string{"a", "b", "a"})
		if !got["a"] || got["b"] || calls != 1 {
			t.Fatalf("%v after %d calls", got, calls)
		}
	}
	// past the kept answer and the second between asks: the failed ask says no one new, the earlier answer stands
	fail, at = true, at.Add(ownerFresh+time.Second)
	if got := locks.Locked(context.Background(), []string{"a", "c"}); !got["a"] || got["c"] || calls != 2 {
		t.Fatalf("%v after %d calls", got, calls)
	}
	at = at.Add(ownerStaleUse)
	if got := locks.Locked(context.Background(), []string{"a"}); got["a"] || calls != 3 {
		t.Fatalf("%v after %d calls", got, calls)
	}
}
