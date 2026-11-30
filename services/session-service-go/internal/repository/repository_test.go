package repository

import (
	"slices"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/session-service-go/internal/schemaref"
)

// Every table whose rows name a session is cleared before the session row goes, in the order DeleteSession runs its
// statements: a reference without ON DELETE CASCADE (tool_approvals) would otherwise refuse the delete. This reads the
// migrations, without a database; TestPostgresDeleteSessionClearsEveryTableThatReferencesTheSessionFirst reads the
// migrated database, whatever SQL made a reference.
func TestDeleteSessionClearsEveryTableThatNamesTheSessionFirst(t *testing.T) {
	refs, err := schemaref.FromMigrations(schemaref.MigrationsDir)
	if err != nil {
		t.Fatal(err)
	}
	deleteSessionClears(t, "the migrations", refs)
}

// deleteSessionClears fails t unless each reference to sessions in refs (as "table.column", read from reading) has its
// delete in deleteSessionStatements before the session row's.
func deleteSessionClears(t *testing.T, reading string, refs []string) {
	t.Helper()
	for _, known := range schemaref.Known {
		if !slices.Contains(refs, known) {
			t.Fatalf("%s read as referencing sessions from %v, without %s: the reading missed it", reading, refs, known)
		}
	}
	last := len(deleteSessionStatements) - 1
	if deleteSessionStatements[last] != `DELETE FROM sessions WHERE id = $1` {
		t.Fatalf("the last statement is %q, want the session row's delete", deleteSessionStatements[last])
	}
	for _, ref := range refs {
		table, column, _ := strings.Cut(ref, ".")
		want := "DELETE FROM " + table + " WHERE " + column + " = $1"
		if !slices.ContainsFunc(deleteSessionStatements[:last], func(s string) bool { return strings.HasPrefix(s, want) }) {
			t.Errorf("%s references sessions and DeleteSession does not run %q before deleting the session", ref, want)
		}
	}
}
