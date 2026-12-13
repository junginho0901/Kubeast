package repository

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

// MaxSyncedTeams bounds the teams a sign-in group sync keeps (organizations of type oidc_team): past it no new team is
// made, so a provider with a very large directory cannot fill the table.
const MaxSyncedTeams = 1000

// SyncTeam is a group the sign-in brings that is a team: ExternalID is the group's value, Name the team's name.
type SyncTeam struct {
	ExternalID string
	Name       string
}

// TeamSyncResult counts what one sync changed, for the audit row: teams made, teams renamed, memberships added and
// removed, and wanted teams left out (a name another team holds, or past MaxSyncedTeams).
type TeamSyncResult struct {
	Created, Renamed, Added, Removed, Skipped int
}

// SyncUserTeams makes the user's synced teams exactly teams, in one transaction (a failure changes nothing). A team
// is found by its external id and made when missing; one whose name changed in the mapping is renamed (its id, so its
// shares, stay). Only the user's oidc memberships are touched: auth_users.team, which an admin sets, is not read.
func (r *Repository) SyncUserTeams(ctx context.Context, userID string, teams []SyncTeam) (TeamSyncResult, error) {
	var res TeamSyncResult
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return res, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	ids := make([]int, 0, len(teams))
	if len(teams) > 0 {
		ext := make([]string, len(teams))
		for i, t := range teams {
			ext[i] = t.ExternalID
		}
		type row struct {
			id   int
			name string
		}
		known := map[string]row{}
		rows, err := tx.Query(ctx, `SELECT external_id, id, name FROM organizations WHERE type = 'oidc_team' AND external_id = ANY($1)`, ext)
		if err != nil {
			return res, err
		}
		for rows.Next() {
			var e string
			var x row
			if err := rows.Scan(&e, &x.id, &x.name); err != nil {
				rows.Close()
				return res, err
			}
			known[e] = x
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return res, err
		}
		var total int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM organizations WHERE type = 'oidc_team'`).Scan(&total); err != nil {
			return res, err
		}
		for _, t := range teams {
			if x, ok := known[t.ExternalID]; ok {
				if x.name != t.Name {
					tag, err := tx.Exec(ctx, `UPDATE organizations SET name = $1 WHERE id = $2
						AND NOT EXISTS (SELECT 1 FROM organizations o WHERE o.type = 'oidc_team' AND o.name = $1 AND o.id <> $2)`, t.Name, x.id)
					if err != nil {
						return res, err
					}
					if tag.RowsAffected() == 1 {
						res.Renamed++
					} else {
						res.Skipped++
					}
				}
				ids = append(ids, x.id)
				continue
			}
			if total >= MaxSyncedTeams {
				res.Skipped++
				continue
			}
			// Another sign-in making the same team waits on the unique index and then finds it made; a name another
			// group already holds makes no row either, and the team is left out.
			var id int
			err := tx.QueryRow(ctx, `INSERT INTO organizations (type, name, external_id) VALUES ('oidc_team', $1, $2)
				ON CONFLICT DO NOTHING RETURNING id`, t.Name, t.ExternalID).Scan(&id)
			if err == pgx.ErrNoRows {
				err = tx.QueryRow(ctx, `SELECT id FROM organizations WHERE type = 'oidc_team' AND external_id = $1`, t.ExternalID).Scan(&id)
				if err == pgx.ErrNoRows {
					res.Skipped++
					continue
				}
			} else if err == nil {
				res.Created++
				total++
			}
			if err != nil {
				return res, err
			}
			ids = append(ids, id)
		}
	}

	tag, err := tx.Exec(ctx, `DELETE FROM auth_user_teams WHERE user_id = $1 AND source = 'oidc' AND team_id <> ALL($2::int[])`, userID, ids)
	if err != nil {
		return res, err
	}
	res.Removed = int(tag.RowsAffected())
	if len(ids) > 0 {
		var added int
		err := tx.QueryRow(ctx, `WITH w AS (
				INSERT INTO auth_user_teams (user_id, team_id, source) SELECT $1, unnest($2::int[]), 'oidc'
				ON CONFLICT (user_id, team_id) DO UPDATE SET synced_at = NOW() RETURNING (xmax = 0) AS inserted)
			SELECT count(*) FILTER (WHERE inserted) FROM w`, userID, ids).Scan(&added)
		if err != nil {
			return res, err
		}
		res.Added = added
	}
	return res, tx.Commit(ctx)
}

// AdminOrganization is a row of the admin Teams list: a team made by hand (type team) or one a sign-in group made
// (oidc_team, with its group's value in ExternalID, shown to admins only).
type AdminOrganization struct {
	ID           int        `json:"id"`
	Type         string     `json:"type"`
	Name         string     `json:"name"`
	ExternalID   *string    `json:"external_id,omitempty"`
	Members      int        `json:"members"`
	LastSyncedAt *time.Time `json:"last_synced_at,omitempty"`
	CreatedAt    time.Time  `json:"created_at"`
}

// ListOrganizationsAdmin lists every team with its member count, by hand or synced; the synced ones only when
// withSynced (the sync is on).
func (r *Repository) ListOrganizationsAdmin(ctx context.Context, withSynced bool) ([]AdminOrganization, error) {
	rows, err := r.pool.Query(ctx, `
		SELECT o.id, o.type, o.name, o.external_id, o.created_at,
		       CASE WHEN o.type = 'team' THEN (SELECT count(*) FROM auth_users u WHERE u.team = o.name)
		            ELSE (SELECT count(*) FROM auth_user_teams t WHERE t.team_id = o.id) END,
		       (SELECT max(t.synced_at) FROM auth_user_teams t WHERE t.team_id = o.id)
		FROM organizations o WHERE o.type = 'team' OR (o.type = 'oidc_team' AND $1)
		ORDER BY o.type, o.name`, withSynced)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AdminOrganization{}
	for rows.Next() {
		var o AdminOrganization
		if err := rows.Scan(&o.ID, &o.Type, &o.Name, &o.ExternalID, &o.CreatedAt, &o.Members, &o.LastSyncedAt); err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

// GetOrganization reads a team of any type; nil when there is none.
func (r *Repository) GetOrganization(ctx context.Context, id int) (*AdminOrganization, error) {
	var o AdminOrganization
	err := r.pool.QueryRow(ctx, `SELECT id, type, name, external_id, created_at FROM organizations WHERE id = $1`, id).
		Scan(&o.ID, &o.Type, &o.Name, &o.ExternalID, &o.CreatedAt)
	if err == pgx.ErrNoRows {
		return nil, nil
	}
	return &o, err
}

// TeamMember is a person of a team, for the admin Teams screen.
type TeamMember struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Email string `json:"email"`
}

// TeamMembersMax bounds the members listed of one team.
const TeamMembersMax = 500

// ListTeamMembers lists up to TeamMembersMax people of a team: those whose team an admin set to its name, or those a
// sign-in put in it.
func (r *Repository) ListTeamMembers(ctx context.Context, o AdminOrganization) ([]TeamMember, error) {
	q := `SELECT u.id, u.name, u.email FROM auth_users u WHERE u.team = $1 ORDER BY u.email LIMIT $2`
	var arg any = o.Name
	if o.Type == "oidc_team" {
		q = `SELECT u.id, u.name, u.email FROM auth_user_teams t JOIN auth_users u ON u.id = t.user_id WHERE t.team_id = $1 ORDER BY u.email LIMIT $2`
		arg = o.ID
	}
	rows, err := r.pool.Query(ctx, q, arg, TeamMembersMax)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TeamMember{}
	for rows.Next() {
		var m TeamMember
		if err := rows.Scan(&m.ID, &m.Name, &m.Email); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}
