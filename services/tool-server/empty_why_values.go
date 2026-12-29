// With AI_EMPTY_RESULT_WHY_READ: which label name or value of an empty query is not there, with the names and values the
// store has in its place. Read as the person, through the same label routes metrics_labels and logs_labels use, so a
// grant held to namespaces is told of those alone. The values are bounded in number and length, and one that is not
// written like a name is counted and not shown.

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	whyValueReads  = 2  // labels of one query whose values are read
	whyValuesAll   = 8  // a label with no more values than this is listed whole
	whyValuesNear  = 5  // of a longer one, the values closest to what was written
	whyValueLength = 80 // characters of one value
)

var plainStoreValueRe = regexp.MustCompile(`^[\p{L}\p{M}\p{N}_.:/@+=-]+$`)

// plainStoreValue is whether a value of a store is shown: written like a name, with no "//" (an address is none) and no
// character that shows as nothing. The same as ai-service's plain_names.
func plainStoreValue(v string) bool {
	return plainStoreValueRe.MatchString(v) && !strings.Contains(v, "//") && strings.IndexFunc(v, showsAsNothing) < 0
}

// showsAsNothing is the characters Unicode counts as letters or marks that show as nothing.
func showsAsNothing(r rune) bool {
	switch r {
	case 0x034F, 0x115F, 0x1160, 0x17B4, 0x17B5, 0x3164, 0xFFA0:
		return true
	}
	return r >= 0x180B && r <= 0x180F || r >= 0xFE00 && r <= 0xFE0F || r >= 0xE0100 && r <= 0xE01EF
}

// labelMatcher is one matcher of a selector: its label, its operator and the value as the store compares it.
type labelMatcher struct{ label, op, value string }

var writtenMatcher = regexp.MustCompile("^\\s*([a-zA-Z_][a-zA-Z0-9_.]*)\\s*(:=|=~|!~|!=|=)\\s*(\"(?:[^\"\\\\]|\\\\.)*\"|'(?:[^'\\\\]|\\\\.)*'|`[^`]*`)\\s*$")

// askedMatchers are the matchers of the text between a selector's braces that can leave nothing by naming what is not
// there: = and =~ with a value. __name__ is the metric, not a label of it.
func askedMatchers(inside string) []labelMatcher {
	var out []labelMatcher
	start := 0
	for i := 0; i <= len(inside); i++ {
		if i < len(inside) && (inside[i] == '"' || inside[i] == '\'' || inside[i] == '`') {
			i = skipPromString(inside, i) - 1
			continue
		}
		if i < len(inside) && inside[i] != ',' {
			continue
		}
		m := writtenMatcher.FindStringSubmatch(inside[start:i])
		start = i + 1
		if m == nil || m[1] == "__name__" || m[2] == "!=" || m[2] == "!~" {
			continue
		}
		text := m[3][1 : len(m[3])-1]
		if m[3][0] != '`' {
			if v, err := strconv.Unquote(`"` + text + `"`); err == nil {
				text = v
			}
		}
		if text != "" {
			out = append(out, labelMatcher{m[1], strings.TrimPrefix(m[2], ":"), text})
		}
	}
	return out
}

// nameParts are the words a label or a value is written of, lower case.
func nameParts(s string) []string {
	return strings.FieldsFunc(strings.ToLower(s), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
}

// closeness orders what the store has by how much of what was written it holds: shared words first, then a shared start.
func closeness(written, have string) int {
	return sharedWords(nameParts(written), nameParts(have)) + sharedStart(written, have)
}

func sharedWords(mine, theirs []string) int {
	score := 0
	for _, p := range mine {
		if slices.Contains(theirs, p) {
			score += 1000
		}
	}
	return score
}

func sharedStart(written, have string) int {
	a, b := strings.ToLower(written), strings.ToLower(have)
	n := 0
	for n < len(a) && n < len(b) && a[n] == b[n] {
		n++
	}
	return n
}

// labelParts are the words of two label names that tell one label from another: k8s, kubernetes and name only dress a
// label up, unless the written name has no other word.
func labelParts(written, have string) (mine, theirs []string) {
	dress := func(p string) bool { return p == "k8s" || p == "kubernetes" || p == "name" }
	mine, theirs = nameParts(written), nameParts(have)
	if slices.ContainsFunc(mine, func(p string) bool { return !dress(p) }) {
		mine, theirs = slices.DeleteFunc(mine, dress), slices.DeleteFunc(theirs, dress)
	}
	return mine, theirs
}

func closest(written string, have []string) []string {
	out := slices.Clone(have)
	sort.SliceStable(out, func(i, j int) bool { return closeness(written, out[i]) > closeness(written, out[j]) })
	return out
}

// closestLabels orders label names by what a written name means: a slip of one letter first, then shared words, a word
// the writer did not write counting against a name, then a shared start.
func closestLabels(written string, names []string) []string {
	out := slices.Clone(names)
	sort.SliceStable(out, func(i, j int) bool { return labelScore(written, out[i]) > labelScore(written, out[j]) })
	return out
}

func labelScore(written, have string) int {
	mine, theirs := labelParts(written, have)
	score := sharedWords(mine, theirs) + sharedStart(written, have)
	for _, p := range theirs {
		if !slices.Contains(mine, p) {
			score -= 100
		}
	}
	if oneSlip(written, have) {
		score += 100000
	}
	return score
}

// labelRelated says a name shares a word with what was written, or is one slip from it.
func labelRelated(written, have string) bool {
	mine, theirs := labelParts(written, have)
	return oneSlip(written, have) || sharedWords(mine, theirs) > 0
}

// oneSlip is one letter added or left out, or two neighbours swapped, in a name of four letters or more; one letter
// changed counts from six letters on, since short names a letter apart are often other names (node, mode, code).
func oneSlip(written, have string) bool {
	a, b := []rune(strings.ToLower(written)), []rune(strings.ToLower(have))
	if len(a) < 4 || slices.Equal(a, b) {
		return false
	}
	for len(a) > 0 && len(b) > 0 && a[0] == b[0] {
		a, b = a[1:], b[1:]
	}
	for len(a) > 0 && len(b) > 0 && a[len(a)-1] == b[len(b)-1] {
		a, b = a[:len(a)-1], b[:len(b)-1]
	}
	switch {
	case len(a) == 1 && len(b) == 1:
		return utf8.RuneCountInString(written) >= 6
	case len(a)+len(b) == 1:
		return true
	case len(a) == 2 && len(b) == 2:
		return a[0] == b[1] && a[1] == b[0]
	}
	return false
}

// valuesSaid is the values of a label as a sentence's end: all of a short list, else those closest to written, with how
// many there are.
func valuesSaid(written string, values []string, cut bool) string {
	count := strconv.Itoa(len(values))
	if cut {
		count = "more than " + count
	}
	show := values
	if len(values) > whyValuesAll {
		show = closest(written, values)
	}
	var shown []string
	hidden := 0
	for _, v := range show {
		if len(values) > whyValuesAll && len(shown) == whyValuesNear {
			break
		}
		if len(v) > whyValueLength || !plainStoreValue(v) {
			hidden++
			continue
		}
		shown = append(shown, v)
	}
	said := count + " values"
	if len(shown) < len(values) || cut {
		said += ", " + strconv.Itoa(len(shown)) + " shown"
	}
	if hidden > 0 {
		said += fmt.Sprintf(" (%d left out, not written like a name)", hidden)
	}
	return said + ": " + strings.Join(shown, ", ")
}

func holdsValue(m labelMatcher, values []string) (found, known bool) {
	if m.op == "=" {
		return slices.Contains(values, m.value), true
	}
	re, err := regexp.Compile("^(?:" + m.value + ")$")
	if err != nil {
		return false, false
	}
	return slices.ContainsFunc(values, re.MatchString), true
}

// eachThereAlone is said when every asked value is one of its label's and nothing else was found wrong. It holds only
// where the matchers are all that can leave nothing.
const eachThereAlone = " Each value the query asks for is there on its own: they do not occur together, or not in the window."

// labelRead reads the label names (label "") or one label's values: ok false when the read failed.
type labelRead func(label string) (values []string, cut, ok bool)

// wrongLabels says, of the matchers of one selector, which name is not a label there and which value is not one of its
// label's, each with what there is instead; "" when nothing of it can be said. names are the label names, namesCut
// whether that list was cut; at most whyValueReads value lists are read.
func wrongLabels(matchers []labelMatcher, names []string, namesCut bool, read labelRead) string {
	reads, out, every := 0, "", true
	for _, m := range matchers {
		if reads == whyValueReads {
			every = false
			break
		}
		label, instead := m.label, false
		if len(names) > 0 && !slices.Contains(names, label) {
			if namesCut {
				every = false
				continue
			}
			near := closestLabels(label, names)
			if len(near) == 0 || !labelRelated(label, near[0]) || !plainStoreName(near[0]) {
				every = false
				continue // no label is like it: the names listed are all there is to say
			}
			label, instead = near[0], true
		}
		reads++
		values, cut, ok := read(label)
		if !ok || len(values) == 0 {
			every = false
			continue
		}
		found, known := holdsValue(m, values)
		switch {
		case !known:
			every = false
		case instead:
			every = false
			out += fmt.Sprintf(" The closest label to %s is %s, with %s.", m.label, label, valuesSaid(m.value, values, cut))
		case found:
		case cut:
			every = false
			out += fmt.Sprintf(" %s%s%q is not among the values read of %s, which may hold it: %s.", m.label, m.op, clipValue(m.value), label, valuesSaid(m.value, values, cut))
		default:
			every = false
			out += fmt.Sprintf(" %s%s%q matches no value of %s: %s.", m.label, m.op, clipValue(m.value), label, valuesSaid(m.value, values, cut))
		}
	}
	if out == "" && every && len(matchers) > 1 {
		return eachThereAlone
	}
	return out
}

func clipValue(s string) string {
	if r := []rune(s); len(r) > whyValueLength {
		return string(r[:whyValueLength]) + "…"
	}
	return s
}

// storeLabels is a labelRead of a k8s-service label route: path with q, each read within whyReadTimeout.
func storeLabels(ctx context.Context, headers http.Header, path string, q url.Values) labelRead {
	return func(label string) ([]string, bool, bool) {
		asked := url.Values{}
		for k, v := range q {
			asked[k] = v
		}
		if label != "" {
			asked.Set("label", label)
		}
		rctx, cancel := context.WithTimeout(ctx, whyReadTimeout)
		defer cancel()
		status, body, err := k8sServiceGet(rctx, headers, path, asked)
		if err != nil || status != http.StatusOK {
			return nil, false, false
		}
		var reply struct {
			Names     []string `json:"names"`
			Values    []string `json:"values"`
			Truncated bool     `json:"truncated"`
			Warnings  []string `json:"warnings"`
		}
		if json.Unmarshal(body, &reply) != nil {
			return nil, false, false
		}
		out := reply.Values
		if label == "" && len(reply.Names) > 0 {
			out = reply.Names // the metric store answers names under "names", the log store under "values"
		}
		// part of the data is no proof that a value is not there
		return out, reply.Truncated || len(reply.Warnings) > 0, true
	}
}

func shownNames(written []labelMatcher, names []string) string {
	ordered := names
	if len(written) > 0 {
		ordered = closestLabels(written[0].label, names)
	}
	var shown []string
	for _, n := range ordered {
		if plainStoreName(n) && len(shown) < whyLabelMax {
			shown = append(shown, n)
		}
	}
	return strings.Join(shown, ", ")
}

var vlExactFilter = regexp.MustCompile(`(?:^|[\s(])([a-zA-Z_][a-zA-Z0-9_.]*):=("(?:[^"\\]|\\.)*")`)

// logMatchers are the exact matchers of a log query: those of its first stream selector and, for LogsQL, the field:="value"
// filters before the first pipe that no NOT or ! negates.
func logMatchers(query string, victoriaLogs bool) []labelMatcher {
	var out []labelMatcher
	open, closeAt := lokiSelectorSpan(query)
	if closeAt >= 0 {
		out = askedMatchers(query[open+1 : closeAt])
	}
	if !victoriaLogs {
		return out
	}
	// the text before the first pipe that is outside a string
	head := query
	for i := 0; i < len(query); i++ {
		if c := query[i]; c == '"' || c == '\'' || c == '`' {
			i = skipPromString(query, i) - 1
		} else if c == '|' {
			head = query[:i]
			break
		}
	}
	// an OR or a negation makes a value that is not there no reason for the empty answer
	if bare := stripPromStrings(head); regexp.MustCompile(`(?i)\b(or|not)\b|[!]|(^|\s)-`).MatchString(bare) {
		return out
	}
	for _, m := range vlExactFilter.FindAllStringSubmatch(head, -1) {
		if v, err := strconv.Unquote(m[2]); err == nil && v != "" {
			out = append(out, labelMatcher{m[1], "=", v})
		}
	}
	return out
}

// logWrongLabels is the line for an empty log query whose selector or exact filters name what the store does not have.
func logWrongLabels(ctx context.Context, headers http.Header, namespace, query string, victoriaLogs bool, start, end string) string {
	matchers := logMatchers(query, victoriaLogs)
	if len(matchers) == 0 {
		return ""
	}
	path := "/logsearch/labels"
	if namespace != "" {
		path = "/namespaces/" + url.PathEscape(namespace) + path
	}
	read := storeLabels(ctx, headers, path, url.Values{"start": {start}, "end": {end}})
	names, namesCut, ok := read("")
	if !ok || len(names) == 0 {
		return ""
	}
	var missing []string
	for _, m := range matchers {
		if !slices.Contains(names, m.label) {
			missing = append(missing, m.label)
		}
	}
	out := ""
	if len(missing) > 0 && !namesCut && !victoriaLogs { // a LogsQL field need not be a listed one
		out = " " + strings.Join(missing, ", ") + " is not a label of the streams in the window (their labels: " + shownNames(matchers, names) + ")."
	}
	// a line filter, a word or the time a store is asked over can leave nothing too: values alone say nothing of those
	return out + strings.TrimSuffix(wrongLabels(matchers, names, namesCut, read), eachThereAlone)
}

// emptyLabelsWhy is the line of a metrics_labels answer with nothing in it: the label asked for that the selected series
// do not have, with the names they have, and the matcher of the selector whose value is not there.
func emptyLabelsWhy(ctx context.Context, headers http.Header, label, selector, since string) string {
	ctx, cancel := context.WithTimeout(ctx, whyEmptyTimeout)
	defer cancel()
	window := url.Values{}
	if since != "" {
		window.Set("since", since)
	}
	var sel promSelector
	if found := promSelectors(selector); len(found) == 1 {
		sel = found[0]
	} else if selector != "" {
		sel.name = selector
	}
	if label == "" {
		return strings.TrimSpace(promWrongValues(ctx, headers, sel, nil, false, window))
	}
	q := url.Values{"limit": {strconv.Itoa(promValuesCap)}}
	if selector != "" {
		q.Set("selector", selector)
	}
	if since != "" {
		q.Set("since", since)
	}
	names, cut, ok := storeLabels(ctx, headers, "/prometheus/labels", q)("")
	if !ok {
		return ""
	}
	if len(names) == 0 { // the selector matches nothing
		return strings.TrimSpace(promWrongValues(ctx, headers, sel, nil, false, window))
	}
	if cut || slices.Contains(names, label) {
		return ""
	}
	return label + " is not a label of these series; their labels: " + shownNames([]labelMatcher{{label: label}}, names) + "."
}

// noSuchLogLabel is the line of a logs_labels answer with no value for label: the label names of the window, when label
// is not one of them.
func noSuchLogLabel(ctx context.Context, headers http.Header, namespace, label string, window url.Values) string {
	path := "/logsearch/labels"
	if namespace != "" {
		path = "/namespaces/" + url.PathEscape(namespace) + path
	}
	names, cut, ok := storeLabels(ctx, headers, path, url.Values{"start": {window.Get("start")}, "end": {window.Get("end")}})("")
	if !ok || cut || len(names) == 0 || slices.Contains(names, label) {
		return ""
	}
	return label + " is not a label of the streams in the window; their labels: " + shownNames([]labelMatcher{{label: label}}, names) + "."
}
