package api

import (
	"context"
	"slices"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

func (m *memAdmin) FreeLibraryName(_ context.Context, variable bool, owner, folder string, names []string) (string, error) {
	var taken []string
	if variable {
		m.vars.mu.Lock()
		defer m.vars.mu.Unlock()
		for id, v := range m.vars.rows {
			if !m.vars.deleted[id] && v.Owner == owner && v.Folder == folder && slices.Contains(names, v.Name) {
				taken = append(taken, v.Name)
			}
		}
	} else {
		m.lib.mu.Lock()
		defer m.lib.mu.Unlock()
		for id, l := range m.lib.rows {
			if !m.lib.deleted[id] && l.Owner == owner && l.Folder == folder && slices.Contains(names, l.Name) {
				taken = append(taken, l.Name)
			}
		}
	}
	return store.FirstFree(names, taken), nil
}

func (m *memAdmin) TransferLibrary(_ context.Context, variable bool, id, owner, name string, check store.Check) error {
	var held store.Held
	var put func()
	if variable {
		m.vars.mu.Lock()
		defer m.vars.mu.Unlock()
		v, ok := m.vars.rows[id]
		if !ok || m.vars.deleted[id] {
			return store.ErrNotFound
		}
		held = store.Held{Owner: v.Owner, Visibility: v.Visibility, Cluster: v.Cluster, Folder: v.Folder, Name: v.Name, Version: v.Version, UID: v.UID, EditAccess: v.EditAccess, InFolder: v.InFolder, Teams: []store.TeamRef{}, Lists: []store.Folder{}}
		put = func() {
			if v.Name != name {
				v.Version++
			}
			v.Owner, v.Name = owner, name
		}
	} else {
		m.lib.mu.Lock()
		defer m.lib.mu.Unlock()
		l, ok := m.lib.rows[id]
		if !ok || m.lib.deleted[id] {
			return store.ErrNotFound
		}
		held = store.Held{Owner: l.Owner, Visibility: l.Visibility, Cluster: l.Cluster, Folder: l.Folder, Name: l.Name, Version: l.Version, UID: l.UID, EditAccess: l.EditAccess, InFolder: l.InFolder, Teams: []store.TeamRef{}, Lists: []store.Folder{}}
		put = func() {
			if l.Name != name {
				l.Version++
			}
			l.Owner, l.Name = owner, name
		}
	}
	if check != nil {
		if err := check(held); err != nil {
			return err
		}
	}
	put()
	return nil
}
