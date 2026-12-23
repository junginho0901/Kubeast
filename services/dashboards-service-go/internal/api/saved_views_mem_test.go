package api

import (
	"context"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

// memSavedViews is the SavedViewStore in memory, as the API reads it: the Postgres one is held to the same answers by
// internal/store's tests.
type memSavedViews struct {
	mu    sync.Mutex
	rows  []store.SavedView
	tick  int
	owned int // the most views an owner keeps (the store's limit, lowered by a test)
}

func newMemSavedViews() *memSavedViews { return &memSavedViews{owned: store.MaxSavedViewsPerOwner} }

func (m *memSavedViews) now() time.Time {
	m.tick++
	return time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC).Add(time.Duration(m.tick) * time.Second)
}

func (m *memSavedViews) find(id string) int {
	for i, v := range m.rows {
		if v.ID == id {
			return i
		}
	}
	return -1
}

func (m *memSavedViews) taken(v store.SavedView, except string) bool {
	for _, o := range m.rows {
		if o.ID != except && o.Owner == v.Owner && o.Cluster == v.Cluster && o.Signal == v.Signal && strings.EqualFold(o.Title, v.Title) {
			return true
		}
	}
	return false
}

func (m *memSavedViews) SavedViewList(_ context.Context, q store.SavedViewQuery) ([]store.SavedViewSummary, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var found []store.SavedViewSummary
	for _, v := range m.rows {
		if v.IsPins() == q.Pins && (v.Visibility == store.Shared || v.Owner == q.Viewer) && q.Clusters.Has(v.Cluster) && (q.Cluster == "" || v.Cluster == q.Cluster) &&
			(q.Signal == "" || v.Signal == q.Signal) && strings.Contains(strings.ToLower(v.Title), strings.ToLower(q.Text)) {
			sum := v.SummaryOf()
			if q.Pins {
				sum.State = v.State
			}
			found = append(found, sum)
		}
	}
	sort.Slice(found, func(i, j int) bool {
		if q.Pins && (found[i].Owner == q.Viewer) != (found[j].Owner == q.Viewer) {
			return found[i].Owner == q.Viewer
		}
		return found[i].UpdatedAt.After(found[j].UpdatedAt)
	})
	next := ""
	if q.Limit > 0 && len(found) > q.Limit {
		found, next = found[:q.Limit], "more"
	}
	if found == nil {
		found = []store.SavedViewSummary{}
	}
	return found, next, nil
}

func (m *memSavedViews) SavedViewGet(_ context.Context, id string) (store.SavedView, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if i := m.find(id); i >= 0 {
		return m.rows[i], nil
	}
	return store.SavedView{}, store.ErrNotFound
}

func (m *memSavedViews) SavedViewCreate(_ context.Context, v store.SavedView) (store.SavedView, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	n := 0
	for _, o := range m.rows {
		if o.Owner == v.Owner {
			n++
		}
	}
	if n >= m.owned {
		return store.SavedView{}, store.ErrSavedViewLimit
	}
	if m.taken(v, "") {
		return store.SavedView{}, store.ErrSavedViewNameTaken
	}
	v.CreatedAt = m.now()
	v.UpdatedAt = v.CreatedAt
	m.rows = append(m.rows, v)
	return v, nil
}

func (m *memSavedViews) SavedViewUpdate(_ context.Context, id string, p store.SavedViewPatch, check store.SavedViewCheck) (store.SavedView, store.SavedView, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	i := m.find(id)
	if i < 0 {
		return store.SavedView{}, store.SavedView{}, store.ErrNotFound
	}
	before := m.rows[i]
	if check != nil {
		if err := check(before.SummaryOf()); err != nil {
			return store.SavedView{}, store.SavedView{}, err
		}
	}
	after := before
	if p.Title != nil {
		after.Title = *p.Title
	}
	if p.Visibility != nil {
		after.Visibility = *p.Visibility
	}
	if p.State != nil {
		after.State = p.State
	}
	if m.taken(after, id) {
		return store.SavedView{}, store.SavedView{}, store.ErrSavedViewNameTaken
	}
	after.UpdatedAt = m.now()
	m.rows[i] = after
	return before, after, nil
}

func (m *memSavedViews) SavedViewDelete(_ context.Context, id string, check store.SavedViewCheck) (store.SavedView, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	i := m.find(id)
	if i < 0 {
		return store.SavedView{}, store.ErrNotFound
	}
	gone := m.rows[i]
	if check != nil {
		if err := check(gone.SummaryOf()); err != nil {
			return store.SavedView{}, err
		}
	}
	m.rows = append(m.rows[:i], m.rows[i+1:]...)
	return gone, nil
}
