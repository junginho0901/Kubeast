package store

import (
	"context"

	"github.com/jackc/pgx/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/search"
)

// libraryTable is the table of the library's panels, or of its variables.
func libraryTable(variable bool) string {
	if variable {
		return "dash_library_variables"
	}
	return "dash_library_panels"
}

func (s PG) FreeLibraryName(ctx context.Context, variable bool, owner, folder string, names []string) (string, error) {
	rows, err := s.Pool.Query(ctx, `SELECT name FROM `+libraryTable(variable)+` WHERE owner_user_id = $1 AND folder = $2
		AND name = ANY($3::text[]) AND deleted_at IS NULL`, owner, folder, textArray(names))
	if err != nil {
		return "", err
	}
	taken, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return "", err
	}
	return FirstFree(names, taken), nil
}

// TransferLibrary gives a library item another owner, under name, if check passes on the row. A new name is a new
// version. ErrNotFound, check's error, ErrNameTaken.
func (s PG) TransferLibrary(ctx context.Context, variable bool, id, owner, name string, check Check) error {
	if !validID(id) {
		return ErrNotFound
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	table := libraryTable(variable)
	if _, err := holdRow(ctx, tx, table, id, check); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE `+table+` SET owner_user_id = $2, name = $3::text, search_name = $4,
		version = version + CASE WHEN name = $3::text THEN 0 ELSE 1 END WHERE id = $1`,
		id, owner, name, search.TitleKey(name)); err != nil {
		if nameTaken(err) {
			return ErrNameTaken
		}
		return err
	}
	return tx.Commit(ctx)
}
