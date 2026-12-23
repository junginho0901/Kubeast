package api

import (
	"context"
	"sort"
	"sync"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

// memMarks is the MarkStore in memory, as the API reads it: the Postgres one is held to the same answers by
// internal/store's tests. clock is what the open times read.
type memMarks struct {
	mu     sync.Mutex
	ds     *memStore
	stars  map[string]map[string]bool
	recent map[string]map[string]time.Time
	clock  time.Time
	// cap is the most stars a person holds (the store's limit, lowered by a test).
	cap int
}

func newMemMarks(ds *memStore) *memMarks {
	return &memMarks{ds: ds, stars: map[string]map[string]bool{}, recent: map[string]map[string]time.Time{}, clock: time.Unix(1000, 0), cap: store.MaxStarsPerUser}
}

func (m *memMarks) live(id string) bool {
	m.ds.mu.Lock()
	defer m.ds.mu.Unlock()
	_, ok := m.ds.rows[id]
	return ok && !m.ds.deleted[id]
}

func (m *memMarks) StarSet(_ context.Context, user, id string) error {
	if !m.live(id) {
		return store.ErrNotFound
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.stars[user] == nil {
		m.stars[user] = map[string]bool{}
	}
	if !m.stars[user][id] && len(m.stars[user]) >= m.cap {
		return store.ErrStarLimit
	}
	m.stars[user][id] = true
	return nil
}

func (m *memMarks) StarClear(_ context.Context, user, id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.stars[user], id)
	return nil
}

func (m *memMarks) RecentTouch(_ context.Context, user, id string) error {
	if !m.live(id) {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.recent[user] == nil {
		m.recent[user] = map[string]time.Time{}
	}
	m.clock = m.clock.Add(time.Second)
	m.recent[user][id] = m.clock
	return nil
}

func (m *memMarks) RecentList(_ context.Context, user string) ([]store.Recent, error) {
	m.mu.Lock()
	type seen struct {
		id string
		at time.Time
	}
	var rows []seen
	for id, at := range m.recent[user] {
		rows = append(rows, seen{id, at})
	}
	m.mu.Unlock()
	sort.Slice(rows, func(i, j int) bool { return rows[i].at.After(rows[j].at) })
	var out []store.Recent
	for _, r := range rows {
		if h, err := m.ds.Head(context.Background(), r.id); err == nil {
			out = append(out, store.Recent{Summary: h, ViewedAt: r.at})
		}
	}
	return out, nil
}
