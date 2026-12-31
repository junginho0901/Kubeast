package api

import (
	"context"
	"slices"
	"sort"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

// memAdmin is the AdminStore over memStore's rows, as the Postgres one is held to the same answers by internal/store's
// tests.
type memAdmin struct {
	ds     *memStore
	people *memGrants // an owner it does not hold is a deleted account
	// set by a test that gives library items another owner
	lib  *memLibrary
	vars *memVariables
}

func newMemAdmin(ds *memStore, people *memGrants) *memAdmin { return &memAdmin{ds: ds, people: people} }

// recent is the Postgres column of the rows the owner is told of.
func recent(grants []store.Grant) []store.Grant {
	var out []store.Grant
	after := time.Now().AddDate(0, 0, -store.RecentDays)
	for _, g := range grants {
		if g.Origin != store.OriginShare && g.CreatedAt.After(after) {
			out = append(out, g)
		}
	}
	return out
}

func (m *memAdmin) Managed(_ context.Context, q store.ManagedQuery) ([]store.Managed, string, error) {
	m.ds.mu.Lock()
	defer m.ds.mu.Unlock()
	var found []store.Managed
	for id, d := range m.ds.rows {
		md := d.Doc.Metadata
		person, there := m.people.people[d.Owner]
		if m.ds.gone(id) || !q.Clusters.Has(md.Scope.Cluster) || q.Owner != "" && d.Owner != q.Owner || q.OwnerDeleted && there {
			continue
		}
		found = append(found, store.Managed{ID: id, Name: md.Name, Title: md.Title, Folder: md.Folder, Cluster: md.Scope.Cluster,
			Visibility: d.Visibility, Owner: d.Owner, OwnerName: person.Name, OwnerDeleted: !there, UpdatedAt: d.UpdatedAt})
	}
	sort.Slice(found, func(i, j int) bool { return found[i].ID < found[j].ID })
	if q.After != "" {
		i := slices.IndexFunc(found, func(f store.Managed) bool { return f.ID == q.After })
		if i < 0 {
			return nil, "", store.ErrBadCursor
		}
		found = found[i+1:]
	}
	if len(found) > q.Limit {
		return found[:q.Limit], found[q.Limit-1].ID, nil
	}
	return found, "", nil
}

func (m *memAdmin) AdminAccessOpen(_ context.Context, id, user string, until time.Time, check store.Check) error {
	m.ds.mu.Lock()
	defer m.ds.mu.Unlock()
	d, err := m.ds.held(id, check)
	if err != nil {
		return err
	}
	next := slices.DeleteFunc(slices.Clone(d.Grants), func(g store.Grant) bool {
		return g.Kind == store.GrantUser && g.Principal == user && g.Origin == store.OriginAdmin
	})
	d.Grants = append(next, store.Grant{Kind: store.GrantUser, Principal: user, Origin: store.OriginAdmin, Level: "edit",
		ExpiresAt: &until, CreatedBy: user, CreatedAt: time.Now()})
	return nil
}

func (m *memAdmin) AdminAccessEnd(_ context.Context, id, user string) error {
	m.ds.mu.Lock()
	defer m.ds.mu.Unlock()
	d, ok := m.ds.rows[id]
	if !ok {
		return store.ErrNotFound
	}
	now := time.Now()
	next := slices.Clone(d.Grants)
	for i, g := range next {
		if g.Principal == user && g.Origin == store.OriginAdmin && g.Live(now) {
			next[i].ExpiresAt = &now
			d.Grants = next
			return nil
		}
	}
	return store.ErrNotFound
}

func (m *memAdmin) FreeName(_ context.Context, owner, folder string, names []string) (string, error) {
	m.ds.mu.Lock()
	defer m.ds.mu.Unlock()
	var taken []string
	for id, d := range m.ds.rows {
		if !m.ds.deleted[id] && d.Owner == owner && d.Doc.Metadata.Folder == folder {
			taken = append(taken, d.Doc.Metadata.Name)
		}
	}
	return store.FirstFree(names, taken), nil
}

func (m *memAdmin) TransferOwner(_ context.Context, id string, t store.OwnerTransfer, _ store.Retention, check store.Check) (store.Dashboard, error) {
	m.ds.mu.Lock()
	defer m.ds.mu.Unlock()
	d, err := m.ds.held(id, check)
	if err != nil {
		return store.Dashboard{}, err
	}
	doc := d.Doc
	if t.Doc != nil {
		doc = *t.Doc
	}
	doc.Metadata.Name = t.Name
	if m.ds.taken(id, t.NewOwner, doc) {
		return store.Dashboard{}, store.ErrNameTaken
	}
	old := d.Owner
	next := slices.DeleteFunc(slices.Clone(d.Grants), func(g store.Grant) bool {
		return g.Kind == store.GrantUser && (g.Principal == t.NewOwner && g.Origin != store.OriginAdmin || g.Principal == old && g.Origin == store.OriginTransfer)
	})
	d.Grants = append(next, store.Grant{Kind: store.GrantUser, Principal: old, Origin: store.OriginTransfer, Level: "edit", CreatedBy: t.By, CreatedAt: time.Now()})
	if t.Doc != nil || t.Name != d.Doc.Metadata.Name {
		doc.Metadata.Version = d.Doc.Metadata.Version + 1
		d.Doc = doc
		m.ds.versions[id][doc.Metadata.Version] = doc
	}
	d.Owner = t.NewOwner
	out := *d
	out.Recent = recent(d.Grants)
	return out, nil
}
