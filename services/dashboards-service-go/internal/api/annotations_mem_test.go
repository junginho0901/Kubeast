package api

import (
	"context"
	"sort"
	"sync"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

// memAnnotations is the AnnotationStore in memory, as the API reads it: the Postgres one is held to the same answers by
// internal/store's tests. A dashboard that is deleted reads no note; its notes stay and read again with its undelete.
type memAnnotations struct {
	mu   sync.Mutex
	ds   *memStore
	rows []store.Annotation
	// cap is the most notes a dashboard holds (the store's limit, lowered by a test).
	cap int
}

func newMemAnnotations(ds *memStore) *memAnnotations {
	return &memAnnotations{ds: ds, cap: store.MaxAnnotationsPerDashboard}
}

func (m *memAnnotations) AnnotationList(_ context.Context, q store.AnnotationQuery) ([]store.Annotation, bool, error) {
	m.ds.mu.Lock()
	_, err := m.ds.held(q.DashboardID, nil)
	m.ds.mu.Unlock()
	if err != nil {
		return []store.Annotation{}, false, nil
	}
	m.mu.Lock()
	var found []store.Annotation
	for _, n := range m.rows {
		end := n.At
		if n.End != nil {
			end = *n.End
		}
		if n.DashboardID == q.DashboardID && (q.From.IsZero() || !end.Before(q.From)) && (q.To.IsZero() || !n.At.After(q.To)) {
			found = append(found, n)
		}
	}
	m.mu.Unlock()
	sort.Slice(found, func(i, j int) bool { return found[i].At.Before(found[j].At) })
	more := false
	if q.Limit > 0 && len(found) > q.Limit {
		found, more = found[:q.Limit], true
	}
	if found == nil {
		found = []store.Annotation{}
	}
	return found, more, nil
}

func (m *memAnnotations) AnnotationCreate(_ context.Context, a store.Annotation, check store.Check) (store.Annotation, error) {
	m.ds.mu.Lock()
	_, err := m.ds.held(a.DashboardID, check)
	m.ds.mu.Unlock()
	if err != nil {
		return store.Annotation{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	n := 0
	for _, r := range m.rows {
		if r.DashboardID == a.DashboardID {
			n++
		}
	}
	if n >= m.cap {
		return store.Annotation{}, store.ErrAnnotationLimit
	}
	m.rows = append(m.rows, a)
	return a, nil
}

func (m *memAnnotations) AnnotationUpdate(_ context.Context, dashboardID, id string, check store.Check, change func(store.Annotation) (store.Annotation, error)) (store.Annotation, store.Annotation, error) {
	var none store.Annotation
	m.ds.mu.Lock()
	_, err := m.ds.held(dashboardID, check)
	m.ds.mu.Unlock()
	if err != nil {
		return none, none, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for i, r := range m.rows {
		if r.ID != id || r.DashboardID != dashboardID {
			continue
		}
		next, err := change(r)
		if err != nil {
			return none, none, err
		}
		at := time.Now().UTC()
		next.UpdatedAt = &at
		m.rows[i] = next
		return r, next, nil
	}
	return none, none, store.ErrNotFound
}

func (m *memAnnotations) AnnotationDelete(_ context.Context, dashboardID, id string, check store.Check) (store.Annotation, error) {
	m.ds.mu.Lock()
	_, err := m.ds.held(dashboardID, check)
	m.ds.mu.Unlock()
	if err != nil {
		return store.Annotation{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for i, r := range m.rows {
		if r.ID == id && r.DashboardID == dashboardID {
			m.rows = append(m.rows[:i], m.rows[i+1:]...)
			return r, nil
		}
	}
	return store.Annotation{}, store.ErrNotFound
}
