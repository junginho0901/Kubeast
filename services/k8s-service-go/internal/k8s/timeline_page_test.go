package k8s

import (
	"context"
	"testing"
	"time"
)

// followingEvents is following with the events in a table and the rollouts' lists of one page, kept.
func followingEvents(t *testing.T) *followSetup {
	t.Helper()
	l := following(t, 900)
	keptLateAge = 2 * time.Minute // following puts it back
	l.api.anyApps = true
	l.same(t)
	l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	return l
}

func TestASilentClusterIsAnsweredWithItsOnePageLists(t *testing.T) {
	l := followingEvents(t)
	l.clock.advance(11 * time.Second)
	l.silence(t)
	was := l.clock.read()
	l.api.mu.Lock()
	asked := l.api.asked
	l.api.mu.Unlock()
	for range 6 {
		res, err := l.askClock(t, WithProgressReads(WithLateReads(wideCaller("f@example.com"))))
		if err != nil {
			t.Fatal(err)
		}
		if res.Summary["read_at"] == nil || res.Summary["newer_not_ready"] != true || res.Summary["rollouts_error"] != nil {
			t.Fatalf("summary %v", res.Summary)
		}
		l.clock.advance(4 * time.Second)
	}
	if first := l.clock.read().Sub(was); first < 24*time.Second {
		t.Fatalf("only %v passed", first)
	}
	l.api.mu.Lock()
	defer l.api.mu.Unlock()
	if n := l.api.asked - asked; n > 3 {
		t.Errorf("%d requests of a silent cluster, want one a kind at a time", n)
	}
}

// A cluster whose lists are all of one page is answered with them too; with following off none is kept.
func TestAClusterWithNoTableIsAnsweredWithItsOnePageLists(t *testing.T) {
	l := following(t, 10)
	keptLateAge = 2 * time.Minute // following puts it back
	l.api.anyApps = true
	l.read(t, l.fresh(false), wideCaller("f@example.com"), "", 24)
	if n := keptRoom.places.InUse(); n != 0 {
		t.Errorf("%d places held with following off", n)
	}
	for range 2 { // the first asking starts following: its own read of the list is not kept
		l.read(t, l.s, wideCaller("f@example.com"), "", 24)
		l.clock.advance(time.Second)
	}
	l.clock.advance(11 * time.Second)
	l.silence(t)
	for range 3 {
		res, err := l.askClock(t, WithProgressReads(WithLateReads(wideCaller("f@example.com"))))
		if err != nil {
			t.Fatal(err)
		}
		if res.Summary["read_at"] == nil || res.Summary["newer_not_ready"] != true || res.Summary["rollouts_error"] != nil {
			t.Fatalf("summary %v", res.Summary)
		}
		l.clock.advance(4 * time.Second)
	}
	// one never asked about: nothing of the kept lists
	stranger, cancel := context.WithTimeout(wideCaller("g@example.com"), 3*time.Second)
	defer cancel()
	if res, err := l.s.GetNamespaceTimeline(WithProgressReads(WithLateReads(stranger)), "", 24, 500, ""); err == nil {
		t.Fatalf("a caller the cluster never allowed was answered: %d events", len(res.Events))
	}
}

func TestAOnePageListTakesNoRoomFromAListOfMore(t *testing.T) {
	keptSettings(t, 2, 1<<20, time.Minute)
	keptLateAge = 5 * time.Minute // keptSettings puts it back
	clock := newKeptClock()
	var k keptWindows[int]
	held := func(key string) bool {
		k.mu.Lock()
		defer k.mu.Unlock()
		return k.held[key] != nil
	}
	k.put("a", 1, clock.read(), 1)
	k.put("b", 2, clock.read(), 1)
	clock.advance(61 * time.Second) // both past their time, held for late readers
	k.putAs("page", 3, clock.read(), 1, true)
	if !held("a") || !held("b") || held("page") {
		t.Fatalf("a %v b %v page %v", held("a"), held("b"), held("page"))
	}
	k.forget("a")
	k.forget("b")
	k.putAs("p1", 1, clock.read(), 1, true)
	k.putAs("p2", 2, clock.read(), 1, true)
	k.putAs("p3", 3, clock.read(), 1, true)
	if !held("p3") {
		t.Error("a page takes no room from a page")
	}
	k.forget("p1")
	k.forget("p2")
	k.forget("p3")
	k.put("old", 1, clock.read(), 1)
	clock.advance(61 * time.Second)
	k.putAs("p1", 1, clock.read(), 1, true)
	k.put("new", 2, clock.read(), 1)
	if !held("old") || !held("new") || held("p1") {
		t.Errorf("old %v new %v p1 %v: the page goes first", held("old"), held("new"), held("p1"))
	}
	k.forget("old")
	k.forget("new")
	k.putAs("p1", 1, clock.read(), 1, true)
	k.putAs("p2", 2, clock.read(), 1, true)
	k.put("more", 3, clock.read(), 1)
	if !held("more") || held("p1") == held("p2") {
		t.Errorf("more %v p1 %v p2 %v", held("more"), held("p1"), held("p2"))
	}
	k.forget("more")
	k.forget("p1")
	k.forget("p2")
}
