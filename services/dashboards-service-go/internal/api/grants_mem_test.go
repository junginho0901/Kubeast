package api

import (
	"context"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

// memGrants is the GrantStore over memStore's rows, as the Postgres one is held to the same answers by internal/store's
// tests.
type memGrants struct {
	// peopleFail, set, is what a read of names answers
	peopleFail error
	ds         *memStore
	vars       *memVariables // nil: no library variables
	people     map[string]store.Person
}

func newMemGrants(ds *memStore, vars *memVariables) *memGrants {
	g := &memGrants{ds: ds, vars: vars, people: map[string]store.Person{}}
	for _, p := range []string{writer.UserID, otherWriter.UserID, reader.UserID, admin.UserID, limited.UserID, elsewhere.UserID, "u-cadmin",
		infraOne.UserID, infraTwo.UserID, dataOne.UserID, noTeam.UserID} {
		g.people[p] = store.Person{ID: p, Name: "name of " + p, Email: p + "@example.com"}
	}
	return g
}

// given is the Postgres list's grant clause; level "" is any.
func (s *memStore) given(d store.Dashboard, viewer string, byTeam bool, manage store.Clusters, level string) bool {
	return slices.ContainsFunc(d.Grants, func(g store.Grant) bool {
		to := g.Kind == store.GrantUser && g.Principal == viewer ||
			byTeam && g.Kind == store.GrantTeam && slices.ContainsFunc(s.userTeam[viewer], func(id int) bool { return strconv.Itoa(id) == g.Principal })
		return to && g.Live(time.Now()) && (level == "" || g.Level == level) && (g.Origin != store.OriginAdmin || manage.Has(d.Doc.Metadata.Scope.Cluster))
	})
}

func (m *memGrants) GrantList(_ context.Context, id string) ([]store.Grant, error) {
	m.ds.mu.Lock()
	defer m.ds.mu.Unlock()
	out := []store.Grant{}
	if d, ok := m.ds.rows[id]; ok {
		for _, g := range d.Grants {
			if g.Kind == store.GrantUser {
				g.Name, g.Email = m.people[g.Principal].Name, m.people[g.Principal].Email
			}
			out = append(out, g)
		}
	}
	return out, nil
}

// private is the names of the private library variables dashboard id uses.
func (m *memGrants) private(id string) []string {
	if m.vars == nil {
		return nil
	}
	var out []string
	for varID, v := range m.vars.rows {
		if !m.vars.deleted[varID] && v.Visibility != store.Shared &&
			slices.ContainsFunc(m.vars.uses[varID], func(u store.LibraryVariableUse) bool { return u.DashboardID == id }) {
			out = append(out, v.Name)
		}
	}
	sort.Strings(out)
	return out
}

func (m *memGrants) GrantPut(_ context.Context, id string, g store.Grant, check store.Check) (*store.Grant, error) {
	m.ds.mu.Lock()
	defer m.ds.mu.Unlock()
	d, err := m.ds.held(id, check)
	if err != nil {
		return nil, err
	}
	if g.Was != nil {
		now := ""
		for _, l := range d.Grants {
			if l.Kind == g.Kind && l.Principal == g.Principal && l.Origin == g.Origin && l.Live(time.Now()) {
				now = l.Level
			}
		}
		if *g.Was != now {
			return nil, store.ErrLineChanged
		}
		g.Was = nil
	}
	if names := m.private(id); len(names) > 0 && !store.GivenAlready(d.Grants, g.Kind, g.Principal) {
		return nil, &store.PrivateVariables{Names: names}
	}
	g.CreatedAt = time.Unix(1, 0)
	// a row's slice is replaced, never written into: what was read before keeps what it read
	next := slices.Clone(d.Grants)
	for i, was := range next {
		if was.Kind == g.Kind && was.Principal == g.Principal && was.Origin == g.Origin {
			next[i] = g
			d.Grants = next
			return &was, nil
		}
	}
	if len(next) >= store.MaxGrantsPerDashboard {
		return nil, store.ErrGrantLimit
	}
	d.Grants = append(next, g)
	return nil, nil
}

func (m *memGrants) GrantRemove(_ context.Context, id, kind, principal string, check store.Check) (store.Grant, error) {
	m.ds.mu.Lock()
	defer m.ds.mu.Unlock()
	d, err := m.ds.held(id, check)
	if err != nil {
		return store.Grant{}, err
	}
	var next []store.Grant
	var gone, kept *store.Grant
	for _, g := range d.Grants {
		if g.Kind != kind || g.Principal != principal || g.Origin == store.OriginAdmin {
			if g.Kind == kind && g.Principal == principal {
				kept = &g
			}
			next = append(next, g)
			continue
		}
		if gone == nil || g.Origin == store.OriginShare {
			gone = &g
		}
		if g.Origin == store.OriginTransfer {
			now := time.Now()
			g.ExpiresAt = &now
			next = append(next, g)
		}
	}
	switch {
	case gone != nil:
		d.Grants = next
		return *gone, nil
	case kept != nil:
		return store.Grant{}, store.ErrGrantAdmin
	}
	return store.Grant{}, store.ErrNotFound
}

func (m *memGrants) People(_ context.Context, ids []string) (map[string]store.Person, error) {
	if m.peopleFail != nil {
		return nil, m.peopleFail
	}
	out := map[string]store.Person{}
	for _, id := range ids {
		if p, ok := m.people[id]; ok {
			out[id] = p
		}
	}
	return out, nil
}

func (m *memGrants) PeopleSearch(_ context.Context, q string, limit int) ([]store.Person, error) {
	q = strings.ToLower(q)
	out := []store.Person{}
	for _, p := range m.people {
		if strings.Contains(strings.ToLower(p.Name), q) || strings.Contains(strings.ToLower(p.Email), q) {
			out = append(out, p)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out[:min(limit, len(out))], nil
}
