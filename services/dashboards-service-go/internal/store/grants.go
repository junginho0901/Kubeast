package store

// One dashboard given to a person or a team (migration 00076, dash_dashboard_grants). The rows are read with the
// dashboard's own, like its teams; what they open is the API's rule (api/access.go).

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Whom a grant names, what made it and what it gives.
const (
	GrantUser = "user"
	GrantTeam = "team"

	// OriginShare is a person's own giving; OriginTransfer is what a former owner keeps; OriginAdmin is the access an
	// administrator took for a while.
	OriginShare    = "share"
	OriginTransfer = "transfer"
	OriginAdmin    = "admin"

	LevelView = "view"
	LevelEdit = "edit"
)

// MaxGrantsPerDashboard is the most rows a dashboard holds.
const MaxGrantsPerDashboard = 50

var (
	// ErrGrantLimit: the dashboard holds MaxGrantsPerDashboard rows.
	ErrGrantLimit = errors.New("the dashboard is given to as many as it may be")
	// ErrLineChanged: the line a write replaces is not the one its writer saw.
	ErrLineChanged = errors.New("the line is not the one that was seen")
	// ErrGrantAdmin: the row is an administrator's own access, which is not taken away as a given one.
	ErrGrantAdmin = errors.New("an administrator's access is not removed as a grant")
)

// PrivateVariables is a grant refused because the dashboard uses private library variables, which only its owner reads.
type PrivateVariables struct{ Names []string }

func (e *PrivateVariables) Error() string {
	return "the dashboard uses private library variables: " + strings.Join(e.Names, ", ")
}

// Grant is one row. Principal is a person's id or a team's (as text). Name and Email are filled by GrantList alone, ""
// for one who is no longer there.
type Grant struct {
	Kind      string     `json:"kind"`
	Principal string     `json:"principal"`
	Origin    string     `json:"origin"`
	Level     string     `json:"level"`
	ExpiresAt *time.Time `json:"expires_at"`
	CreatedBy string     `json:"created_by"`
	CreatedAt time.Time  `json:"created_at"`
	Name      string     `json:"-"`
	Email     string     `json:"-"`
	// Was, on a row to write, is the level its writer saw, "" for no line: another level there now is ErrLineChanged.
	// Nil compares nothing.
	Was *string `json:"-"`
}

// Live says whether the row has not passed its end at now.
func (g Grant) Live(now time.Time) bool { return g.ExpiresAt == nil || g.ExpiresAt.After(now) }

// ReadByOthers says whether someone besides the owner is given to read a dashboard of this visibility and these rows:
// it is not private, or a live row gives it. An administrator's own access is not counted.
func ReadByOthers(visibility string, grants []Grant) bool {
	now := time.Now()
	return visibility != Private || slices.ContainsFunc(grants, func(g Grant) bool { return g.Origin != OriginAdmin && g.Live(now) })
}

// GivenAlready says whether a live share row already gives kind and principal the dashboard: a change of its level makes
// no new reader.
func GivenAlready(grants []Grant, kind, principal string) bool {
	now := time.Now()
	return slices.ContainsFunc(grants, func(g Grant) bool {
		return g.Kind == kind && g.Principal == principal && g.Origin == OriginShare && g.Live(now)
	})
}

// Person is a user of the core, as a grant names one.
type Person struct{ ID, Name, Email string }

// GrantStore is what the grant routes read and write. A nil one in the API serves none.
type GrantStore interface {
	// GrantList is every row of dashboard id, the passed ones too, with the names of whom they name.
	GrantList(ctx context.Context, id string) ([]Grant, error)
	// GrantPut writes g (an origin share row) if check passes on the dashboard's row as it holds it, and says the row it
	// replaced (nil for none). ErrNotFound, check's error, *PrivateVariables, ErrGrantLimit.
	GrantPut(ctx context.Context, id string, g Grant, check Check) (was *Grant, err error)
	// GrantRemove ends what kind and principal were given: the share row goes, a transfer row ends now. ErrNotFound,
	// check's error, ErrGrantAdmin when the only row is an administrator's own.
	GrantRemove(ctx context.Context, id, kind, principal string, check Check) (was Grant, err error)
	// People is those of ids who are there, by id.
	People(ctx context.Context, ids []string) (map[string]Person, error)
	// PeopleSearch is up to limit people whose name or email holds q, in name order.
	PeopleSearch(ctx context.Context, q string, limit int) ([]Person, error)
}

var _ GrantStore = PG{}

// grantsColumn reads the live rows of a dashboard of the table (or alias) named, with the row itself. ARRAY, not
// json_agg: an aggregate is set up at every read, of a dashboard with no row too.
func grantsColumn(table string) string {
	return `array_to_json(ARRAY(SELECT json_build_object('kind', dg.kind, 'principal', dg.principal, 'origin', dg.origin,
		'level', dg.level, 'expires_at', dg.expires_at, 'created_by', dg.created_by, 'created_at', dg.created_at)
		FROM dash_dashboard_grants dg WHERE dg.dashboard_id = ` + table + `.id AND (dg.expires_at IS NULL OR dg.expires_at > now())
		ORDER BY dg.kind, dg.principal, dg.origin))`
}

// RecentDays is how long the owner is told of an administrator's access and of a transfer over the title.
const RecentDays = 30

// givenColumn reads the rows of a dashboard of the table (or alias) named once, in the order of grantsColumn, each
// saying whether it is live and whether the owner is told of it (RecentDays): givenRead makes its two lists of them.
func givenColumn(table string) string {
	return `array_to_json(ARRAY(SELECT json_build_object('kind', dg.kind, 'principal', dg.principal, 'origin', dg.origin,
		'level', dg.level, 'expires_at', dg.expires_at, 'created_by', dg.created_by, 'created_at', dg.created_at,
		'live', dg.expires_at IS NULL OR dg.expires_at > now(),
		'told', dg.origin IN ('admin', 'transfer') AND dg.created_at > now() - interval '` + fmt.Sprint(RecentDays) + ` days')
		FROM dash_dashboard_grants dg WHERE dg.dashboard_id = ` + table + `.id ORDER BY dg.kind, dg.principal, dg.origin))`
}

// givenRead is what givenColumn read: the live rows, and those the owner is told of, the newest first, ended or not;
// each nil when it holds no row.
func givenRead(raw []byte) (live, recent []Grant, err error) {
	if len(raw) == 0 || string(raw) == "[]" {
		return nil, nil, nil
	}
	var rows []struct {
		Grant
		Live bool `json:"live"`
		Told bool `json:"told"`
	}
	if err := json.Unmarshal(raw, &rows); err != nil {
		return nil, nil, fmt.Errorf("grants of a dashboard: %w", err)
	}
	for _, r := range rows {
		if r.Live {
			live = append(live, r.Grant)
		}
		if r.Told {
			recent = append(recent, r.Grant)
		}
	}
	slices.SortStableFunc(recent, func(a, b Grant) int {
		return cmp.Or(b.CreatedAt.Compare(a.CreatedAt), strings.Compare(a.Principal, b.Principal))
	})
	return live, recent, nil
}

// grantsRead is what grantsColumn read: nil for a row nobody is given.
func grantsRead(raw []byte) ([]Grant, error) {
	var out []Grant
	if len(raw) > 0 && string(raw) != "[]" {
		if err := json.Unmarshal(raw, &out); err != nil {
			return nil, fmt.Errorf("grants of a dashboard: %w", err)
		}
	}
	if len(out) == 0 {
		return nil, nil
	}
	return out, nil
}

// grantsOf is the live rows of dashboard id: a write reads them after it holds the row, as it does the teams.
func grantsOf(ctx context.Context, q queryer, id string) ([]Grant, error) {
	rows, err := q.Query(ctx, `SELECT kind, principal, origin, level, expires_at, created_by, created_at FROM dash_dashboard_grants
		WHERE dashboard_id = $1 AND (expires_at IS NULL OR expires_at > now()) ORDER BY kind, principal, origin`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Grant
	for rows.Next() {
		var g Grant
		if err := rows.Scan(&g.Kind, &g.Principal, &g.Origin, &g.Level, &g.ExpiresAt, &g.CreatedBy, &g.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

// namesViewer are the two conditions on a grant g that names the viewer (the argument user names) or, with byTeam, one
// of their teams. The teams are compared as an array and the viewer as a value read once, so that each condition is
// read from the index by its principals alone: the grants of other teams are not walked through.
func namesViewer(byTeam, sync bool, user string) []string {
	names := []string{`g.kind = 'user' AND g.principal = (SELECT ` + user + `)`}
	if byTeam {
		names = append(names, `g.kind = 'team' AND g.principal = ANY(ARRAY(SELECT mine.id::text FROM (`+viewerTeamIDs(sync, user)+`) mine))`)
	}
	return names
}

// grantClause is the part of a list's rule that adds the dashboards given to the viewer (the argument user names) or,
// with byTeam, to one of their teams; an administrator's own access counts on the clusters manage holds alone, so there is
// none with a manage of "false". level keeps the rows of one level ("" any). Written as IN rather than EXISTS: the same
// rows, with less to plan and run for each list.
func grantClause(byTeam, sync bool, user, manage, level string) string {
	to := strings.Join(namesViewer(byTeam, sync, user), ` OR `)
	q := ` OR (dash_dashboards.id IN (SELECT g.dashboard_id FROM dash_dashboard_grants g
		WHERE (g.expires_at IS NULL OR g.expires_at > now()) AND (` + to + `) AND g.origin <> 'admin'`
	admin := strings.Replace(q, `g.origin <> 'admin'`, `g.origin = 'admin'`, 1)
	if level != "" {
		q += ` AND g.level = '` + level + `'`
		admin += ` AND g.level = '` + level + `'`
	}
	if manage == "false" {
		return q + `))`
	}
	return q + `))` + admin + `) AND ` + manage + `)`
}

func (s PG) GrantList(ctx context.Context, id string) ([]Grant, error) {
	if !validID(id) {
		return nil, ErrNotFound
	}
	rows, err := s.Pool.Query(ctx, `SELECT g.kind, g.principal, g.origin, g.level, g.expires_at, g.created_by, g.created_at,
		coalesce(u.name, o.name, ''), coalesce(u.email, '')
		FROM dash_dashboard_grants g
		LEFT JOIN auth_users u ON g.kind = 'user' AND u.id = g.principal
		LEFT JOIN organizations o ON g.kind = 'team' AND o.id::text = g.principal AND o.type IN ('team', 'oidc_team')
		WHERE g.dashboard_id = $1 ORDER BY g.kind, 8, g.principal, g.origin`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Grant{}
	for rows.Next() {
		var g Grant
		if err := rows.Scan(&g.Kind, &g.Principal, &g.Origin, &g.Level, &g.ExpiresAt, &g.CreatedBy, &g.CreatedAt, &g.Name, &g.Email); err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

func (s PG) GrantPut(ctx context.Context, id string, g Grant, check Check) (*Grant, error) {
	if !validID(id) {
		return nil, ErrNotFound
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := hold(ctx, tx, id, check); err != nil {
		return nil, err
	}
	var was *Grant
	old := Grant{Kind: g.Kind, Principal: g.Principal, Origin: OriginShare}
	err = tx.QueryRow(ctx, `SELECT level, expires_at, created_by, created_at FROM dash_dashboard_grants
		WHERE dashboard_id = $1 AND kind = $2 AND principal = $3 AND origin = 'share'`, id, g.Kind, g.Principal).Scan(&old.Level, &old.ExpiresAt, &old.CreatedBy, &old.CreatedAt)
	switch {
	case err == nil:
		was = &old
	case !errors.Is(err, pgx.ErrNoRows):
		return nil, err
	}
	// what was seen is compared before the limit is counted, as for a folder's line
	if g.Was != nil {
		now := ""
		if was != nil && was.Live(time.Now()) {
			now = was.Level
		}
		if *g.Was != now {
			return nil, ErrLineChanged
		}
	}
	if was == nil {
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM dash_dashboard_grants WHERE dashboard_id = $1`, id).Scan(&n); err != nil {
			return nil, err
		}
		if n >= MaxGrantsPerDashboard {
			return nil, ErrGrantLimit
		}
	}
	// A new reader is given no private variable. Every linked one is locked, not only the private ones: one being made
	// private is waited for and then seen. A change of the level of a live row is not held back.
	if was == nil || !was.Live(time.Now()) {
		private, err := privateVariables(ctx, tx, id)
		if err != nil {
			return nil, err
		}
		if len(private) > 0 {
			return nil, &PrivateVariables{Names: private}
		}
	}
	if _, err := tx.Exec(ctx, `INSERT INTO dash_dashboard_grants (dashboard_id, kind, principal, origin, level, created_by)
		VALUES ($1, $2, $3, 'share', $4, $5)
		ON CONFLICT (dashboard_id, kind, principal, origin) DO UPDATE SET level = EXCLUDED.level, expires_at = NULL,
		created_by = EXCLUDED.created_by, created_at = now()`, id, g.Kind, g.Principal, g.Level, g.CreatedBy); err != nil {
		return nil, err
	}
	return was, tx.Commit(ctx)
}

// privateVariables is the names of the private library variables dashboard id links, their rows held for the rest of tx.
func privateVariables(ctx context.Context, tx pgx.Tx, id string) ([]string, error) {
	rows, err := tx.Query(ctx, `SELECT v.name, v.visibility FROM dash_library_variable_uses u
		JOIN dash_library_variables v ON v.id = u.library_variable_id AND v.deleted_at IS NULL
		WHERE u.dashboard_id = $1 ORDER BY v.name, v.id FOR SHARE OF v`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var name, visibility string
		if err := rows.Scan(&name, &visibility); err != nil {
			return nil, err
		}
		if visibility != Shared && visibility != dbFolder {
			out = append(out, name)
		}
	}
	return slices.Compact(out), rows.Err()
}

func (s PG) GrantRemove(ctx context.Context, id, kind, principal string, check Check) (Grant, error) {
	var none Grant
	if !validID(id) {
		return none, ErrNotFound
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return none, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	held, err := hold(ctx, tx, id, check)
	if err != nil {
		return none, err
	}
	var share, transfer *Grant
	for _, g := range held.Grants {
		if g.Kind != kind || g.Principal != principal {
			continue
		}
		switch g.Origin {
		case OriginShare:
			share = &g
		case OriginTransfer:
			transfer = &g
		}
	}
	if share == nil && transfer == nil {
		if slices.ContainsFunc(held.Grants, func(g Grant) bool { return g.Kind == kind && g.Principal == principal }) {
			return none, ErrGrantAdmin
		}
		return none, ErrNotFound
	}
	if _, err := tx.Exec(ctx, `DELETE FROM dash_dashboard_grants WHERE dashboard_id = $1 AND kind = $2 AND principal = $3 AND origin = 'share'`, id, kind, principal); err != nil {
		return none, err
	}
	if _, err := tx.Exec(ctx, `UPDATE dash_dashboard_grants SET expires_at = now() WHERE dashboard_id = $1 AND kind = $2 AND principal = $3
		AND origin = 'transfer' AND (expires_at IS NULL OR expires_at > now())`, id, kind, principal); err != nil {
		return none, err
	}
	was := share
	if was == nil {
		was = transfer
	}
	return *was, tx.Commit(ctx)
}

func (s PG) People(ctx context.Context, ids []string) (map[string]Person, error) {
	out := map[string]Person{}
	rows, err := s.Pool.Query(ctx, `SELECT id, name, email FROM auth_users WHERE id = ANY($1::text[])`, textArray(ids))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var p Person
		if err := rows.Scan(&p.ID, &p.Name, &p.Email); err != nil {
			return nil, err
		}
		out[p.ID] = p
	}
	return out, rows.Err()
}

func (s PG) PeopleSearch(ctx context.Context, q string, limit int) ([]Person, error) {
	rows, err := s.Pool.Query(ctx, `SELECT id, name, email FROM auth_users
		WHERE strpos(lower(name), lower($1)) > 0 OR strpos(lower(email), lower($1)) > 0 ORDER BY name, id LIMIT $2`, q, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Person{}
	for rows.Next() {
		var p Person
		if err := rows.Scan(&p.ID, &p.Name, &p.Email); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}
