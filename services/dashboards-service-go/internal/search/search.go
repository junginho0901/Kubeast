// Package search finds dashboards the way Grafana 13.3.0's dashboard search
// (/api/search with type dash-db) finds them: the text in the title in any
// case, every tag asked for, one of the folders asked for, and the hits in the
// order of their titles in lower case.
//
// The rules are read from Grafana 13.3.0 (the search service and its unified
// search index, bleve v2.5.7) and written anew; the tests hold them to what
// Grafana 13.3.0 answers. Three differ on purpose: a title with a line break is
// searched across it (Grafana's whole-title match stops at a line break, so it
// finds such a title only by a single word), a long text is searched as
// any other (Grafana fails a text too large for its index's automaton), and a
// text of two words or more also finds a title that holds every word in any
// order (Words).
//
// Grafana does not search by the metrics a dashboard reads; here Query.Metrics
// does, with the names Metrics finds.
package search

import (
	"sort"
	"strings"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// Query is what a search asks for; an empty field asks nothing.
type Query struct {
	Text    string   // in the title, in any case: * stands for any run of characters, ? for any one
	Tags    []string // every one of them, as written
	Folders []string // one of them ("" is the top level), not their subfolders
	Metrics []string // every one of them read by the dashboard's queries (Metrics), as written
}

// Match says whether q finds d.
func Match(d *model.Dashboard, q Query) bool {
	return q.finds(d, TitleKey(d.Metadata.Title))
}

// TitleKey is a title as the text is looked for in it: in lower case. A store that searches in SQL keeps it beside
// the title and matches LikePattern against it.
func TitleKey(title string) string { return strings.ToLower(title) }

// LikePattern is the text of a search as a SQL LIKE pattern (escape character \) over TitleKey that finds what
// Match finds: the text in lower case anywhere, * any run of characters, ? any one, %, _ and \ themselves.
func LikePattern(text string) string {
	var b strings.Builder
	b.WriteByte('%')
	for _, r := range strings.ToLower(text) {
		switch r {
		case '*':
			b.WriteByte('%')
		case '?':
			b.WriteByte('_')
		case '%', '_', '\\':
			b.WriteByte('\\')
			b.WriteRune(r)
		default:
			b.WriteRune(r)
		}
	}
	b.WriteByte('%')
	return b.String()
}

// MaxWords is how many words of a text are looked for apart.
const MaxWords = 8

// Words are the words of a text when it has two or more, at most MaxWords: a title that holds every one of them, in
// any order, is found as well as one that holds the text as it was typed. Nil for a text of one word or none.
func Words(text string) []string {
	w := strings.Fields(text)
	if len(w) < 2 {
		return nil
	}
	return w[:min(len(w), MaxWords)]
}

// Patterns is what a SQL search by title binds as one text[]: nothing for no text, else the text's LikePattern and, for a
// text of two words or more, the LikePattern of each word (Words). TitleSQL is the condition that reads it.
func Patterns(text string) []string {
	if text == "" {
		return []string{}
	}
	out := []string{LikePattern(text)}
	for _, w := range Words(text) {
		out = append(out, LikePattern(w))
	}
	return out
}

// TitleSQL is the condition on column of the text[] bound at param (Patterns) that finds what Match finds: no text, the
// text as typed, or every word of it.
func TitleSQL(column, param string) string {
	a := "(" + param + "::text[])"
	return "(cardinality(" + a + ") = 0 OR " + column + " LIKE " + a + "[1] ESCAPE '\\' OR (cardinality(" + a + ") > 1 AND " + column + " LIKE ALL(" + a + "[2:])))"
}

func (q Query) finds(d *model.Dashboard, title string) bool {
	if !matchText(title, q.Text) || !hasAll(d.Metadata.Tags, q.Tags) || !inFolders(d.Metadata.Folder, q.Folders) {
		return false
	}
	if len(q.Metrics) == 0 {
		return true
	}
	names, _ := Metrics(d)
	return hasAll(names, q.Metrics)
}

// Search is the dashboards q finds, by title in lower case; Grafana leaves the
// order of equal titles open, and here they go by folder and name.
func Search(ds []*model.Dashboard, q Query) []*model.Dashboard {
	type hit struct {
		d     *model.Dashboard
		title string
	}
	var hits []hit
	for _, d := range ds {
		title := strings.ToLower(d.Metadata.Title)
		if q.finds(d, title) {
			hits = append(hits, hit{d, title})
		}
	}
	sort.Slice(hits, func(i, j int) bool {
		a, b := hits[i], hits[j]
		if a.title != b.title {
			return a.title < b.title
		}
		if a.d.Metadata.Folder != b.d.Metadata.Folder {
			return a.d.Metadata.Folder < b.d.Metadata.Folder
		}
		return a.d.Metadata.Name < b.d.Metadata.Name
	})
	out := make([]*model.Dashboard, len(hits))
	for i, h := range hits {
		out[i] = h.d
	}
	return out
}

// matchText is Grafana's title search, and a title that holds every word of a text of two or more as well: the text in lower case as the wildcard
// *text* over the whole title in lower case, * any run of characters, ? any
// one, every other character itself.
func matchText(title, text string) bool {
	if text == "" || matchPhrase(title, text) {
		return true
	}
	words := Words(text)
	for _, w := range words {
		if !matchPhrase(title, w) {
			return false
		}
	}
	return len(words) > 0
}

// matchPhrase is the text as one wildcard run over the title.
func matchPhrase(title, text string) bool {
	t := []rune(title)
	p := []rune("*" + strings.ToLower(text) + "*")
	ti, pi := 0, 0
	star, from := -1, 0 // the last * and where its run began
	for ti < len(t) {
		switch {
		case pi < len(p) && p[pi] == '*':
			star, from = pi, ti
			pi++
		case pi < len(p) && (p[pi] == '?' || p[pi] == t[ti]):
			ti++
			pi++
		case star >= 0: // the last * takes one more character
			from++
			ti, pi = from, star+1
		default:
			return false
		}
	}
	for pi < len(p) && p[pi] == '*' {
		pi++
	}
	return pi == len(p)
}

func hasAll(have, want []string) bool {
	for _, w := range want {
		found := false
		for _, h := range have {
			if h == w {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	return true
}

func inFolders(folder string, folders []string) bool {
	if len(folders) == 0 {
		return true
	}
	for _, f := range folders {
		if f == folder {
			return true
		}
	}
	return false
}
