package logsearch

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/readroom"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

const (
	// levelSample is how many of the newest lines the level of a selection is read from.
	levelSample = 100
	// levelTimeout ends that read.
	levelTimeout = 5 * time.Second
	// maxLevelValue is the longest value read as a level; a longer one is a text under a level's name.
	maxLevelValue = 32
)

// The words of a level (frontend logLines.ts LEVELS) and the two classes a question asks for.
var (
	errorWords = []string{"error", "err", "fatal", "panic", "critical", "crit", "emerg", "alert"}
	warnWords  = []string{"warn", "warning"}
	otherWords = []string{"trace", "debug", "info", "notice"}
)

var levelName = regexp.MustCompile(`(?i)(^|[._])(level|severity|lvl|loglevel)([._](name|text))?$`)

// commonName is a label name a cut list keeps: the ones a person or the AI filters by.
var commonName = regexp.MustCompile(`(?i)(^|[._])(app|namespace|pod|container|service|level|severity|lvl|loglevel)([._](name|text))?$`)

// Levels is what the newest lines of a selection say about their level.
type Levels struct {
	// Lines is how many lines were read, WithLevel how many of them have a level under Name.
	Lines     int `json:"lines"`
	WithLevel int `json:"with_level"`
	// Name is the label, metadata or field name the level is read from ("" = no line has one); Kind is "label",
	// "metadata" (Loki) or "field" (VictoriaLogs).
	Name   string       `json:"name"`
	Kind   string       `json:"kind"`
	Values []LevelValue `json:"values"`
	// MetadataNames are the structured metadata names of the lines (Loki), names only.
	MetadataNames []string `json:"metadata_names"`
	// Filters select a class by Name (empty without one); TextFilters by what a line writes itself.
	Filters     map[string]string `json:"filters"`
	TextFilters map[string]string `json:"text_filters"`
	// Unclassified are values of Name that are no level word (a numbered level).
	Unclassified []string `json:"unclassified"`
	// Shapes is how the lines are written (line_shapes.go): field names, never a value.
	Shapes *LineShapes `json:"shapes,omitempty"`
	// Numbered is set where lines without a level the store keeps write one as a number.
	Numbered *NumberedLevel `json:"numbered,omitempty"`
	// StoredNumbers is set where values of Name are numbers of a known scale, which Filters then take too.
	StoredNumbers *LevelNumbers `json:"stored_numbers,omitempty"`
	// NoLevelNames are names like a level's that give none of the lines read one.
	NoLevelNames []string `json:"no_level_names,omitempty"`
	// Failed says why the lines were not read ("" = they were).
	Failed string `json:"failed"`
}

// LevelValue is a value of the level name and how many of the lines read have it.
type LevelValue struct {
	Value string `json:"value"`
	Lines int    `json:"lines"`
}

// levelLine is a sample line's names, and its text, which is read for its shape only.
type levelLine struct {
	label, meta, field map[string]string
	text               string
}

// keepNames cuts a list of label names to MaxLabelValues, keeping the install's own and the common filter names ahead
// of the rest; the answer is in name order.
func keepNames(names []string, lb Labels) ([]string, bool) {
	sort.Strings(names)
	if len(names) <= MaxLabelValues {
		return names, false
	}
	own := map[string]bool{lb.Cluster: true, lb.Namespace: true, lb.Pod: true, lb.Container: true, lb.Service: true}
	rank := func(n string) int {
		switch {
		case own[n]:
			return 0
		case commonName.MatchString(n):
			return 1
		}
		return 2
	}
	kept := slices.Clone(names)
	sort.SliceStable(kept, func(i, j int) bool { return rank(kept[i]) < rank(kept[j]) })
	kept = kept[:MaxLabelValues]
	sort.Strings(kept)
	return kept, true
}

// levelOf is the value of a level name in a line, and where the line holds it.
func (l levelLine) levelOf(name string) (value, kind string) {
	for _, c := range []struct {
		kind string
		m    map[string]string
	}{{"label", l.label}, {"metadata", l.meta}, {"field", l.field}} {
		if v, ok := c.m[name]; ok {
			if v == "" || strings.EqualFold(v, "unknown") || utf8.RuneCountInString(v) > maxLevelValue {
				return "", ""
			}
			return v, c.kind
		}
	}
	return "", ""
}

var kindRank = map[string]int{"label": 0, "metadata": 1, "field": 2}

func levelWord(v string) bool {
	return slices.ContainsFunc(slices.Concat(errorWords, warnWords, otherWords), func(w string) bool { return strings.EqualFold(w, v) })
}

// notWhole is the error of a read that gave no line while the store said its answer may not be whole: no line read is
// then not no line there.
func notWhole(lines []levelLine, warnings []string) error {
	if len(lines) > 0 || len(warnings) == 0 {
		return nil
	}
	return fmt.Errorf("log store: the answer may not be whole: %s", strings.Join(keptWarnings(warnings), "; "))
}

// levelsOf reads the lines' level. validName says whether the store's query language takes a name as it is.
func levelsOf(lines []levelLine, vl bool, validName *regexp.Regexp) (*Levels, bool) {
	out := emptyLevels(vl)
	out.Lines, out.Shapes = len(lines), shapesOfLines(lines, vl)
	names, metaNames := map[string]bool{}, map[string]bool{}
	for _, l := range lines {
		for _, m := range []map[string]string{l.label, l.meta, l.field} {
			for n := range m {
				if levelName.MatchString(n) && validName.MatchString(n) {
					names[n] = true
				}
			}
		}
		for n := range l.meta {
			if !strings.HasPrefix(n, "__") {
				metaNames[n] = true
			}
		}
	}
	for n := range metaNames {
		out.MetadataNames = append(out.MetadataNames, n)
	}
	var cut bool
	out.MetadataNames, cut = keepNames(out.MetadataNames, Labels{})

	ordered := make([]string, 0, len(names))
	for n := range names {
		ordered = append(ordered, n)
	}
	sort.Strings(ordered)
	// The name whose values are level words in most lines, then the one most lines have: a numbered level or the level of
	// something else (compression_level) on every line does not hide the lines' own.
	best := 0
	for _, n := range ordered {
		count, worded, kind := 0, 0, ""
		for _, l := range lines {
			if v, k := l.levelOf(n); k != "" {
				count++
				if levelWord(v) {
					worded++
				}
				if kind == "" || kindRank[k] < kindRank[kind] {
					kind = k
				}
			}
		}
		if count == 0 {
			out.NoLevelNames = append(out.NoLevelNames, n)
		}
		if worded > best || (worded == best && (count > out.WithLevel || (count == out.WithLevel && count > 0 && kindRank[kind] < kindRank[out.Kind]))) {
			out.Name, out.Kind, out.WithLevel, best = n, kind, count, worded
		}
	}
	// a number is a line's level only where the store keeps none for that line
	bare := slices.DeleteFunc(slices.Clone(lines), func(l levelLine) bool { _, k := l.levelOf(out.Name); return k != "" })
	if s := shapesOfLines(bare, vl); s != nil {
		out.Numbered = s.numbered
	}
	if out.Name == "" {
		numberFilters(out, vl)
		return out, cut
	}

	counts := map[string]int{}
	for _, l := range lines {
		if v, k := l.levelOf(out.Name); k != "" {
			counts[v]++
		}
	}
	for v, n := range counts {
		out.Values = append(out.Values, LevelValue{Value: v, Lines: n})
		if !levelWord(v) {
			out.Unclassified = append(out.Unclassified, v)
		}
	}
	sort.Slice(out.Values, func(i, j int) bool {
		if out.Values[i].Lines != out.Values[j].Lines {
			return out.Values[i].Lines > out.Values[j].Lines
		}
		return out.Values[i].Value < out.Values[j].Value
	})
	sort.Strings(out.Unclassified)
	numberFilters(out, vl)
	return out, cut
}

func levelClasses() map[string][]string {
	return map[string][]string{"error": errorWords, "warning": warnWords, "warning_or_worse": slices.Concat(warnWords, errorWords)}
}

// UnreadLevels is the answer when the lines' level could not be read at all.
func UnreadLevels(victoriaLogs bool, why string) *Levels {
	out := emptyLevels(victoriaLogs)
	out.Failed = why
	return out
}

// emptyLevels is an answer with no level read: the text filters are the code's own and need no line.
func emptyLevels(vl bool) *Levels {
	out := &Levels{Values: []LevelValue{}, MetadataNames: []string{}, Filters: map[string]string{}, TextFilters: map[string]string{}, Unclassified: []string{}}
	for class, words := range levelClasses() {
		out.TextFilters[class] = textFilter(vl, textPattern(words))
	}
	return out
}

func nameFilter(vl bool, name string, words []string) string {
	alt := strings.Join(words, "|")
	if vl {
		if !labelName.MatchString(name) {
			name = strconv.Quote(name)
		}
		return name + ":~" + strconv.Quote("(?i)^("+alt+")$")
	}
	return "| " + name + "=~" + strconv.Quote("(?i)("+alt+")")
}

// textPattern matches a line that writes one of words as its level (the forms of logLines.ts OWN): level=, "level":, a
// bracketed word, a capitalised word anywhere (also right after a colour code), klog's letter. A word in small letters
// elsewhere ("no error") is not one.
func textPattern(words []string) string {
	alt := strings.Join(words, "|")
	var upper []string
	for _, w := range words {
		// the capitalised words OWN reads
		if slices.Contains([]string{"error", "fatal", "panic", "critical", "warn", "warning"}, w) {
			upper = append(upper, strings.ToUpper(w))
		}
	}
	klog := ""
	if slices.Contains(words, "error") {
		klog += "EF"
	}
	if slices.Contains(words, "warn") {
		klog += "W"
	}
	return `(?i:\b(?:level|lvl|severity|loglevel)["']?\s*[=:]\s*["']?(?:` + alt + `)\b|\[(?:` + alt + `)\b)` +
		`|(?:\b|\x1b\[[0-9;]*m)(?:` + strings.Join(upper, "|") + `)\b` +
		`|^[` + klog + `]\d{4} `
}

// SelectingPart is what of a query picks its lines: the stream selector of a LogQL query (every filter of it left out),
// or of a LogsQL query the stream filters and the filters on the install's own names, both readable as label values.
// The words and fields a query filters by are never sent: a level read would otherwise answer whether lines hold them,
// with no audit row.
func (c Config) SelectingPart(q string) (string, error) {
	if c.VictoriaLogs() {
		return c.vlSelecting(q)
	}
	sel, err := Selectors(q)
	if err != nil {
		return "", err
	}
	if len(sel) != 1 {
		return "", fmt.Errorf("%w: the levels of one stream selector are read at a time, the query has %d", ErrInvalidLogQL, len(sel))
	}
	return sel[0], nil
}

func (c Config) vlSelecting(q string) (string, error) {
	if err := checkLogsQL(q); err != nil {
		return "", err
	}
	own := []string{c.Labels.Cluster, c.Labels.Namespace, c.Labels.Pod, c.Labels.Container, c.Labels.Service}
	var kept []string
	not := "" // a negation written apart from its filter
	for _, term := range vlTerms(q) {
		switch low := strings.ToLower(term); {
		case low == "or":
			return "", fmt.Errorf("%w: a query with or between its filters has no one selecting part", ErrInvalidLogQL)
		case low == "and":
		case low == "not" || low == "!" || low == "-":
			not += term + " "
		default:
			// a negated filter on one of the install's names is sent as written (label values all the same); a negated
			// stream filter is not
			named := onName(strings.TrimLeft(term, "-!"), own)
			stream := not == "" && (strings.HasPrefix(term, "{") || strings.HasPrefix(term, "_stream:{"))
			if !hasPipe(term) && (named || stream) {
				kept = append(kept, not+term)
			}
			not = ""
		}
	}
	if len(kept) == 0 {
		return "*", nil
	}
	return strings.Join(kept, " "), nil
}

// onName is whether term filters one of names: name:value or "name":value.
func onName(term string, names []string) bool {
	for _, n := range names {
		if n != "" && (strings.HasPrefix(term, n+":") || strings.HasPrefix(term, strconv.Quote(n)+":")) {
			return !strings.ContainsRune(term, '(')
		}
	}
	return false
}

// vlTerms splits the filters ahead of a query's first pipe at the spaces and closing braces outside quotes, comments,
// braces and parentheses. q is one checkLogsQL took, so its quotes end.
func vlTerms(q string) []string {
	var terms []string
	var b strings.Builder
	depth := 0
	cut := func() {
		t := b.String()
		b.Reset()
		if t == "" {
			return
		}
		// a name and its value written apart are one term
		if n := len(terms); n > 0 && (strings.HasSuffix(terms[n-1], ":") || strings.HasSuffix(terms[n-1], ":=") || strings.HasSuffix(terms[n-1], ":~")) {
			terms[n-1] += t
			return
		}
		terms = append(terms, t)
	}
	for i := 0; i < len(q); i++ {
		switch c := q[i]; c {
		case '"', '\'', '`':
			j := i + 1
			for j < len(q) && q[j] != c {
				if q[j] == '\\' && c != '`' {
					j++
				}
				j++
			}
			j = min(j, len(q)-1)
			b.WriteString(q[i : j+1])
			i = j
		case '#':
			cut()
			for i+1 < len(q) && q[i+1] != '\n' {
				i++
			}
		case '{', '(':
			if t := b.String(); depth == 0 && c == '{' && t != "" && !strings.HasSuffix(t, ":") && t != "-" && t != "!" {
				cut()
			}
			depth++
			b.WriteByte(c)
		case '}', ')':
			depth--
			b.WriteByte(c)
			if depth <= 0 {
				depth = 0
				cut()
			}
		case ' ', '\t', '\r', '\n':
			if depth == 0 {
				cut()
			} else {
				b.WriteByte(c)
			}
		case '|':
			if depth == 0 {
				cut()
				return terms
			}
			b.WriteByte(c)
		default:
			b.WriteByte(c)
		}
	}
	cut()
	return terms
}

// LevelsRequest asks what level the newest lines of a selection have: the selection a label read is made of, or with
// Query the selecting part of that query (Config.SelectingPart) inside it.
type LevelsRequest struct {
	LabelsRequest
	Query string
}

// Levels reads at most levelSample of the newest lines of req and answers their level: names and counts, never a line's
// text. The second result says a list of names was cut.
func (s *Searcher) Levels(ctx context.Context, req LevelsRequest) (levels *Levels, selector string, cut bool, err error) {
	store, value, err := s.readStore(ctx, req.Cluster)
	if err != nil {
		return nil, "", false, err
	}
	cfg := s.cfgOf(store)
	vl := store.Kind == cluster.LogStoreKindVictoriaLogs
	part := ""
	if req.Query != "" {
		if part, err = cfg.SelectingPart(req.Query); err != nil {
			return nil, "", false, err
		}
	}
	ctx, cancel := context.WithTimeout(ctx, levelTimeout)
	defer cancel()

	var lines []levelLine
	if vl {
		v := s.vlOf(store)
		scope := v.cfg.scopeIn(value, req.Namespace, req.Namespaces, req.HiddenNamespace)
		selector = StreamFilter(scope)
		if part == "" {
			part = selector
		}
		lines, err = v.levelLines(ctx, store, part, scope, req.Start, req.End)
		// the selector answered is all that was read: the scope and, of a query, the filters sent
		if part != selector && part != "*" {
			selector += " " + part
		}
	} else {
		if part == "" {
			selector = cfg.LogQL(Request{Namespace: req.Namespace, Namespaces: req.Namespaces, HiddenNamespace: req.HiddenNamespace}, value)
		} else if selector, err = InjectMatchers(part, cfg.scopeIn(value, req.Namespace, req.Namespaces, req.HiddenNamespace)); err != nil {
			return nil, "", false, err
		}
		lines, err = s.lokiOf(store).levelLines(ctx, store, selector, req.Start, req.End)
	}
	if err != nil {
		return emptyLevels(vl), selector, false, err
	}
	valid := labelName
	if vl {
		valid = fieldName
	}
	levels, cut = levelsOf(lines, vl, valid)
	return levels, selector, cut, nil
}

// levelLines reads the newest lines of selector with their labels and structured metadata apart.
func (l *loki) levelLines(ctx context.Context, store Store, selector string, start, end time.Time) ([]levelLine, error) {
	params := url.Values{}
	params.Set("query", selector)
	params.Set("start", strconv.FormatInt(start.UnixNano(), 10))
	params.Set("end", strconv.FormatInt(end.UnixNano(), 10))
	params.Set("limit", strconv.Itoa(levelSample))
	params.Set("direction", "backward")
	resp, err := l.sendSources(ctx, store, "/loki/api/v1/query_range", params)
	if err != nil {
		return nil, readFailed(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(readroom.Body(ctx, resp.Body), 32<<20))
	if err != nil {
		return nil, readFailed(err)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, &StoreError{Status: resp.StatusCode, Body: storeAnswer(body, 300)}
	}
	var lr struct {
		lokiAnswer[lokiValue]
		Warnings []string `json:"warnings"`
	}
	if err := json.Unmarshal(body, &lr); err != nil {
		return nil, fmt.Errorf("log store: unreadable answer: %w", err)
	}
	var lines []levelLine
	intern := map[string]string{}
	for _, s := range lr.Data.Result {
		for _, x := range s.Values {
			if len(lines) == levelSample {
				return lines, nil
			}
			line := levelLine{label: s.Stream, text: x.Line}
			if len(x.Extra) > 0 {
				line.meta, _ = categorizedOf(x.Extra, intern)
			}
			lines = append(lines, line)
		}
	}
	return lines, notWhole(lines, lr.Warnings)
}

// levelLines reads the newest lines of query with their fields.
func (v *vlogs) levelLines(ctx context.Context, store Store, query string, scope []Matcher, start, end time.Time) ([]levelLine, error) {
	params := url.Values{}
	params.Set("query", query)
	params.Set("limit", strconv.Itoa(levelSample))
	resp, err := v.get(ctx, store, vlQueryPath, params, scope, start, end)
	if err != nil {
		return nil, vlFailed(err)
	}
	defer resp.Body.Close()
	body, err := vlReadAll(resp, vlBodyMax)
	if err != nil {
		return nil, err
	}
	var lines []levelLine
	for _, raw := range strings.Split(string(body), "\n") {
		var f map[string]string
		if len(lines) == levelSample || json.Unmarshal([]byte(raw), &f) != nil {
			continue
		}
		text := f["_msg"]
		for name := range f {
			if strings.HasPrefix(name, "_") {
				delete(f, name)
			}
		}
		lines = append(lines, levelLine{field: f, text: text})
	}
	return lines, notWhole(lines, vlPartial(resp))
}
