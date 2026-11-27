// Package schemaref names the columns that reference the sessions table, as the migrations read and as a migrated
// database has them. The tests of internal/repository (DeleteSession) and internal/retention (the chat purge) hold
// their lists of statements to it: every such table is cleared before the session row goes.
package schemaref

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
)

// MigrationsDir is the schema's migrations, which auth-service applies (services/pkg/dbmigrate), from the directory
// of a package of internal/, where go test runs that package's tests.
const MigrationsDir = "../../../pkg/dbmigrate/migrations"

// Known are references the schema has: a reading without one of them missed it.
var Known = []string{"messages.session_id", "session_contexts.session_id", "tool_approvals.session_id"}

var (
	tableOfStatement = regexp.MustCompile(`(?i)^\s*(?:CREATE|ALTER)\s+TABLE\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:ONLY\s+)?(\w+)`)
	// a column defined with the reference (`session_id VARCHAR NOT NULL REFERENCES sessions(id)`) or a table constraint
	columnReference = regexp.MustCompile(`(?i)(\w+)\s+\w+(?:\([^)]*\))?(?:\s+NOT\s+NULL|\s+NULL|\s+UNIQUE)*\s+REFERENCES\s+sessions\s*\(`)
	keyReference    = regexp.MustCompile(`(?i)FOREIGN\s+KEY\s*\(\s*(\w+)\s*\)\s*REFERENCES\s+sessions\s*\(`)
)

// FromMigrations reads the up migrations in dir for the columns that reference sessions, as "table.column", without a
// database. It reads the shapes the migrations write (REFERENCES sessions (…) on a column or in a FOREIGN KEY of
// CREATE TABLE or ALTER TABLE); FromDatabase reads a reference whatever SQL made it.
func FromMigrations(dir string) ([]string, error) {
	files, err := filepath.Glob(filepath.Join(dir, "*.sql"))
	if err != nil {
		return nil, err
	}
	if len(files) == 0 {
		return nil, fmt.Errorf("no migrations in %s", dir)
	}
	var refs []string
	for _, f := range files {
		raw, err := os.ReadFile(f)
		if err != nil {
			return nil, err
		}
		up, _, _ := strings.Cut(string(raw), "-- +goose Down")
		// comments first: one may hold a semicolon
		var code []string
		for _, line := range strings.Split(up, "\n") {
			line, _, _ = strings.Cut(line, "--")
			code = append(code, line)
		}
		for _, text := range strings.Split(strings.Join(code, "\n"), ";") {
			table := tableOfStatement.FindStringSubmatch(text)
			if table == nil {
				continue
			}
			for _, re := range []*regexp.Regexp{columnReference, keyReference} {
				for _, m := range re.FindAllStringSubmatch(text, -1) {
					refs = append(refs, strings.ToLower(table[1]+"."+m[1]))
				}
			}
		}
	}
	return refs, nil
}

// Querier is what FromDatabase uses of a database: a *pgxpool.Pool.
type Querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

// referencesQuery lists each column of each foreign key to sessions as "table.column".
const referencesQuery = `SELECT c.conrelid::regclass::text || '.' || a.attname::text
	FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
	WHERE c.confrelid = 'sessions'::regclass AND c.contype = 'f'
	ORDER BY 1`

// FromDatabase reads the columns that reference sessions in a database the migrations ran on, as "table.column":
// PostgreSQL's catalog, so a reference counts whatever SQL made it (no column list, a schema or quotes on the name,
// DEFAULT, CHECK or COLLATE before REFERENCES, a DO block).
func FromDatabase(ctx context.Context, db Querier) ([]string, error) {
	rows, err := db.Query(ctx, referencesQuery)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}
