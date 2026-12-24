package search

import (
	"slices"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// A text of two words or more finds a title that holds every word in any order, and what it found before.
func TestSearch_WordsInAnyOrder(t *testing.T) {
	titles := []string{"Node Exporter Full", "Kubernetes / Compute Resources / Pod", "Pod CPU by node", "Nodes", "Redis", "node-exporter", "Exporter for Node"}
	var ds []*model.Dashboard
	for i, title := range titles {
		ds = append(ds, &model.Dashboard{Metadata: model.Metadata{Name: string(rune('a' + i)), Title: title}})
	}
	names := func(q Query) []string {
		var out []string
		for _, d := range Search(ds, q) {
			out = append(out, d.Metadata.Title)
		}
		return out
	}
	for _, c := range []struct {
		text string
		want []string
	}{
		{"exporter node", []string{"Exporter for Node", "Node Exporter Full", "node-exporter"}}, // the order does not matter
		{"node exporter", []string{"Exporter for Node", "Node Exporter Full", "node-exporter"}},
		{"cpu node", []string{"Pod CPU by node"}},
		{"pod resources", []string{"Kubernetes / Compute Resources / Pod"}},
		{"node red", nil}, // a word that is in none
		{"no*e exp?rter", []string{"Exporter for Node", "Node Exporter Full", "node-exporter"}}, // wildcards in a word are the text's
		{"pod cpu by", []string{"Pod CPU by node"}},                                             // what the whole text found stays found
		{"Node", []string{"Node Exporter Full", "Nodes", "Exporter for Node", "Pod CPU by node", "node-exporter"}},
	} {
		got := names(Query{Text: c.text})
		slices.Sort(got)
		want := slices.Clone(c.want)
		slices.Sort(want)
		if !slices.Equal(got, want) {
			t.Errorf("%q found %v, want %v", c.text, got, want)
		}
	}
	// no title the whole text found is lost
	for _, text := range []string{"exporter full", "kubernetes / compute", "by node", "node exporter full"} {
		for _, d := range ds {
			old := matchPhrase(strings.ToLower(d.Metadata.Title), text)
			if old && !Match(d, Query{Text: text}) {
				t.Errorf("%q lost %q", text, d.Metadata.Title)
			}
		}
	}
}

func TestWordsAndPatterns(t *testing.T) {
	if Words("one") != nil || Words("  ") != nil || Words("") != nil {
		t.Fatal("a text of one word has no words apart")
	}
	if got := Words(" a  b\tc "); !slices.Equal(got, []string{"a", "b", "c"}) {
		t.Fatalf("%v", got)
	}
	if got := Words("1 2 3 4 5 6 7 8 9 10"); len(got) != MaxWords || got[7] != "8" {
		t.Fatalf("at most %d words: %v", MaxWords, got)
	}
	if got := Patterns(""); got == nil || len(got) != 0 {
		t.Fatalf("no text binds an empty, not null, array: %#v", got)
	}
	if got := Patterns("a_b"); !slices.Equal(got, []string{`%a\_b%`}) {
		t.Fatalf("one word: %v", got)
	}
	if got := Patterns("Node x*"); !slices.Equal(got, []string{"%node x%%", "%node%", "%x%%"}) {
		t.Fatalf("two words: %v", got)
	}
	if sql := TitleSQL("search_title", "$5"); !strings.Contains(sql, `LIKE ($5::text[])[1] ESCAPE '\'`) || !strings.Contains(sql, "LIKE ALL(($5::text[])[2:])") {
		t.Fatalf("%s", sql)
	}
}
