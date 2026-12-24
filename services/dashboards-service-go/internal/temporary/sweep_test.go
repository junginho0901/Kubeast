package temporary

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/audit"
)

type fakeStore struct {
	mu    sync.Mutex
	calls []int
	ended []store.Expired
	err   error
}

func (f *fakeStore) ExpireDue(_ context.Context, limit int) ([]store.Expired, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, limit)
	return f.ended, f.err
}

type fakeLock struct {
	ok       bool
	err      error
	released int
}

func (l *fakeLock) TryLock(context.Context) (func(), bool, error) {
	if l.err != nil || !l.ok {
		return nil, false, l.err
	}
	return func() { l.released++ }, true, nil
}

type fakeAudit struct {
	got  []audit.Record
	fail bool
}

func (a *fakeAudit) Write(_ context.Context, rec audit.Record) (int64, error) {
	if a.fail {
		return 0, errors.New("down")
	}
	a.got = append(a.got, rec)
	return int64(len(a.got)), nil
}

func ended() []store.Expired {
	at := time.Date(2026, 12, 11, 9, 0, 0, 0, time.UTC)
	return []store.Expired{
		{ID: "00000000-0000-4000-8000-000000000001", Owner: "u1", Cluster: "c1", Folder: "f", Name: "a", Version: 3, ExpiresAt: at},
		{ID: "00000000-0000-4000-8000-000000000002", Owner: "u2", Cluster: "*", Folder: "", Name: "b", Version: 1, ExpiresAt: at},
	}
}

func TestOnceEndsWhatTheStoreEndsAndLeavesOneRowEach(t *testing.T) {
	st, lk, au := &fakeStore{ended: ended()}, &fakeLock{ok: true}, &fakeAudit{}
	n := Sweeper{Store: st, Lock: lk, Audit: au, Batch: 7}.Once(context.Background())
	if n != 2 || len(st.calls) != 1 || st.calls[0] != 7 || lk.released != 1 {
		t.Fatalf("ended %d, store calls %v, lock released %d", n, st.calls, lk.released)
	}
	if len(au.got) != 2 {
		t.Fatalf("%d audit rows, want 2", len(au.got))
	}
	r := au.got[0]
	if r.Action != "dashboard.dashboard.expire" || r.Service != audit.ServiceDashboards || r.ActorUserID != "system" || r.TargetType != "dashboard" ||
		r.TargetID != ended()[0].ID || r.Cluster != "c1" || r.Result != audit.ResultSuccess {
		t.Fatalf("row = %+v", r)
	}
	if au.got[1].Cluster != "" {
		t.Errorf("the row of a dashboard of every cluster names cluster %q, want none", au.got[1].Cluster)
	}
	var before map[string]any
	if err := json.Unmarshal(r.Before, &before); err != nil || before["expires_at"] != "2026-12-11T09:00:00Z" || before["version"] != float64(3) {
		t.Fatalf("before = %s %v", r.Before, err)
	}
	if _, has := before["spec"]; has {
		t.Errorf("the row holds the document: %s", r.Before)
	}
}

func TestOnceDoesNothingWhileAnotherPodHasTheTurn(t *testing.T) {
	st, au := &fakeStore{ended: ended()}, &fakeAudit{}
	if n := (Sweeper{Store: st, Lock: &fakeLock{ok: false}, Audit: au}).Once(context.Background()); n != 0 || len(st.calls) != 0 || len(au.got) != 0 {
		t.Fatalf("ended %d, store calls %v, rows %d: a pod without the turn must touch nothing", n, st.calls, len(au.got))
	}
}

func TestOnceDoesNothingWhenItsRowCouldNotBeStored(t *testing.T) {
	st, lk := &fakeStore{ended: ended()}, &fakeLock{ok: true}
	s := Sweeper{Store: st, Lock: lk, Audit: &fakeAudit{}, Ready: func(context.Context) error { return errors.New("audit unavailable") }}
	if n := s.Once(context.Background()); n != 0 || len(st.calls) != 0 {
		t.Fatalf("ended %d with the audit store down, store calls %v", n, st.calls)
	}
}

func TestOnceLeavesNoRowForAFailedSweepAndSurvivesAFailedRow(t *testing.T) {
	au := &fakeAudit{}
	if n := (Sweeper{Store: &fakeStore{err: errors.New("db")}, Lock: &fakeLock{ok: true}, Audit: au}).Once(context.Background()); n != 0 || len(au.got) != 0 {
		t.Fatalf("a failed sweep: ended %d, rows %d", n, len(au.got))
	}
	if n := (Sweeper{Store: &fakeStore{ended: ended()}, Lock: &fakeLock{ok: true}, Audit: &fakeAudit{fail: true}}).Once(context.Background()); n != 2 {
		t.Fatalf("a row that could not be stored stops the count: %d", n)
	}
	if n := (Sweeper{Store: &fakeStore{ended: ended()}, Lock: &fakeLock{err: errors.New("db")}, Audit: au}).Once(context.Background()); n != 0 {
		t.Fatalf("a turn that could not be asked ended %d", n)
	}
}

func TestRunTakesATurnEachInterval(t *testing.T) {
	st := &fakeStore{}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		Sweeper{Store: st, Lock: &fakeLock{ok: true}, Audit: &fakeAudit{}}.Run(ctx, 10*time.Millisecond)
		close(done)
	}()
	deadline := time.After(2 * time.Second)
	for {
		st.mu.Lock()
		n := len(st.calls)
		st.mu.Unlock()
		if n >= 2 {
			break
		}
		select {
		case <-deadline:
			t.Fatal("no two turns in 2 s")
		case <-time.After(5 * time.Millisecond):
		}
	}
	cancel()
	<-done
}

func TestWantedRunsOnWhileOnAndWhileOffOnlyWithAStoredOne(t *testing.T) {
	ask := func(found bool, err error, asked *int) func(context.Context) (bool, error) {
		return func(context.Context) (bool, error) { *asked++; return found, err }
	}
	var n int
	if !Wanted(context.Background(), true, ask(false, nil, &n)) || n != 0 {
		t.Errorf("on: want it run without asking (asked %d)", n)
	}
	if !Wanted(context.Background(), false, ask(true, nil, &n)) || n != 1 {
		t.Errorf("off with a stored one: want it run after one ask (asked %d)", n)
	}
	if Wanted(context.Background(), false, ask(false, nil, &n)) {
		t.Error("off and none stored: want no sweep")
	}
	if Wanted(context.Background(), false, ask(true, errors.New("down"), &n)) {
		t.Error("a failed ask: want no sweep")
	}
}
