package store

// The dashboards' side of the library variables: which variables of a dashboard are linked, the rows that say so, and
// what a change of a library variable may not do to the dashboards that use it.

import (
	"context"
	"errors"
	"slices"

	"github.com/jackc/pgx/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/variables"
)

// ErrLibraryVariableMissing: a dashboard names a library variable it may not use (not there, private to another, or of
// another cluster); the write is refused.
var ErrLibraryVariableMissing = errors.New("a library variable the dashboard uses is not there")

// LibraryVariableRefs is the variables of doc that are library variables': their names in the order of the list, and
// the ids. A section holds none.
func LibraryVariableRefs(doc model.Dashboard) (names, ids []string) {
	for _, v := range doc.Spec.Variables {
		if v.Library != nil {
			names, ids = append(names, v.Name), append(ids, v.Library.ID)
		}
	}
	return names, ids
}

func (s PG) LibraryVariableMany(ctx context.Context, ids []string) (map[string]LibraryVariable, error) {
	rows, err := s.Pool.Query(ctx, `SELECT `+libraryVariableColumns+`, `+variableUsesCount+` FROM dash_library_variables v
		WHERE v.id = ANY($1::uuid[]) AND v.deleted_at IS NULL`, slices.DeleteFunc(slices.Clone(ids), func(id string) bool { return !validID(id) }))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]LibraryVariable{}
	for rows.Next() {
		v, err := scanLibraryVariable(rows)
		if err != nil {
			return nil, err
		}
		out[v.ID] = v
	}
	return out, rows.Err()
}

// syncVariableUses is syncUses for the linked variables of dashboard d, as it is being written. The rows hold each
// variable against a change of its visibility or cluster between the save's read and its commit.
func syncVariableUses(ctx context.Context, tx pgx.Tx, d Dashboard) error {
	id := d.Doc.Metadata.ID
	if _, err := tx.Exec(ctx, `DELETE FROM dash_library_variable_uses WHERE dashboard_id = $1`, id); err != nil {
		return err
	}
	names, ids := LibraryVariableRefs(d.Doc)
	if len(names) == 0 {
		return nil
	}
	tag, err := tx.Exec(ctx, `INSERT INTO dash_library_variable_uses (dashboard_id, variable_name, library_variable_id)
		SELECT $1, u.n, v.id FROM unnest($2::text[], $3::uuid[]) AS u(n, i)
		JOIN dash_library_variables v ON v.id = u.i AND v.deleted_at IS NULL
			AND (v.visibility IN ('shared', 'folder') OR ($4 = 'private' AND v.owner_user_id = $6 AND NOT EXISTS (SELECT 1 FROM dash_dashboard_grants g
				WHERE g.dashboard_id = $7::uuid AND g.origin <> 'admin' AND (g.expires_at IS NULL OR g.expires_at > now()))))
			AND (v.scope_cluster = '*' OR v.scope_cluster = $5)
		FOR SHARE OF v`, id, names, ids, d.Visibility, d.Doc.Metadata.Scope.Cluster, d.Owner, id)
	if err != nil {
		return err
	}
	if int(tag.RowsAffected()) != len(names) {
		return ErrLibraryVariableMissing
	}
	return nil
}

// VariableUser is a dashboard that uses a library variable, as a change of the variable looks at it.
type VariableUser struct {
	Visibility, Owner, Cluster string
	Names, Links               []string // of its variables, in the order of its list; Links is empty for one of its own
	// Given says a person or a team besides the owner is given the dashboard.
	Given bool
}

// Blockers is how many of users a change of library variable id from old to next would break: one that others read when
// the variable is made private (or another person's own), one of another cluster when it is moved, any when it starts or
// stops listing clusters, and one without a variable the definition now reads.
func Blockers(id string, old, next LibraryVariable, users []VariableUser) int {
	lowered := old.Visibility == Shared && next.Visibility == Private
	moved := next.Cluster != "*" && next.Cluster != old.Cluster
	clusterKind := (old.Variable.Kind == model.VarCluster) != (next.Variable.Kind == model.VarCluster)
	before := func(v model.Variable) (expr, all []string) {
		if v.Query != nil {
			expr = variables.Names(v.Query.Expr)
		}
		return expr, variables.Names(v.AllValue)
	}
	oldExpr, oldAll := before(old.Variable)
	newExpr, newAll := before(next.Variable)
	newExpr = slices.DeleteFunc(newExpr, func(n string) bool { return slices.Contains(oldExpr, n) })
	newAll = slices.DeleteFunc(newAll, func(n string) bool { return slices.Contains(oldAll, n) })
	blocked := 0
	for _, u := range users {
		breaks := lowered && (u.Visibility != Private || u.Owner != old.Owner || u.Given) || moved && u.Cluster != next.Cluster || clusterKind
		for i, link := range u.Links {
			if link != id {
				continue
			}
			breaks = breaks || slices.ContainsFunc(newExpr, func(n string) bool { return !slices.Contains(u.Names[:i], n) }) ||
				slices.ContainsFunc(newAll, func(n string) bool { return !slices.Contains(u.Names, n) })
		}
		if breaks {
			blocked++
		}
	}
	return blocked
}

// checkUsers refuses a change of the library variable the transaction holds that would break a dashboard using it. It
// locks no dashboard: a save of one locks the variable's row (syncVariableUses), which this write holds.
func checkUsers(ctx context.Context, tx pgx.Tx, id string, next LibraryVariable) error {
	old, err := scanLibraryVariable(tx.QueryRow(ctx, `SELECT `+libraryVariableColumns+`, 0 FROM dash_library_variables v WHERE v.id = $1`, id))
	if err != nil {
		return err
	}
	rows, err := tx.Query(ctx, `SELECT d.id::text, CASE d.visibility WHEN 'folder' THEN 'shared' ELSE d.visibility END, d.owner_user_id, d.scope_cluster, COALESCE(e.x ->> 'name', ''),
		COALESCE(e.x #>> '{libraryVariable,id}', ''), EXISTS (SELECT 1 FROM dash_dashboard_grants g WHERE g.dashboard_id = d.id
			AND g.origin <> 'admin' AND (g.expires_at IS NULL OR g.expires_at > now()))
		FROM dash_dashboards d CROSS JOIN LATERAL jsonb_array_elements(d.spec -> 'variables') WITH ORDINALITY AS e(x, n)
		WHERE d.id IN (SELECT dashboard_id FROM dash_library_variable_uses WHERE library_variable_id = $1)
		ORDER BY d.id, e.n`, id)
	if err != nil {
		return err
	}
	defer rows.Close()
	var users []VariableUser
	last := ""
	for rows.Next() {
		var dashboard, visibility, owner, cluster, name, link string
		var given bool
		if err := rows.Scan(&dashboard, &visibility, &owner, &cluster, &name, &link, &given); err != nil {
			return err
		}
		if dashboard != last {
			users, last = append(users, VariableUser{Visibility: visibility, Owner: owner, Cluster: cluster, Given: given}), dashboard
		}
		u := &users[len(users)-1]
		u.Names, u.Links = append(u.Names, name), append(u.Links, link)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if n := Blockers(id, old, next, users); n > 0 {
		return &LibraryVariableInUse{Uses: n}
	}
	return nil
}
