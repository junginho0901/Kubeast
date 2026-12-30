package api

import (
	"context"
	"encoding/json"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

// memLibrary is the LibraryStore in memory, as the API reads it: the Postgres one is held to the same answers by
// internal/store's tests. A library panel's uses are counted from the dashboards of ds, as the table of uses holds them.
type memLibrary struct {
	mu      sync.Mutex
	ds      *memStore
	rows    map[string]*store.LibraryPanel
	deleted map[string]bool
	// reads counts the reads of several panels at once (LibraryMany), which a dashboard's read must make once.
	reads int
}

func newMemLibrary(ds *memStore) *memLibrary {
	return &memLibrary{ds: ds, rows: map[string]*store.LibraryPanel{}, deleted: map[string]bool{}}
}

func (m *memLibrary) usesOf(id string) int {
	m.ds.mu.Lock()
	defer m.ds.mu.Unlock()
	n := 0
	for did, d := range m.ds.rows {
		if m.ds.deleted[did] {
			continue
		}
		for _, p := range d.Doc.Spec.Panels {
			if p.Library != nil && p.Library.ID == id {
				n++
				break
			}
		}
	}
	return n
}

func (m *memLibrary) with(p store.LibraryPanel) store.LibraryPanel {
	p.Uses = m.usesOf(p.ID)
	return p
}

func (m *memLibrary) LibraryList(_ context.Context, q store.LibraryListQuery) ([]store.LibrarySummary, bool, error) {
	m.mu.Lock()
	var found []store.LibraryPanel
	for id, p := range m.rows {
		if !m.deleted[id] && (p.Visibility == store.Shared || p.Owner == q.Viewer) && q.Clusters.Has(p.Cluster) &&
			strings.Contains(strings.ToLower(p.Name), strings.ToLower(q.Text)) && (q.Kind == "" || p.Panel.Kind == q.Kind) {
			found = append(found, *p)
		}
	}
	m.mu.Unlock()
	sort.Slice(found, func(i, j int) bool { return found[i].ID < found[j].ID })
	more := false
	if len(found) > q.Limit {
		found, more = found[:q.Limit], true
	}
	out := make([]store.LibrarySummary, 0, len(found))
	for _, p := range found {
		out = append(out, store.LibrarySummary{ID: p.ID, UID: p.UID, Name: p.Name, Folder: p.Folder, Cluster: p.Cluster, Kind: p.Panel.Kind,
			Owner: p.Owner, Visibility: p.Visibility, EditAccess: p.EditAccess, Version: p.Version, Uses: m.usesOf(p.ID), UpdatedAt: p.UpdatedAt, InFolder: p.InFolder})
	}
	return out, more, nil
}

func (m *memLibrary) LibraryGet(_ context.Context, id string) (store.LibraryPanel, error) {
	m.mu.Lock()
	p, ok := m.rows[id]
	gone := m.deleted[id]
	m.mu.Unlock()
	if !ok || gone {
		return store.LibraryPanel{}, store.ErrNotFound
	}
	return m.with(*p), nil
}

func (m *memLibrary) LibraryMany(_ context.Context, ids []string, read store.LibraryRead) (map[string]store.LibraryPanel, error) {
	m.mu.Lock()
	m.reads++
	var rows []store.LibraryPanel
	given := map[string]bool{}
	for _, id := range ids {
		if p, ok := m.rows[id]; ok && !m.deleted[id] && !given[id] {
			given[id] = true
			rows = append(rows, *p)
		}
	}
	m.mu.Unlock()
	out := map[string]store.LibraryPanel{}
	for _, p := range rows {
		p = m.with(p)
		if err := readPanel(&p, read); err != nil {
			return nil, err
		}
		out[p.ID] = p
	}
	return out, nil
}

// readPanel gives p to read as the database store does: its content as stored, and p with its kind alone.
func readPanel(p *store.LibraryPanel, read store.LibraryRead) error {
	if read == nil {
		return nil
	}
	b, err := json.Marshal(p.Panel)
	if err != nil {
		return err
	}
	p.Panel = model.Panel{Kind: p.Panel.Kind}
	return read(p, b)
}

func (m *memLibrary) LibraryByUID(_ context.Context, uids []string, read store.LibraryRead) (map[string]store.LibraryPanel, error) {
	m.mu.Lock()
	out := map[string]store.LibraryPanel{}
	for id, p := range m.rows {
		if m.deleted[id] || p.UID == "" {
			continue
		}
		for _, u := range uids {
			if u == p.UID {
				out[u] = *p
			}
		}
	}
	m.mu.Unlock()
	for u, p := range out {
		p = m.with(p)
		if err := readPanel(&p, read); err != nil {
			return nil, err
		}
		out[u] = p
	}
	return out, nil
}

// placed is a new library item's InFolder on the lists, after check on them, as PG's create has it.
func placed(ds *memStore, folder, visibility string, check func([]store.Folder) error) (bool, error) {
	if ds.folders == nil || visibility != store.Shared {
		return false, nil
	}
	lists := ds.folders.snapshot()
	if check != nil {
		if err := check(lists); err != nil {
			return false, err
		}
	}
	return store.InFolder(lists, folder, visibility, false, false), nil
}

// kept is a written library item's InFolder, as PG's update has it: was and release are those of the held row.
func kept(ds *memStore, folder, visibility string, was, release bool) bool {
	return ds.folders != nil && store.InFolder(ds.folders.snapshot(), folder, visibility, was, release)
}

// clash is the error of a name or uid that another library panel (not deleted) has: the unique indexes of migration 46.
func (m *memLibrary) clash(id string, p store.LibraryPanel) error {
	for other, o := range m.rows {
		if other == id || m.deleted[other] {
			continue
		}
		if o.Owner == p.Owner && o.Folder == p.Folder && o.Name == p.Name {
			return store.ErrLibraryNameTaken
		}
		if p.UID != "" && o.UID == p.UID {
			return store.ErrLibraryUIDTaken
		}
	}
	return nil
}

func (m *memLibrary) LibraryCreate(_ context.Context, p store.LibraryPanel) (store.LibraryPanel, error) {
	if p.EditAccess == "" {
		p.EditAccess = store.EditInherit
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.clash("", p); err != nil {
		return store.LibraryPanel{}, err
	}
	inFolder, err := placed(m.ds, p.Folder, p.Visibility, p.CheckPlace)
	if err != nil {
		return store.LibraryPanel{}, err
	}
	p.InFolder, p.CheckPlace = inFolder, nil
	p.Version = 1
	p.CreatedAt, p.UpdatedAt = time.Unix(1, 0), time.Unix(1, 0)
	p.Panel.Library, p.Panel.Repeat, p.Panel.Show = nil, nil, nil
	m.rows[p.ID] = &p
	return p, nil
}

func (m *memLibrary) held(id string, check store.Check, release *bool) (*store.LibraryPanel, error) {
	p, ok := m.rows[id]
	if !ok || m.deleted[id] {
		return nil, store.ErrNotFound
	}
	if check != nil {
		if err := check(store.Held{Owner: p.Owner, Visibility: p.Visibility, Cluster: p.Cluster, Folder: p.Folder, Name: p.Name, Version: p.Version, UID: p.UID, EditAccess: p.EditAccess, Teams: []store.TeamRef{}, InFolder: p.InFolder, Release: release}); err != nil {
			return nil, err
		}
	}
	return p, nil
}

func (m *memLibrary) LibraryUpdate(_ context.Context, id string, asked int, n store.LibraryPanel, check store.Check) (store.LibraryPanel, error) {
	m.mu.Lock()
	release := new(bool)
	p, err := m.held(id, check, release)
	if err != nil {
		m.mu.Unlock()
		return store.LibraryPanel{}, err
	}
	if p.Version != asked {
		cur := p.Version
		m.mu.Unlock()
		return store.LibraryPanel{}, &store.VersionConflict{Asked: asked, Current: cur}
	}
	n.Owner = p.Owner
	if err := m.clash(id, n); err != nil {
		m.mu.Unlock()
		return store.LibraryPanel{}, err
	}
	n.Panel.Library, n.Panel.Repeat, n.Panel.Show = nil, nil, nil
	p.InFolder = kept(m.ds, n.Folder, n.Visibility, p.InFolder, *release)
	p.UID, p.Name, p.Folder, p.Cluster, p.Visibility, p.Panel = n.UID, n.Name, n.Folder, n.Cluster, n.Visibility, n.Panel
	if n.EditAccess != "" {
		p.EditAccess = n.EditAccess
	}
	p.Version++
	out := *p
	m.mu.Unlock()
	return m.with(out), nil
}

func (m *memLibrary) LibraryDelete(_ context.Context, id string, check store.Check) error {
	m.mu.Lock()
	if _, err := m.held(id, check, new(bool)); err != nil {
		m.mu.Unlock()
		return err
	}
	m.mu.Unlock()
	if n := m.usesOf(id); n > 0 {
		return &store.LibraryInUse{Uses: n}
	}
	m.mu.Lock()
	m.deleted[id] = true
	m.mu.Unlock()
	return nil
}

func (m *memLibrary) LibraryUses(_ context.Context, id string) ([]store.LibraryUse, error) {
	m.ds.mu.Lock()
	defer m.ds.mu.Unlock()
	out := []store.LibraryUse{}
	for did, d := range m.ds.rows {
		if m.ds.deleted[did] {
			continue
		}
		for k, p := range d.Doc.Spec.Panels {
			if p.Library != nil && p.Library.ID == id {
				out = append(out, store.LibraryUse{DashboardID: did, Title: d.Doc.Metadata.Title, Folder: d.Doc.Metadata.Folder,
					Cluster: d.Doc.Metadata.Scope.Cluster, Owner: d.Owner, Visibility: d.Visibility, PanelKey: k, Teams: d.Teams, Grants: d.Grants, EditAccess: d.EditAccess, InFolder: d.InFolder})
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].DashboardID+out[i].PanelKey < out[j].DashboardID+out[j].PanelKey })
	return out, nil
}

var _ store.LibraryStore = (*memLibrary)(nil)
