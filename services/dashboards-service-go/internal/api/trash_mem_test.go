package api

import (
	"context"
	"fmt"
	"net/http"
	"sort"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

// memTrash is the TrashStore in memory, as the API reads it: the Postgres one is held to the same answers by
// internal/store's tests. A dashboard of ds that is deleted is in the trash unless a test marks it expired.
type memTrash struct {
	mu      sync.Mutex
	ds      *memStore
	lib     *memLibrary
	expired map[string]bool
	// purged is what the next TrashPurge says it removed; purges counts its calls.
	purged, purges int
}

func newMemTrash(ds *memStore, lib *memLibrary) *memTrash {
	return &memTrash{ds: ds, lib: lib, expired: map[string]bool{}}
}

var trashDeletedAt = time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)

func (m *memTrash) TrashList(_ context.Context, q store.TrashQuery) ([]store.TrashEntry, bool, error) {
	m.ds.mu.Lock()
	defer m.ds.mu.Unlock()
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []store.TrashEntry
	for id, d := range m.ds.rows {
		edits := m.ds.given(*d, q.Viewer, q.ByTeam, q.Manage, store.LevelEdit)
		if !m.ds.deleted[id] || m.expired[id] || m.ds.ended(id) || !(m.ds.folderRow(*d, q.FolderHidden, q.FolderOpen, q.Manage) || d.Owner == q.Viewer || edits || m.ds.teamSees(store.ListQuery{Viewer: q.Viewer, ByTeam: q.ByTeam}, *d) || q.ByTeam && d.Visibility == store.Team && d.EditAccess == store.EditOwner && q.Manage.Has(d.Doc.Metadata.Scope.Cluster)) ||
			!(d.EditAccess == store.EditInherit || d.Owner == q.Viewer || edits || q.Manage.Has(d.Doc.Metadata.Scope.Cluster)) || !q.Clusters.Has(d.Doc.Metadata.Scope.Cluster) {
			continue
		}
		md := d.Doc.Metadata
		out = append(out, store.TrashEntry{Summary: store.Summary{ID: id, Name: md.Name, Title: md.Title, Folder: md.Folder, Tags: md.Tags,
			Scope: md.Scope, Owner: d.Owner, Visibility: d.Visibility, EditAccess: d.EditAccess, Teams: d.Teams, Grants: d.Grants, Provision: d.Provision, Version: md.Version, UpdatedAt: d.UpdatedAt, InFolder: d.InFolder}, DeletedAt: trashDeletedAt})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out, false, nil
}

func (m *memTrash) Undelete(_ context.Context, id string, _ int, check store.Check) (store.Dashboard, error) {
	m.ds.mu.Lock()
	defer m.ds.mu.Unlock()
	m.mu.Lock()
	defer m.mu.Unlock()
	d, ok := m.ds.rows[id]
	if !ok || !m.ds.deleted[id] || m.expired[id] || m.ds.ended(id) {
		return store.Dashboard{}, store.ErrNotFound
	}
	md := d.Doc.Metadata
	if check != nil {
		if err := check(store.Held{Owner: d.Owner, Visibility: d.Visibility, Cluster: md.Scope.Cluster, Folder: md.Folder, Name: md.Name, Version: md.Version, EditAccess: d.EditAccess, Teams: d.Teams, Grants: d.Grants, InFolder: d.InFolder}); err != nil {
			return store.Dashboard{}, err
		}
	}
	if m.ds.taken(id, d.Owner, d.Doc) {
		return store.Dashboard{}, store.ErrNameTaken
	}
	for _, p := range d.Doc.Spec.Panels {
		if p.Library != nil && m.lib.deleted[p.Library.ID] {
			return store.Dashboard{}, store.ErrLibraryMissing
		}
	}
	delete(m.ds.deleted, id)
	return *d, nil
}

func (m *memTrash) TrashPurge(context.Context, int, int) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.purges++
	return m.purged, nil
}

func newTrashHarness(t *testing.T) (*harness, *memTrash) {
	t.Helper()
	hs := newHarness(t)
	return hs, hs.bin
}

// newHarnessWithoutTrash serves the dashboards as a service without the trash store does.
func newHarnessWithoutTrash(t *testing.T) *harness {
	t.Helper()
	hs := &harness{t: t, store: newMemStore(), rows: &rows{}}
	hs.lib = newMemLibrary(hs.store)
	hs.ann = newMemAnnotations(hs.store)
	a := &API{Store: hs.store, Library: hs.lib, Annotations: hs.ann, Audit: hs.rows, Keep: store.Retention{Keep: 50}, NewID: func() string {
		hs.ids++
		return fmt.Sprintf("00000000-0000-4000-8000-%012d", hs.ids)
	}}
	r := chi.NewRouter()
	a.Routes(r, func(next http.Handler) http.Handler { return next })
	hs.h = r
	return hs
}
