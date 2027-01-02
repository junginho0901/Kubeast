package k8s

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

// A page of rows no watch keeps up says when they were last heard to be, also in the "unchanged" answer and the shared
// bytes; it says nothing while they are kept up, and asks the cluster for no list either way.
func TestAPodPageOfRowsNoWatchKeepsSaysWhenTheyWereRead(t *testing.T) {
	az := &watchedAuthz{allow: true}
	s, b, api := watchedService(t, az)
	start := time.Now().Add(-time.Second)
	watchPods(t, b)
	w := &b.syncedInformers().podWatch

	answer := func(revision string) (readAt, rev string) {
		t.Helper()
		var out struct {
			ReadAt   string `json:"read_at"`
			Revision string `json:"revision"`
		}
		q := PodPageQuery{Limit: 10, Revision: revision}
		raw, err := s.GetPodPageJSON(context.Background(), q)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatal(err)
		}
		page, err := s.GetPodPage(context.Background(), q)
		if err != nil {
			t.Fatal(err)
		}
		var own struct {
			ReadAt string `json:"read_at"`
		}
		if b, err := json.Marshal(page); err != nil || json.Unmarshal(b, &own) != nil || own.ReadAt != out.ReadAt {
			t.Errorf("the page made for one caller says %q, the shared one %q (%v)", own.ReadAt, out.ReadAt, err)
		}
		return out.ReadAt, out.Revision
	}
	read := func(at string) {
		t.Helper()
		got, err := time.Parse(time.RFC3339, at)
		if err != nil || got.Before(start.Truncate(time.Second)) || got.After(time.Now()) {
			t.Errorf("read_at %q, want the time the watch was last heard", at)
		}
	}

	at, rev := answer("")
	if at != "" {
		t.Errorf("kept up: read_at %q", at)
	}
	w.mu.Lock()
	n := w.n
	w.mu.Unlock()
	w.closed(n)
	if at, _ := answer(""); at != "" {
		t.Errorf("between two watches: read_at %q", at)
	}
	w.mu.Lock()
	w.ended = time.Now().Add(-time.Minute)
	w.mu.Unlock()
	at, _ = answer("")
	read(at)
	again, sameRev := answer(rev)
	if sameRev != rev || again != at {
		t.Errorf("the unchanged answer says %q under %q, the page %q under %q", again, sameRev, at, rev)
	}
	// silent but still open: as ended
	w.mu.Lock()
	w.open, w.behind, w.bookmarks, w.heard = true, false, 2, time.Now().Add(-podWatchQuiet)
	w.mu.Unlock()
	at, _ = answer("")
	read(at)
	w.mu.Lock()
	w.heard = time.Now()
	w.mu.Unlock()
	if at, _ := answer(""); at != "" {
		t.Errorf("heard again: read_at %q", at)
	}
	if len(api.podAsks) != 0 {
		t.Errorf("%d pod lists", len(api.podAsks))
	}
}
