package api

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// memTeams is the TeamStore in memory, as the API reads it: the Postgres one is held to the same answers by
// internal/store's tests. The team of each person is the memStore's userTeam; names is the teams there are.
type memTeams struct {
	ds   *memStore
	have []store.TeamRef
	// reads counts the reads of a person's teams; fail makes them fail.
	reads int
	fail  bool
	// searches is every search TeamChoices was given
	searches []string
}

func (m *memTeams) UserTeams(_ context.Context, userID string) ([]int, error) {
	m.reads++
	if m.fail {
		return nil, errors.New("the core is down")
	}
	// no ds.mu: a write's check asks this while memStore holds it, as the store's asks on another connection. A test
	// sets userTeam between requests only.
	return append([]int{}, m.ds.userTeam[userID]...), nil
}

func (m *memTeams) TeamChoices(_ context.Context, userID, search string, limit int) ([]store.TeamRef, error) {
	m.ds.mu.Lock()
	mine := m.ds.userTeam[userID]
	m.searches = append(m.searches, search)
	m.ds.mu.Unlock()
	var out []store.TeamRef
	for _, pass := range []bool{true, false} {
		for _, t := range m.have {
			if slices.Contains(mine, t.ID) == pass && strings.Contains(strings.ToLower(t.Name), strings.ToLower(search)) {
				out = append(out, t)
			}
		}
	}
	return out[:min(limit, len(out))], nil
}

func (m *memTeams) TeamsOffered(_ context.Context, ids []int) ([]int, error) {
	out := []int{}
	for _, t := range m.have {
		if slices.Contains(ids, t.ID) {
			out = append(out, t.ID)
		}
	}
	return out, nil
}

func (m *memTeams) SetTeams(_ context.Context, id string, teams []int) error {
	m.ds.mu.Lock()
	defer m.ds.mu.Unlock()
	d, ok := m.ds.rows[id]
	if !ok || m.ds.deleted[id] {
		return store.ErrNotFound
	}
	d.Teams = teamsNamed(teams)
	return nil
}

func withPayload(r *http.Request, p auth.TokenPayload) context.Context {
	return context.WithValue(r.Context(), auth.TokenPayloadContextKey(), p)
}
