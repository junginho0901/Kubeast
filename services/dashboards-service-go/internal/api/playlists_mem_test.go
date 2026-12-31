package api

import (
	"context"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

// memPlaylists is the PlaylistStore in memory, as the API reads it: the Postgres one is held to the same answers by
// internal/store's tests. A playlist's dashboards are read from those of ds.
type memPlaylists struct {
	mu   sync.Mutex
	ds   *memStore
	rows map[string]*store.Playlist
	// reads counts the reads of the playlists' rows, which a screen's opening must keep to one each.
	reads int
}

func newMemPlaylists(ds *memStore) *memPlaylists {
	return &memPlaylists{ds: ds, rows: map[string]*store.Playlist{}}
}

func (m *memPlaylists) head(id string) (store.PlaylistItem, bool) {
	m.ds.mu.Lock()
	defer m.ds.mu.Unlock()
	d, ok := m.ds.rows[id]
	if !ok || m.ds.deleted[id] || m.ds.ended(id) {
		return store.PlaylistItem{}, false
	}
	md := d.Doc.Metadata
	return store.PlaylistItem{Teams: d.Teams, Grants: d.Grants, DashboardID: id, Title: md.Title, Folder: &md.Folder, Cluster: md.Scope.Cluster, Owner: d.Owner, Visibility: d.Visibility, EditAccess: d.EditAccess, InFolder: d.InFolder}, true
}

func (m *memPlaylists) filled(p store.Playlist) store.Playlist {
	p.Items, p.Gone = []store.PlaylistItem{}, 0
	for _, id := range p.ItemIDs {
		if it, ok := m.head(id); ok {
			p.Items = append(p.Items, it)
		} else {
			p.Gone++
		}
	}
	return p
}

func (m *memPlaylists) PlaylistList(_ context.Context, q store.PlaylistListQuery) ([]store.PlaylistSummary, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var found []store.Playlist
	for _, p := range m.rows {
		if (p.Visibility == store.Shared || p.Owner == q.Viewer) && q.Clusters.Has(p.Cluster) &&
			strings.Contains(strings.ToLower(p.Name), strings.ToLower(q.Text)) {
			found = append(found, *p)
		}
	}
	sort.Slice(found, func(i, j int) bool { return found[i].ID < found[j].ID })
	more := false
	if q.Limit > 0 && len(found) > q.Limit {
		found, more = found[:q.Limit], true
	}
	out := []store.PlaylistSummary{}
	for _, p := range found {
		out = append(out, store.PlaylistSummary{ID: p.ID, Name: p.Name, Cluster: p.Cluster, Owner: p.Owner, Visibility: p.Visibility,
			IntervalSeconds: p.IntervalSeconds, Version: p.Version, Items: len(p.ItemIDs), UpdatedAt: p.UpdatedAt, EditAccess: p.EditAccess})
	}
	return out, more, nil
}

func (m *memPlaylists) PlaylistGet(_ context.Context, id string) (store.Playlist, error) {
	m.mu.Lock()
	m.reads++
	p, ok := m.rows[id]
	m.mu.Unlock()
	if !ok {
		return store.Playlist{}, store.ErrNotFound
	}
	return m.filled(*p), nil
}

func (m *memPlaylists) PlaylistHeads(_ context.Context, ids []string) (map[string]store.PlaylistItem, error) {
	out := map[string]store.PlaylistItem{}
	for _, id := range ids {
		if it, ok := m.head(id); ok {
			out[id] = it
		}
	}
	return out, nil
}

func (m *memPlaylists) clash(id string, p store.Playlist) error {
	for other, o := range m.rows {
		if other != id && o.Owner == p.Owner && o.Name == p.Name {
			return store.ErrPlaylistNameTaken
		}
	}
	return nil
}

func (m *memPlaylists) itemsThere(ids []string) error {
	for _, id := range ids {
		if _, ok := m.head(id); !ok {
			return store.ErrPlaylistItemGone
		}
	}
	return nil
}

func (m *memPlaylists) PlaylistCreate(_ context.Context, p store.Playlist) (store.Playlist, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.clash("", p); err != nil {
		return store.Playlist{}, err
	}
	if err := m.itemsThere(p.ItemIDs); err != nil {
		return store.Playlist{}, err
	}
	p.Version, p.CreatedAt, p.UpdatedAt = 1, time.Now(), time.Now()
	if p.EditAccess == "" {
		p.EditAccess = store.EditInherit
	}
	m.rows[p.ID] = &p
	return m.filled(p), nil
}

func (m *memPlaylists) held(id string, check store.Check) (*store.Playlist, error) {
	p, ok := m.rows[id]
	if !ok {
		return nil, store.ErrNotFound
	}
	if check != nil {
		if err := check(store.Held{Owner: p.Owner, Visibility: p.Visibility, Cluster: p.Cluster, Name: p.Name, Version: p.Version, EditAccess: p.EditAccess, Teams: []store.TeamRef{}}); err != nil {
			return nil, err
		}
	}
	return p, nil
}

func (m *memPlaylists) PlaylistUpdate(_ context.Context, id string, asked int, n store.Playlist, check store.Check) (store.Playlist, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	p, err := m.held(id, check)
	if err != nil {
		return store.Playlist{}, err
	}
	if p.Version != asked {
		return store.Playlist{}, &store.VersionConflict{Asked: asked, Current: p.Version}
	}
	n.ID, n.Owner = id, p.Owner
	if n.EditAccess == "" {
		n.EditAccess = p.EditAccess
	}
	if err := m.clash(id, n); err != nil {
		return store.Playlist{}, err
	}
	if err := m.itemsThere(n.ItemIDs); err != nil {
		return store.Playlist{}, err
	}
	n.Version, n.CreatedAt, n.UpdatedAt = p.Version+1, p.CreatedAt, time.Now()
	m.rows[id] = &n
	return m.filled(n), nil
}

func (m *memPlaylists) PlaylistDelete(_ context.Context, id string, check store.Check) (store.Playlist, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	p, err := m.held(id, check)
	if err != nil {
		return store.Playlist{}, err
	}
	gone := *p
	delete(m.rows, id)
	return gone, nil
}
