package api

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sync"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

// memFolders is the folder lists of the tests, with the PostgreSQL store's rules of the database value "folder"
// (store.InFolder) on memStore's rows.
type memFolders struct {
	mu    sync.Mutex
	ds    *memStore
	lib   *memLibrary
	vars  *memVariables
	lists []store.Folder
	n     int
	// fail makes every read of the lists fail.
	fail bool
	// meanwhile runs before a change of a line holds its list, as another's change between a route's read and its write.
	meanwhile func()
}

var _ store.FolderStore = (*memFolders)(nil)

func newMemFolders(ds *memStore) *memFolders {
	f := &memFolders{ds: ds}
	ds.folders = f
	return f
}

func (m *memFolders) snapshot() []store.Folder {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]store.Folder, 0, len(m.lists))
	for _, l := range m.lists {
		l.Grants = slices.Clone(l.Grants)
		out = append(out, l)
	}
	slices.SortFunc(out, func(a, b store.Folder) int {
		switch {
		case a.Path < b.Path:
			return -1
		case a.Path > b.Path:
			return 1
		}
		return 0
	})
	return out
}

// FolderRules keeps every team's line: the fake knows no one's teams, and the API reads them itself.
func (m *memFolders) FolderRules(_ context.Context, userID string) ([]store.Folder, error) {
	if m.fail {
		return nil, errors.New("the lists cannot be read")
	}
	out := m.snapshot()
	for i := range out {
		out[i].Grants = slices.DeleteFunc(slices.Clone(out[i].Grants), func(g store.FolderGrant) bool {
			return g.Kind == store.GrantUser && g.Principal != userID
		})
	}
	return out, nil
}

func (m *memFolders) Folder(_ context.Context, id string) (store.Folder, error) {
	for _, l := range m.snapshot() {
		if l.ID == id {
			return l, nil
		}
	}
	return store.Folder{}, store.ErrNotFound
}

func (m *memFolders) SharedFolders(_ context.Context, owner string, trashed bool) (map[string]int, error) {
	m.ds.mu.Lock()
	defer m.ds.mu.Unlock()
	out := map[string]int{}
	for id, d := range m.ds.rows {
		if d.Visibility == store.Shared && (owner == "" || d.Owner == owner) && (trashed || !m.ds.gone(id)) {
			out[d.Doc.Metadata.Folder]++
		}
	}
	return out, nil
}

// eachItem runs do on every library item not deleted, under its store's lock.
func (m *memFolders) eachItem(do func(id, owner, visibility, folder string, inFolder *bool)) {
	if m.lib != nil {
		m.lib.mu.Lock()
		for id, p := range m.lib.rows {
			if !m.lib.deleted[id] {
				do(id, p.Owner, p.Visibility, p.Folder, &p.InFolder)
			}
		}
		m.lib.mu.Unlock()
	}
	if m.vars != nil {
		m.vars.mu.Lock()
		for id, v := range m.vars.rows {
			if !m.vars.deleted[id] {
				do(id, v.Owner, v.Visibility, v.Folder, &v.InFolder)
			}
		}
		m.vars.mu.Unlock()
	}
}

func (m *memFolders) LibraryFolders(_ context.Context, owner string) (map[string]int, error) {
	out := map[string]int{}
	m.eachItem(func(_, itemOwner, visibility, folder string, _ *bool) {
		if visibility == store.Shared && (owner == "" || itemOwner == owner) {
			out[folder]++
		}
	})
	return out, nil
}

func (m *memFolders) LibraryLinks(context.Context) ([]store.LibraryLink, error) {
	folders := map[string]string{}
	m.eachItem(func(id, _, visibility, folder string, _ *bool) {
		if visibility == store.Shared {
			folders[id] = folder
		}
	})
	m.ds.mu.Lock()
	defer m.ds.mu.Unlock()
	var out []store.LibraryLink
	for id, d := range m.ds.rows {
		if m.ds.gone(id) {
			continue
		}
		var linked []string
		for _, p := range d.Doc.Spec.Panels {
			if p.Library != nil {
				linked = append(linked, p.Library.ID)
			}
		}
		_, variables := store.LibraryVariableRefs(d.Doc)
		for _, item := range append(linked, variables...) {
			if folder, ok := folders[item]; ok {
				out = append(out, store.LibraryLink{ItemFolder: folder, DashboardID: id, DashboardFolder: d.Doc.Metadata.Folder})
			}
		}
	}
	return out, nil
}

// revalue writes the value of the shared rows whose folders governs picks, "shared" again only with release.
func (m *memFolders) revalue(release bool, governs func(string) bool) {
	lists := m.snapshot()
	m.eachItem(func(_, _, visibility, folder string, inFolder *bool) {
		if visibility == store.Shared && governs(folder) {
			*inFolder = store.Governing(lists, folder).Narrowed() || *inFolder && !release
		}
	})
	m.ds.mu.Lock()
	defer m.ds.mu.Unlock()
	for _, d := range m.ds.rows {
		if folder := d.Doc.Metadata.Folder; d.Visibility == store.Shared && governs(folder) {
			narrowed := store.Governing(lists, folder).Narrowed()
			d.InFolder = narrowed || d.InFolder && !release
		}
	}
}

func (m *memFolders) CreateFolder(_ context.Context, path, by string) (store.Folder, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if slices.ContainsFunc(m.lists, func(l store.Folder) bool { return l.Path == path }) {
		return store.Folder{}, store.ErrFolderExists
	}
	if len(m.lists) >= store.MaxFolders {
		return store.Folder{}, store.ErrFolderLimit
	}
	m.n++
	f := store.Folder{ID: fmt.Sprintf("00000000-0000-4000-8000-f%011d", m.n), Path: path, CreatedBy: by,
		Grants: []store.FolderGrant{{Kind: store.GrantEveryone, Level: store.LevelEdit}}}
	if above := store.Governing(m.lists, path); above != nil {
		f.Grants = slices.Clone(above.Grants)
	}
	m.lists = append(m.lists, f)
	return f, nil
}

// change runs one change of the lines of list id and writes the values of what it governs.
func (m *memFolders) change(id string, check func(store.Folder) error, change func(*store.Folder) error) error {
	if run := m.meanwhile; run != nil {
		m.meanwhile = nil
		run()
	}
	m.mu.Lock()
	i := slices.IndexFunc(m.lists, func(l store.Folder) bool { return l.ID == id })
	if i < 0 {
		m.mu.Unlock()
		return store.ErrNotFound
	}
	held := m.lists[i]
	held.Grants = slices.Clone(held.Grants)
	m.mu.Unlock()
	if check != nil {
		if err := check(held); err != nil {
			return err
		}
	}
	m.mu.Lock()
	err := change(&m.lists[i])
	m.mu.Unlock()
	if err != nil {
		return err
	}
	lists := m.snapshot()
	m.revalue(held.Narrowed(), func(folder string) bool {
		g := store.Governing(lists, folder)
		return g != nil && g.ID == id
	})
	return nil
}

func (m *memFolders) PutFolderGrant(_ context.Context, id string, g store.FolderGrant, check func(store.Folder) error) (was *store.FolderGrant, err error) {
	err = m.change(id, check, func(l *store.Folder) error {
		at := slices.IndexFunc(l.Grants, func(o store.FolderGrant) bool { return o.Kind == g.Kind && o.Principal == g.Principal })
		if g.Was != nil {
			now := ""
			if at >= 0 {
				now = l.Grants[at].Level
			}
			if *g.Was != now {
				return store.ErrLineChanged
			}
			g.Was = nil
		}
		if at >= 0 {
			old := l.Grants[at]
			was, l.Grants[at] = &old, g
			return nil
		}
		if len(l.Grants) >= store.MaxFolderGrants {
			return store.ErrFolderGrantLimit
		}
		l.Grants = append(slices.Clone(l.Grants), g)
		return nil
	})
	return was, err
}

func (m *memFolders) RemoveFolderGrant(_ context.Context, id, kind, principal string, check func(store.Folder) error) (was store.FolderGrant, err error) {
	err = m.change(id, check, func(l *store.Folder) error {
		at := slices.IndexFunc(l.Grants, func(o store.FolderGrant) bool { return o.Kind == kind && o.Principal == principal })
		if at < 0 {
			return store.ErrNotFound
		}
		was = l.Grants[at]
		l.Grants = slices.Delete(slices.Clone(l.Grants), at, at+1)
		return nil
	})
	return was, err
}

func (m *memFolders) DeleteFolder(_ context.Context, id string) (store.Folder, error) {
	before := m.snapshot()
	m.mu.Lock()
	i := slices.IndexFunc(m.lists, func(l store.Folder) bool { return l.ID == id })
	if i < 0 {
		m.mu.Unlock()
		return store.Folder{}, store.ErrNotFound
	}
	gone := m.lists[i]
	m.lists = slices.Delete(m.lists, i, i+1)
	m.mu.Unlock()
	m.revalue(gone.Narrowed(), func(folder string) bool {
		g := store.Governing(before, folder)
		return g != nil && g.ID == id
	})
	return gone, nil
}
