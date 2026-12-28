package logsearch

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

// TestDraftPieceQueries reads the queries the AI's dashboard drafts write (ai-service dashboard_pieces; its
// test_dashboard_pieces_stores keeps the file equal to them): both log stores must take theirs.
func TestDraftPieceQueries(t *testing.T) {
	b, err := os.ReadFile("../testdata/draft_piece_queries.json")
	if err != nil {
		t.Fatal(err)
	}
	var pieces struct{ Loki, Victorialogs []string }
	if err := json.Unmarshal(b, &pieces); err != nil {
		t.Fatal(err)
	}
	if len(pieces.Loki) == 0 || len(pieces.Victorialogs) == 0 {
		t.Fatal("no queries read")
	}
	value := strings.NewReplacer("$namespace", "shop") // the screen puts the value in before a store reads the query
	for _, q := range pieces.Loki {
		if _, err := InjectMatchers(value.Replace(q), []Matcher{{Name: "cluster", Value: "c"}}); err != nil {
			t.Errorf("loki refuses %s: %v", q, err)
		}
	}
	for _, q := range pieces.Victorialogs {
		if err := checkLogsQL(value.Replace(q)); err != nil {
			t.Errorf("victorialogs refuses %s: %v", q, err)
		}
	}
}
