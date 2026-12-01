package dbmigrate

import (
	"os"
	"regexp"
	"slices"
	"testing"
)

// coreKo is the Korean page's word for the core, written by its code points.
var coreKo = string([]rune{0xCF54, 0xC5B4})

// tableRow is a row of the Tables of docs/core-and-modules.md: the table, then its part.
var tableRow = regexp.MustCompile("(?m)^\\| `([a-z_]+)` \\| (core|" + coreKo + "|console|dashboards|deploy|ci) \\|")

// Every table the migrations create has its row in the Tables of docs/core-and-modules.md, in English and in Korean,
// with the part it belongs to, and the docs name no other: a migration that adds a table adds its row, and its part.
func TestEveryTableHasItsPartInTheDocs(t *testing.T) {
	want := slices.Sorted(slices.Values(expectedTables))
	parts := map[string]string{}
	for _, doc := range []string{"../../../docs/core-and-modules.md", "../../../docs/ko/core-and-modules.md"} {
		b, err := os.ReadFile(doc)
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, m := range tableRow.FindAllStringSubmatch(string(b), -1) {
			got = append(got, m[1])
			part := m[2]
			if part == coreKo {
				part = "core"
			}
			if before, ok := parts[m[1]]; ok && before != part {
				t.Errorf("%s gives %s the part %s, the English page %s", doc, m[1], part, before)
			}
			parts[m[1]] = part
		}
		slices.Sort(got)
		if !slices.Equal(got, want) {
			t.Errorf("%s's Tables are not the tables the migrations create:\n got  %v\n want %v", doc, got, want)
		}
	}
}
