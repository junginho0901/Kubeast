package store

import (
	"fmt"
	"os"
	"strings"
	"testing"
)

// The cut of a list row's description is written once: the SQL takes its length from SummaryDescriptionMax, which the
// API cuts to as well, so the two cannot drift apart.
func TestTheSummaryColumnsCutTheDescriptionAtTheOneConstant(t *testing.T) {
	want := fmt.Sprintf("left(description, %d)", SummaryDescriptionMax)
	if !strings.Contains(summaryColumns, want) {
		t.Fatalf("summaryColumns = %q, want it to hold %q", summaryColumns, want)
	}
	if strings.Count(summaryColumns, "description") != 1 {
		t.Fatalf("summaryColumns reads the description more than once: %q", summaryColumns)
	}
	src, err := os.ReadFile("postgres.go")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(src), "strconv.Itoa(SummaryDescriptionMax)") || strings.Contains(string(src), "left(description, 200)") {
		t.Fatal("summaryColumns must take the length from SummaryDescriptionMax, not write it again")
	}
}
