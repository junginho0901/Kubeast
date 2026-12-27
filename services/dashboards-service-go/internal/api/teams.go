package api

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// Team sharing: a dashboard of visibility "team" is read and written by its owner and by the people of the teams it
// names (organizations.id), on the same cluster permissions as a shared one. A person's teams are read from the core
// (store.TeamStore), once for a request and only when a row asks for them. Any doubt is a refusal: teams that cannot be
// read are no teams, and a dashboard shared with teams none of which a person is in is the owner's alone.

type teamMemoKey struct{}

// teamMemo is the caller's teams, read at most once in a request.
type teamMemo struct {
	once   sync.Once
	teams  []int
	failed bool
}

// withTeamMemo gives a request room to remember the caller's teams.
func withTeamMemo(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), teamMemoKey{}, &teamMemo{})))
	})
}

// teamsUnread says whether this request asked for the caller's teams and could not read them.
func teamsUnread(ctx context.Context) bool {
	m, ok := ctx.Value(teamMemoKey{}).(*teamMemo)
	return ok && m.failed
}

// viewerTeams is the IDs of the teams of p, none for a person with none, for a person not there and for a read that
// failed.
func (a *API) viewerTeams(ctx context.Context, p auth.TokenPayload) []int {
	if a.Teams == nil || p.UserID == "" {
		return nil
	}
	read := func() ([]int, bool) {
		teams, err := a.Teams.UserTeams(ctx, p.UserID)
		if err != nil {
			slog.Warn("a person's teams could not be read; team dashboards stay unseen", "error", err)
			return nil, true
		}
		return teams, false
	}
	m, ok := ctx.Value(teamMemoKey{}).(*teamMemo)
	if !ok {
		teams, _ := read()
		return teams
	}
	m.once.Do(func() { m.teams, m.failed = read() })
	return m.teams
}

// seen says whether p sees a dashboard row by its visibility: its owner, anyone of a shared one, a person of a team a
// team one names.
func (a *API) seen(ctx context.Context, p auth.TokenPayload, owner, visibility string, teams []store.TeamRef) bool {
	switch {
	case owner == p.UserID, visibility == store.Shared:
		return true
	case visibility == store.Team && a.Teams != nil:
		mine := a.viewerTeams(ctx, p)
		return slices.ContainsFunc(teams, func(t store.TeamRef) bool { return slices.Contains(mine, t.ID) })
	}
	return false
}

// teamIDs is what a request names as teams, without repeats, in ID order.
func teamIDs(in []int) []int {
	out := slices.Clone(in)
	slices.Sort(out)
	return slices.Compact(out)
}

func sameTeams(a, b []int) bool {
	return slices.Equal(teamIDs(a), teamIDs(b))
}

// teamNamesOf is the names of teams, for an audit row.
func teamNamesOf(teams []store.TeamRef) []string {
	out := make([]string, 0, len(teams))
	for _, t := range teams {
		out = append(out, t.Name)
	}
	return out
}

// teamProblems checks the teams of a save whose visibility is team: at least one, not more than the limit, each one of
// the teams the core offers. Any other visibility takes none.
func (a *API) teamProblems(ctx context.Context, visibility string, teams []int) []model.Problem {
	if visibility != store.Team {
		if len(teams) > 0 {
			return []model.Problem{{Path: "teams", Message: `only a dashboard of visibility "team" names teams`}}
		}
		return nil
	}
	if a.Teams == nil {
		return []model.Problem{{Path: "visibility", Message: `"team" is not available: no teams are set up`}}
	}
	teams = teamIDs(teams)
	switch {
	case len(teams) == 0:
		return []model.Problem{{Path: "teams", Message: "name at least one team"}}
	case len(teams) > store.MaxTeamsPerDashboard:
		return []model.Problem{{Path: "teams", Message: "name at most 20 teams"}}
	}
	known, err := a.Teams.TeamsOffered(ctx, teams)
	if err != nil {
		return []model.Problem{{Path: "teams", Message: "the teams could not be read: try again"}}
	}
	var problems []model.Problem
	for _, t := range teams {
		if !slices.Contains(known, t) {
			problems = append(problems, model.Problem{Path: "teams", Message: fmt.Sprintf("no such team: %d", t)})
		}
	}
	return problems
}

// The size of GET /teams's list: its default and its largest, and the longest a search is.
const (
	teamChoicesDefault = 50
	teamChoicesMax     = 200
	teamSearchMax      = 100
)

// searchText is a search the way the teams list reads it: spaces trimmed, and at most teamSearchMax characters (not
// bytes, so a name in Korean is never cut inside a letter). textQueryValues has refused what is no UTF-8.
func searchText(q string) string {
	q = strings.TrimSpace(q)
	if utf8.RuneCountInString(q) > teamSearchMax {
		q = string([]rune(q)[:teamSearchMax])
	}
	return q
}

// teamsList is GET /teams: the teams a dashboard may be shared with, for those who write a dashboard on some cluster
// (the editor's choice is theirs; q searches the names, limit caps the list at 200, the caller's own teams come first,
// and more says there are others), and the IDs of the caller's own, for every reader. An installation with no teams
// answers an empty list, and the editor offers no "team".
func (a *API) teamsList(w http.ResponseWriter, r *http.Request) {
	if a.Teams == nil {
		http.NotFound(w, r)
		return
	}
	p, _ := auth.FromContext(r.Context())
	canWrite := holdsAnywhere(p, PermWrite)
	if !holdsAnywhere(p, PermRead) && !canWrite {
		writeError(w, http.StatusForbidden, "You do not hold "+PermRead+" on any cluster")
		return
	}
	teams := []store.TeamRef{}
	more := false
	if canWrite {
		limit := teamChoicesDefault
		if v, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && v > 0 {
			limit = min(v, teamChoicesMax)
		}
		search := searchText(r.URL.Query().Get("q"))
		choices, err := a.Teams.TeamChoices(r.Context(), p.UserID, search, limit+1)
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, "the teams could not be read")
			return
		}
		if more = len(choices) > limit; more {
			choices = choices[:limit]
		}
		teams = choices
	}
	mine := a.viewerTeams(r.Context(), p)
	if mine == nil {
		mine = []int{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"teams": teams, "more": more, "mine": mine})
}
