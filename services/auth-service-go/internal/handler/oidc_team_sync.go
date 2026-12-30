package handler

import (
	"context"
	"log/slog"
	"net/http"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
)

// Teams from sign-in groups (docs/oidc.md, "Teams from groups"). teamNameOf is the one place that says which group is a
// team and what its name is; everything else (the sign-in, the Google and Graph reads, the admin preview) asks it, so
// a change of the rule is a change here.

// teamNameOf: whether the group is a team, and the team's name. Off, nothing is. A group of the cluster grants never
// is, nor one of the addon prefix (a group of the addon mapping can be). With a prefix or a mapping set, a group named
// in the mapping (its value is the name) or starting with the prefix (the rest is the name) is. With neither, every group
// is, named by its value, except one of the role mapping.
func teamNameOf(o config.OIDCConfig, group string) (string, bool) {
	t := o.TeamSync
	if !t.Enabled || group == "" {
		return "", false
	}
	if o.ClusterGroupPrefix != "" && strings.HasPrefix(group, o.ClusterGroupPrefix) {
		return "", false
	}
	if o.ClusterAddonGroupPrefix != "" && strings.HasPrefix(group, o.ClusterAddonGroupPrefix) {
		return "", false
	}
	if _, ok := o.ClusterGroupMapping[group]; ok {
		return "", false
	}
	name := ""
	switch {
	case t.Prefix == "" && len(t.Mapping) == 0:
		if _, ok := o.RoleMapping[group]; ok {
			return "", false
		}
		name = group
	default:
		if n, ok := t.Mapping[group]; ok {
			name = n
		} else if t.Prefix != "" && strings.HasPrefix(group, t.Prefix) {
			name = group[len(t.Prefix):]
		}
	}
	name = strings.TrimSpace(name)
	return name, name != ""
}

// teamsOf lists the teams of a person's groups, by name. tooMany says more groups are teams than
// TeamSync.MaxGroups; the list is then empty and the caller skips the sync. A name past nameMax and a name two groups
// share (the later by group value is left out) are not listed; skipped counts them.
func teamsOf(o config.OIDCConfig, groups []string) (teams []repository.SyncTeam, tooMany bool) {
	teams, tooMany, _ = teamsOfCounting(o, groups)
	return teams, tooMany
}

func teamsOfCounting(o config.OIDCConfig, groups []string) (teams []repository.SyncTeam, tooMany bool, skipped int) {
	all, skipped := teamCandidates(o, groups)
	if len(all) > o.TeamSync.MaxGroups {
		return nil, true, skipped
	}
	sort.Slice(all, func(i, j int) bool {
		if all[i].Name != all[j].Name {
			return all[i].Name < all[j].Name
		}
		return all[i].ExternalID < all[j].ExternalID
	})
	names := map[string]bool{}
	for _, t := range all {
		if names[t.Name] {
			skipped++
			continue
		}
		names[t.Name] = true
		teams = append(teams, t)
	}
	return teams, false, skipped
}

// teamCandidates is every group of the list that is a team with a name of at most nameMax characters, once each.
func teamCandidates(o config.OIDCConfig, groups []string) (all []repository.SyncTeam, skipped int) {
	seen := map[string]bool{}
	for _, g := range groups {
		if seen[g] {
			continue
		}
		seen[g] = true
		name, ok := teamNameOf(o, g)
		if !ok {
			continue
		}
		if utf8.RuneCountInString(name) > nameMax {
			skipped++
			continue
		}
		all = append(all, repository.SyncTeam{ExternalID: g, Name: name})
	}
	return all, skipped
}

func externalIDs(teams []repository.SyncTeam) []string {
	out := make([]string, 0, len(teams))
	for _, t := range teams {
		out = append(out, t.ExternalID)
	}
	return out
}

// auditTeamsMax bounds the team names one audit row lists; the counts beside them give the rest.
const auditTeamsMax = 20

func auditTeamNames(names []string) []string {
	if len(names) > auditTeamsMax {
		return names[:auditTeamsMax]
	}
	if names == nil {
		return []string{}
	}
	return names
}

func teamNames(teams []repository.SyncTeam) []string {
	out := []string{}
	for _, t := range teams {
		out = append(out, t.Name)
	}
	return out
}

// teamSyncStore is the repository's SyncUserTeams; a fake in tests.
type teamSyncStore interface {
	SyncUserTeams(ctx context.Context, userID string, teams []repository.SyncTeam) (repository.TeamSyncResult, error)
	PruneUserTeams(ctx context.Context, userID string, keep []string) (repository.TeamSyncResult, error)
}

// syncTeams makes the person's teams what this sign-in's groups say. It never fails the sign-in: an error leaves the
// teams as they were (one transaction) and is told by a failure row and a log line. Without the groups (the claim is
// missing, or a Google lookup failed) nothing changes, and with the sync off nothing is written.
func (h *AuthHandler) syncTeams(r *http.Request, user *model.User, claims oidcClaims) {
	o := h.cfg.OIDC
	if !o.TeamSync.Enabled || !claims.HasGroups || h.teams == nil {
		return
	}
	teams, tooMany, skipped := teamsOfCounting(o, append(append([]string{}, claims.Groups...), claims.TeamGroups...))
	if tooMany {
		// No team is made and no membership added, but a membership the provider no longer sends is removed, so that
		// a person who left a group does not stay a member of its team.
		all, _ := teamCandidates(o, append(append([]string{}, claims.Groups...), claims.TeamGroups...))
		after := map[string]any{"via": "oidc", "over_max_groups": true, "max_groups": o.TeamSync.MaxGroups}
		res, err := h.teams.PruneUserTeams(r.Context(), user.ID, externalIDs(all))
		if err != nil {
			slog.Warn("team sync over maxGroups: removing left groups failed", "email", user.Email, "error", err)
			after["prune_failed"] = true
		} else {
			after["removed"] = res.Removed
			after["removed_teams"] = auditTeamNames(res.RemovedTeams)
		}
		slog.Warn("team sync over maxGroups: no team made, no membership added", "email", user.Email, "max", o.TeamSync.MaxGroups)
		h.writeAuditFailure(r, "user.team.sync", &user.ID, &user.Email, &user.ID, &user.Email, "more groups are teams than teamSync.maxGroups", jsonRaw(after))
		return
	}
	res, err := h.teams.SyncUserTeams(r.Context(), user.ID, teams)
	if err != nil {
		slog.Warn("team sync failed; the teams stay as they were", "email", user.Email, "error", err)
		h.writeAuditFailure(r, "user.team.sync", &user.ID, &user.Email, &user.ID, &user.Email, truncate(err.Error(), 200), nil)
		return
	}
	skipped += res.Skipped
	// a row is a login that changed teams (docs/audit-log-plan.md): names skipped on every login change nothing
	if res.Added+res.Removed+res.Created+res.Renamed == 0 {
		if skipped > 0 {
			slog.Info("team sync skipped some groups; the teams are unchanged", "skipped", skipped)
		}
		return
	}
	h.writeAuditLog(r, "user.team.sync", &user.ID, &user.Email, &user.ID, &user.Email, nil, jsonRaw(map[string]any{
		"via": "oidc", "added": res.Added, "removed": res.Removed, "created": res.Created, "renamed": res.Renamed, "skipped": skipped,
		"added_teams": auditTeamNames(res.AddedTeams), "removed_teams": auditTeamNames(res.RemovedTeams),
	}))
}
