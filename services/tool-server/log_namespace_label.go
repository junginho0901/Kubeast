// A log query that names the namespace under another store's label, written again with the label this store has.

package main

import (
	"regexp"
	"slices"
	"strings"
)

// namespaceNames are the names log stores keep a stream's namespace under.
var namespaceNames = []string{"namespace", "exported_namespace", "namespace_name", "k8s_namespace", "kube_namespace",
	"k8s_namespace_name", "k8s.namespace.name", "kubernetes_namespace_name", "kubernetes.namespace_name",
	"kubernetes_pod_namespace", "kubernetes.pod_namespace"}

func isNameByte(c byte) bool {
	return c == '_' || c == '.' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9'
}

// asNamespaceLabel is query with each other namespace name it matches or groups by written as label, the names it
// replaced, and whether one was in a group list. A name is read inside a stream selector, in a by / without list and,
// for LogsQL, in a field filter before the first pipe: a field a parser takes out of a line after a pipe is its own.
func asNamespaceLabel(query, label string, victoriaLogs bool) (out string, was []string, grouped bool) {
	if label == "" {
		return query, nil, false
	}
	var b strings.Builder
	depth, list, groups, piped, lastWord := 0, false, false, false, ""
	for i := 0; i < len(query); {
		c := query[i]
		switch {
		case c == '"' || c == '\'' || c == '`':
			end := min(skipPromString(query, i), len(query))
			b.WriteString(query[i:end])
			i, lastWord = end, ""
			continue
		case isNameByte(c):
			j := i
			for j < len(query) && isNameByte(query[j]) {
				j++
			}
			word := query[i:j]
			lastWord = word
			matched := false
			if rest := strings.TrimLeft(query[j:], " \t\n"); rest != "" && strings.IndexByte("=!:", rest[0]) >= 0 {
				matched = depth > 0 || victoriaLogs && !piped
			}
			if word != label && (list || matched) && slices.Contains(namespaceNames, word) {
				if !slices.Contains(was, word) {
					was = append(was, word)
				}
				grouped = grouped || groups
				word = label
			}
			b.WriteString(word)
			i = j
			continue
		case c == '{':
			depth++
		case c == '}':
			depth--
		case c == '(':
			groups = lastWord == "by" || lastWord == "without"
			list = groups || !victoriaLogs && slices.Contains([]string{"on", "ignoring", "group_left", "group_right"}, lastWord)
		case c == ')':
			list, groups = false, false
		case c == '|' && depth == 0:
			piped = true
		}
		if c != ' ' && c != '\t' && c != '\n' {
			lastWord = ""
		}
		b.WriteByte(c)
		i++
	}
	return b.String(), was, grouped
}

// noneCarries reports whether no series has a value for any of names, as a grouping by a name the store has not leaves them.
func noneCarries(series []map[string]interface{}, names []string) bool {
	for _, s := range series {
		metric, _ := s["metric"].(map[string]interface{})
		for _, n := range names {
			if v, _ := metric[n].(string); v != "" {
				return false
			}
		}
	}
	return len(series) > 0
}

// countsWhatItLeavesOut reports whether a query with a namespace name the store has not answers something although
// that name matches nothing there: a condition that takes streams out, or a form that gives a value for none.
func countsWhatItLeavesOut(query string, was []string) bool {
	if strings.Contains(query, "vector(") || strings.Contains(query, "absent_over_time") {
		return true
	}
	for _, name := range was {
		quoted := regexp.QuoteMeta(name)
		if regexp.MustCompile(`(^|[^\w.])` + quoted + `\s*!|(?:[-!]|\bNOT\s+)` + quoted + `\s*:`).MatchString(query) {
			return true
		}
	}
	return false
}
