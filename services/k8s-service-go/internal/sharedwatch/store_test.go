package sharedwatch

import (
	"context"
	"errors"
	"fmt"
	"testing"
)

// memStore is an off list in memory, as PGStore keeps it.
type memStore struct {
	version int64
	off     Off
	err     error
	writes  int
}

func (m *memStore) ReadOff(context.Context) (int64, Off, error) { return m.version, m.off, m.err }

func (m *memStore) WriteOff(_ context.Context, off Off, reason, by string) (int64, Off, error) {
	if m.err != nil {
		return 0, Off{}, m.err
	}
	m.writes++
	before := m.off
	m.version++
	m.off = off
	return m.version, before, nil
}

func TestASwitchChangeIsStoredTakenHereAndRefusedWhenItNamesNoSharedList(t *testing.T) {
	store := &memStore{}
	s := NewSync(store, nodesOn, nil)
	s.Read(context.Background())
	sw := Switcher{Store: store, Sync: s}
	if _, _, err := sw.SetOff(context.Background(), Off{Groups: []string{"secrets"}}, "r", "a"); err == nil || store.writes != 0 {
		t.Fatalf("an off list naming no shared list: err %v, writes %d", err, store.writes)
	}
	version, before, err := sw.SetOff(context.Background(), Off{Clusters: []string{"c1"}}, "r", "a")
	if err != nil || version != 1 || len(before.Clusters) != 0 {
		t.Fatalf("version %d before %+v err %v", version, before, err)
	}
	if s.Now().Version != 1 || s.Now().Shares("c1", GroupNodes) || !s.Now().Shares("c2", GroupNodes) {
		t.Fatal("the change was not taken on this server at once")
	}
	store.err = errors.New("database paused")
	if _, _, err := sw.SetOff(context.Background(), Off{All: true}, "r", "a"); err == nil || !s.Now().Shares("c2", GroupNodes) {
		t.Fatalf("a failed write: err %v", err)
	}
}

func TestAStoredListThatIsNotOneKeepsTheLastReading(t *testing.T) {
	store := &memStore{version: 3}
	s := NewSync(store, nodesOn, nil)
	results := map[string]int{}
	s.CountReads(func(r string) { results[r]++ })
	s.Read(context.Background())
	store.version, store.err = 4, fmt.Errorf("%w: unexpected end of JSON input", ErrBadDoc)
	s.Read(context.Background())
	if s.Now().Version != 3 || results[ReadBadDoc] != 1 || results[ReadOK] != 1 {
		t.Fatalf("version %d results %v", s.Now().Version, results)
	}
}
