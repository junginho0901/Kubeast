package audit

import (
	"encoding/json"
	"testing"

	"github.com/jackc/pgx/v5"
)

type noRows struct{ pgx.Rows }

func (noRows) Next() bool { return false }
func (noRows) Err() error { return nil }

func TestScanEntries_NoRowIsAnEmptyList(t *testing.T) {
	entries, err := scanEntries(noRows{})
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := json.Marshal(entries); string(got) != "[]" {
		t.Errorf("entries = %s", got)
	}
}
