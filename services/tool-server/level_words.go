// The level of log lines, as k8s-service reads it from the newest lines (logsearch/labels?levels=): what logs_labels
// says of it, and what a logs_query that found nothing with a level in it says.

package main

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type lokiLevels struct {
	Lines         int                      `json:"lines"`
	WithLevel     int                      `json:"with_level"`
	Name          string                   `json:"name"`
	Kind          string                   `json:"kind"`
	Values        []map[string]interface{} `json:"values"`
	MetadataNames []string                 `json:"metadata_names"`
	Filters       map[string]string        `json:"filters"`
	TextFilters   map[string]string        `json:"text_filters"`
	Unclassified  []string                 `json:"unclassified"`
	Numbered      *numberedLevel           `json:"numbered"`
	StoredNumbers *levelNumbers            `json:"stored_numbers"`
	Shapes        *lineShapes              `json:"shapes"`
	Failed        string                   `json:"failed"`
}

// tryLevelFirst goes where the level's name was not read.
const tryLevelFirst = "For errors or warnings run logs_query once with one level filter (try_filters: the usual names, not read from this store); a 0 from it is checked there (level_check). Count the words of the failure only if the filter cannot run or the check finds no level on the lines, and say it is a word count, not a count by level."

// levelGuess is a filter on the usual names of a level, for a store whose names were not read: detected_level is the one
// Loki adds itself.
func levelGuess(victoriaLogs bool) map[string]string {
	guess := map[string]string{}
	for class, words := range map[string]string{"error": "error|err|fatal|panic|critical|crit|emerg|alert", "warning": "warn|warning"} {
		if victoriaLogs {
			guess[class] = `level:~"(?i)^(` + words + `)$"`
		} else {
			guess[class] = `| detected_level=~"(?i)(` + words + `)" or level=~"(?i)(` + words + `)"`
		}
	}
	return guess
}

// numberedLevel is a level written as a number, counted on the lines with no level the store keeps, though other lines
// may have one (k8s-service NumberedLevel).
type numberedLevel struct {
	Name   string `json:"name"`
	In     string `json:"in"`
	Lines  int    `json:"lines"`
	Values []struct {
		Value string `json:"value"`
		Lines int    `json:"lines"`
	} `json:"values"`
	Numbers *levelNumbers `json:"numbers"`
}

// levelNumbers is which numbers of a level k8s-service read as errors and warnings, or as either by the logger.
type levelNumbers struct {
	Errors   []string `json:"errors"`
	Warnings []string `json:"warnings"`
	Unsure   []string `json:"unsure"`
}

var levelNumber = regexp.MustCompile(`^[0-9]{1,3}$`)

func numbersOnly(values []string) []string {
	return slices.DeleteFunc(slices.Clone(values[:min(len(values), 10)]), func(v string) bool { return !levelNumber.MatchString(v) })
}

// known is whether the numbers' meaning was read.
func (n *levelNumbers) known() bool { return n != nil && len(numbersOnly(n.Errors)) > 0 }

// notes is what a filter of these numbers leaves open.
func (n *levelNumbers) notes() string {
	out := ""
	if unsure := numbersOnly(n.Unsure); len(unsure) > 0 {
		out += " " + strings.Join(unsure, ", ") + " is a warning for some loggers and an error for others: say so."
	}
	if len(numbersOnly(n.Warnings)) == 0 {
		out += " The warning filter finds level words only."
	}
	return out
}

func (n *levelNumbers) read(warningsAre string) string {
	out := "errors: " + strings.Join(numbersOnly(n.Errors), ", ")
	if warnings := numbersOnly(n.Warnings); len(warnings) > 0 {
		out += "; " + warningsAre + ": " + strings.Join(warnings, ", ")
	}
	return out
}

var numberedName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.]{0,31}$`)

// said is how many of the lines read write their level as a number, which numbers, and which are errors or that it is
// not known, "" where none do. The filters that find them are the caller's to give.
func (n *numberedLevel) said(read int, of string, victoriaLogs bool) string {
	if n == nil || !numberedName.MatchString(n.Name) || (n.In != "json" && n.In != "logfmt") {
		return ""
	}
	parser := "| " + n.In
	if victoriaLogs {
		parser = "| unpack_" + n.In
	}
	head := fmt.Sprintf("%d of %d of %s write their level as a number in %s", n.Lines, read, of, n.Name)
	var counted []string
	for _, v := range n.Values[:min(len(n.Values), 10)] {
		if levelNumber.MatchString(v.Value) {
			counted = append(counted, fmt.Sprintf("%s %d", v.Value, v.Lines))
		}
	}
	values := " (" + strings.Join(counted, ", ") + ")"
	switch {
	case n.Numbers.known():
		return head + values + ". Read as " + n.Numbers.read("as warnings") + "." + n.Numbers.notes() + " Say the number in your answer."
	case len(counted) > 0:
		return head + values + ". Which of these numbers are errors is not known: do not guess; list them in your answer so the person picks. To filter on a number, write it after " + parser + "."
	}
	return head + ". Which number is an error is not given here (too many different numbers, or one too long): do not guess one; say so in your answer."
}

// found is whether the filters k8s-service gave find the numbered level's numbers.
func (n *numberedLevel) found() bool { return n != nil && n.Numbers.known() }

// lineShapes is how the lines read are written, as k8s-service reads it from them.
type lineShapes struct {
	JSON   int         `json:"json"`
	Logfmt int         `json:"logfmt"`
	Other  int         `json:"other"`
	Fields []lineField `json:"fields"`
	More   int         `json:"more"`
	Hidden int         `json:"hidden"`
}

// lineField is one field name of the lines: In is "json" or "logfmt" (that parser gives it) or "field" (the store keeps
// it beside the line).
type lineField struct {
	Name string `json:"name"`
	Kind string `json:"kind"`
	In   string `json:"in"`
}

// maxSaidFieldName is the longest field name listed in line_fields; a longer one is only counted.
const maxSaidFieldName = 64

// said is the shapes in one sentence of counts, with the field names beside it, by the kind of their values: they are
// the log's words, not the sentence's. Those the store keeps beside the line are under "stored <kind>". Never a value.
func (s *lineShapes) said() (string, map[string][]string) {
	var counts, parsers []string
	for _, c := range []struct {
		n             int
		word, parsing string
	}{{s.JSON, "JSON", "json"}, {s.Logfmt, "logfmt", "logfmt"}, {s.Other, "other text", ""}} {
		if c.n > 0 {
			counts = append(counts, fmt.Sprintf("%d %s", c.n, c.word))
			if c.parsing != "" {
				parsers = append(parsers, c.parsing)
			}
		}
	}
	out := strings.Join(counts, ", ")
	if len(parsers) > 0 {
		out += " (parse " + strings.Join(parsers, " or ") + " first)"
	}
	out += "."
	fields := map[string][]string{}
	named, converted, stored := 0, false, false
	hidden := s.Hidden
	for _, f := range s.Fields {
		if utf8.RuneCountInString(f.Name) > maxSaidFieldName {
			hidden++
			continue
		}
		kind := f.Kind
		if f.In == "field" {
			kind = "stored " + kind
		}
		if slices.Contains(fields[kind], f.Name) { // two parsers give the same name: it is written once
			continue
		}
		fields[kind] = append(fields[kind], f.Name)
		named++
		converted = converted || f.Kind == "duration" || f.Kind == "bytes"
		stored = stored || f.In == "field"
	}
	if named > 0 {
		out += fmt.Sprintf(" %d field names are in line_fields by the kind of their values", named)
		if s.More > 0 {
			out += fmt.Sprintf(", and %d more", s.More)
		}
		out += "."
	}
	if stored {
		out += ` Those under "stored" are beside the line and need no parser.`
	}
	if hidden > 0 {
		out += fmt.Sprintf(" %d field names not shown.", hidden)
	}
	if converted {
		out += " Convert durations and bytes."
	}
	if s.Other > 0 {
		out += " The other text's layout is not known: read some with logs_query before writing a pattern, guess none."
	}
	return out, fields
}

// addLevels puts what the newest lines say about their level into a list of label names. An answer without it (an older
// k8s-service) adds nothing.
func addLevels(result map[string]interface{}, lv *lokiLevels, victoriaLogs bool) {
	if lv == nil {
		return
	}
	level := map[string]interface{}{}
	if len(lv.TextFilters) > 0 && (lv.Name == "" || lv.WithLevel < lv.Lines) {
		level["text_filters"] = lv.TextFilters
	}
	var note string
	said := lv.Numbered.said(lv.Lines, "the newest lines read", victoriaLogs)
	switch {
	case lv.Failed != "":
		level["try_filters"] = levelGuess(victoriaLogs)
		note = "The level of the lines was not read: " + lv.Failed + ". Do not say the lines have no level. " + tryLevelFirst
	case lv.Lines == 0:
		note = "No line was read for this scope in the window, so nothing is known about levels."
	case lv.Name == "":
		head := fmt.Sprintf("None of the %d newest lines read has a level field (one named level, severity, lvl or loglevel). For lines of one level", lv.Lines)
		text := " add text_filters to the query: it finds lines that write their level in their text. " + textOnly
		if said != "" {
			head = said + " For the other lines"
			switch {
			case lv.Numbered.found():
				head, text = said, " The filters in text_filters find these numbers and written level words: add one to the query. "+foundByWord
			case lv.Numbered.Lines >= lv.Lines:
				head, text = said, ""
			}
		}
		note = head + text + " Only those newest lines were read: do not say the store has no level field."
	default:
		level["name"], level["kind"], level["values"], level["filters"] = lv.Name, lv.Kind, lv.Values, lv.Filters
		level["lines_read"], level["lines_with_level"] = lv.Lines, lv.WithLevel
		where := " after the stream selector"
		if victoriaLogs {
			where = ""
		}
		note = fmt.Sprintf("%d of the %d newest lines read keep their level in %s. For lines of a level add the matching filters entry%s, as written. values are those seen in these lines only.", lv.WithLevel, lv.Lines, lv.Name, where)
		if lv.WithLevel < lv.Lines {
			note += " The other lines have no such field and a filter on it leaves them out: text_filters finds a level written in their text. " + textOnly
		}
		if len(lv.Unclassified) > 0 {
			level["unclassified"] = lv.Unclassified
			note += " The unclassified values are not level words and the error and warning filters do not cover them: judge what they mean before counting."
		}
		if lv.StoredNumbers.known() {
			note += " The filters also find the numbers: " + lv.StoredNumbers.read("warnings") + "." + lv.StoredNumbers.notes() + " Say the number in your answer."
		}
		if said != "" {
			note += " " + said
			if lv.Numbered.found() {
				note += " The filters entries find these numbers too."
			}
		}
	}
	level["note"] = note
	result["level"] = level
	if lv.Shapes != nil {
		said, fields := lv.Shapes.said()
		result["line_shapes"] = said
		if len(fields) > 0 {
			result["line_fields"] = fields
		}
	}
	if len(lv.MetadataNames) > 0 {
		result["metadata_names"] = lv.MetadataNames
		result["metadata_note"] = "metadata_names are not stream labels: never write them inside {}, filter them after the selector (| name=\"value\")."
	}
}

// levelInQuery is a filter on a level field: only an empty answer to such a query is checked, so other empty answers
// cost no read.
var levelInQuery = regexp.MustCompile("(?i)" + levelFilter)

// levelInSelector is such a filter inside {}, where a selector that picks nothing may be the level's doing.
var levelInSelector = regexp.MustCompile("(?i)\\{[^}]*" + levelFilter)

const levelFilter = "(?:level|lvl|severity)(?:[._]?(?:name|text|number|no))?" + levelOperator

const levelOperator = "[\"'`]?\\s*(?:=~|!=|!~|:=|:~|>=|<=|==|=|:|>|<)"

// filtersOn is whether the query has a filter on the field name itself.
func filtersOn(logql, name string) bool {
	return regexp.MustCompile(`(?:^|[^\w.])` + regexp.QuoteMeta(name) + levelOperator).MatchString(logql)
}

// levelRead is k8s-service's rule for the name of a level field (logsearch levelName).
var levelRead = regexp.MustCompile(`(?i)(?:^|[._])(?:level|severity|lvl|loglevel)(?:[._](?:name|text))?$`)

var levelNames = regexp.MustCompile("(?i)([\\w.@-]*(?:level|lvl|severity)(?:[._]?(?:name|text|number|no))?)" + levelOperator)

// levelNotRead is the name the query filters on when k8s-service reads none of the query's names as a level, "" otherwise.
func levelNotRead(logql string) string {
	name := ""
	for _, m := range levelNames.FindAllStringSubmatch(logql, -1) {
		if name = strings.TrimLeft(m[1], "-"); levelRead.MatchString(name) {
			return ""
		}
	}
	return name
}

// levelInText is in every text_filters entry of k8s-service (logsearch textPattern).
const levelInText = "level|lvl|severity|loglevel"

// textOnly is what a filter on the level written in the text leaves out.
const textOnly = "A line can report an error without writing a level that way, so 0 from it does not mean no errors: look for the words of the failure too, in any case, and say it was a word search. " + foundByWord

// foundByWord is what a line found by its text does not say.
const foundByWord = "A line found by its text or by a word can be of another level (an INFO line saying \"no ERROR\"): read some before calling a count of them errors."

// parsesLines is a stage that gives lines fields the store does not keep.
var parsesLines = regexp.MustCompile(`\|\s*(?:json|logfmt|pattern|regexp|unpack\w*|extract\w*|label_format)\b`)

// levelValuesSaid is how many of the values are named in a sentence.
const levelValuesSaid = 10

const emptyLevelTimeout = 7 * time.Second

// foundNoLine is whether a log query's answer returned no line and counted none: a count that is 0 at every point found
// as little as no series.
func foundNoLine(lines []interface{}, series []map[string]interface{}) bool {
	if len(lines) > 0 {
		return false
	}
	for _, s := range series {
		points, _ := s["points"].([]interface{})
		for _, p := range points {
			point, _ := p.(map[string]interface{})
			if v, ok := point["v"].(float64); !ok || v != 0 {
				return false
			}
		}
	}
	return true
}

// emptyLevelCheck says whether an empty answer to a query on levels is the level's: one read of the lines its selector
// picks. "" = the query is not about levels, or k8s-service answers no levels (an older one).
func emptyLevelCheck(ctx context.Context, headers http.Header, namespace, logql string, start, end time.Time) string {
	if !levelInQuery.MatchString(logql) {
		if strings.Contains(logql, levelInText) {
			return "The query finds lines that write their level in their text. " + textOnly
		}
		return ""
	}
	q := url.Values{"levels": {"only"}, "q": {logql}, "start": {start.UTC().Format(time.RFC3339)}, "end": {end.UTC().Format(time.RFC3339)}}
	var reply struct {
		Levels  *lokiLevels `json:"levels"`
		Backend string      `json:"backend"`
	}
	readCtx, cancel := context.WithTimeout(ctx, emptyLevelTimeout)
	defer cancel()
	_, done, err := lokiGet(readCtx, headers, namespace, "/logsearch/labels", q, "", &reply)
	lv := reply.Levels
	switch {
	case done || err != nil || (lv != nil && lv.Failed != ""):
		return "Whether the selected lines have a level could not be checked: do not say there are none of that level. If a number is still needed, search the failure's words and say it is a word count, not a count by level."
	case lv == nil:
		return ""
	case lv.Lines == 0 && levelInSelector.MatchString(logql):
		return "The stream selector picked no line in the window, and it filters on a level inside {}, where a level is often not a stream label: take it out of {}, filter the level after the selector (or by the text filters: " + textFilterList(lv.TextFilters) + ") and ask again before saying there is none. " + foundByWord
	case lv.Lines == 0:
		return "The stream selector alone picked no line in the window: a name, a value or the time differs, so this 0 says nothing about levels."
	}
	selected := "the selector's newest lines (other filters not applied)"
	if name := levelNotRead(logql); lv.Name == "" && name != "" {
		return fmt.Sprintf("The query filters on %s, which is not a name this check reads (level, severity, lvl, loglevel), so whether the lines have it is not known: see whether logs_labels lists it (values or metadata_names) and look at its values before saying there is none of that level, or filter by the level written in the text: %s. %s", name, textFilterList(lv.TextFilters), foundByWord)
	}
	numbered := lv.Numbered.said(lv.Lines, selected, logStoreKindIsVictoriaLogs(reply.Backend))
	if lv.Name == "" && numbered != "" {
		if lv.Numbered.found() {
			return fmt.Sprintf("%s Filters that find these numbers and written level words: %s. So this 0 means none of that level only if the query used one of them.", numbered, textFilterList(lv.TextFilters))
		}
		if lv.Numbered.Lines >= lv.Lines {
			if len(lv.Numbered.Values) == 0 {
				return numbered + " So this 0 does not say there is none of that level."
			}
			return numbered + " So this 0 means none of that level only if the query filtered on the number."
		}
		return fmt.Sprintf("%s For the other lines, filter by the level written in the text: %s. %s", numbered, textFilterList(lv.TextFilters), foundByWord)
	}
	if lv.Name == "" && parsesLines.MatchString(logql) {
		return fmt.Sprintf("None of %d of %s has a level field in the store. The query takes it out of the lines with a parser, which this check did not run, so whether the lines write it is not known. To check, filter by the level written in the text: %s. %s", lv.Lines, selected, textFilterList(lv.TextFilters), foundByWord)
	}
	if lv.Name == "" {
		return fmt.Sprintf("None of %d of %s has a level field, so a filter on a level field matches nothing and this 0 does not mean none of that level. Filter by the level written in the text instead: %s. %s", lv.Lines, selected, textFilterList(lv.TextFilters), foundByWord)
	}
	seen := make([]string, 0, len(lv.Values))
	unwritten := 0
	for _, v := range lv.Values {
		if s, ok := v["value"].(string); ok {
			// a value is the log's, not this sentence's: one with "//" in it is only counted
			if strings.Contains(s, "//") {
				unwritten++
				continue
			}
			seen = append(seen, strconv.Quote(s))
		}
	}
	if more := len(seen) - levelValuesSaid; more > 0 {
		seen, unwritten = seen[:levelValuesSaid], unwritten+more
	}
	switch {
	case unwritten > 0 && len(seen) == 0:
		seen = append(seen, fmt.Sprintf("%d not written here", unwritten))
	case unwritten > 0:
		seen = append(seen, fmt.Sprintf("and %d more", unwritten))
	}
	out := fmt.Sprintf("%d of %d of %s keep their level in %s (values seen: %s).", lv.WithLevel, lv.Lines, selected, lv.Name, strings.Join(seen, ", "))
	if lv.WithLevel < lv.Lines {
		out += " The other lines have no such field, so this 0 says nothing about them. For those: " + textFilterList(lv.TextFilters) + "."
	}
	if numbered != "" {
		out += " " + numbered
	}
	if n := len(lv.Unclassified); n > 0 {
		out += " Values that are not level words (a number, for one) are not covered by the filters logs_labels gives: judge what they mean and filter on the values themselves."
		if n == len(lv.Values) && filtersOn(logql, lv.Name) {
			return out + " This 0 does not mean none of that level."
		}
	}
	if !filtersOn(logql, lv.Name) {
		return out + " The query does not filter on that field: use " + lv.Filters["error"] + " for errors, " + lv.Filters["warning"] + " for warnings."
	}
	out += " So the 0 is of the filter as written; if its value is not how these lines write that level, use " + lv.Filters["error"] + " (errors) or " + lv.Filters["warning"] + " (warnings). If you search words too: " + foundByWord
	return out
}

func textFilterList(f map[string]string) string {
	return "errors " + f["error"] + " ; warnings " + f["warning"]
}

// errorWordFilter is a LogQL line filter that keeps lines holding a word for a failure.
var errorWordFilter = regexp.MustCompile("(?i)\\|[=~]\\s*(?:\"(?:[^\"\\\\]|\\\\.)*?(?:error|exception|fatal|panic|fail)|`[^`]*?(?:error|exception|fatal|panic|fail))")

var (
	logsQLSelector = regexp.MustCompile(`\{(?:"(?:[^"\\]|\\.)*"|[^{}"])*\}`)
	// logsQLLeftOut is a term that takes lines out; logsQLOtherField a filter on a named field other than the line.
	logsQLLeftOut    = regexp.MustCompile(`(?i)(?:\bNOT\s+|[-!])(?:i\()?~?(?:"(?:[^"\\]|\\.)*"|\w+)\)?`)
	logsQLOtherField = regexp.MustCompile(`(?:^|[\s(])([\w.]+):[=~<>!]*(?:i\()?(?:"(?:[^"\\]|\\.)*"|[^\s()|]+)\)?`)
	logsQLErrorWord  = regexp.MustCompile(`(?i)(?:^|[\s(:~="])(?:i\()?"?[^\s"]*(?:error|exception|fatal|panic|fail)`)
)

// levelWritten is a level as a line writes it in capitals (one of the forms k8s-service's text filters read).
var levelWritten = regexp.MustCompile(`\b(?:ERROR|FATAL|PANIC|CRITICAL)\b`)

// filtersByErrorWords is whether query picks lines by a word for a failure and not by their level.
func filtersByErrorWords(query string, victoriaLogs bool) bool {
	// "\"level\":\"error\"" is a level as a JSON line writes it, "\\bERROR\\b" one in capitals
	plain := strings.NewReplacer(`\"`, `"`, `\\b`, ` `, `\b`, ` `).Replace(query)
	anyCase := strings.Contains(query, "(?i)") || victoriaLogs && strings.Contains(query, "i(")
	if levelInQuery.MatchString(plain) || strings.Contains(query, levelInText) || !anyCase && levelWritten.MatchString(plain) {
		return false
	}
	if !victoriaLogs {
		return errorWordFilter.MatchString(query)
	}
	terms, _, _ := strings.Cut(logsQLSelector.ReplaceAllString(query, " "), "| stats")
	terms = logsQLOtherField.ReplaceAllStringFunc(logsQLLeftOut.ReplaceAllString(terms, " "), func(term string) string {
		if logsQLOtherField.FindStringSubmatch(term)[1] == "_msg" {
			return term
		}
		return " "
	})
	return logsQLErrorWord.MatchString(terms)
}

const unreadLevels = " The lines' level was not read: do not give this as a count of error-level lines."

// wordCount says, of a query that picks error lines by their words, that it did, and how to pick them by level: one
// read of the lines its selector picks, as emptyLevelCheck makes. "" = the query does not.
func wordCount(ctx context.Context, headers http.Header, namespace, logql string, start, end time.Time, victoriaLogs, read bool) string {
	if !filtersByErrorWords(logql, victoriaLogs) {
		return ""
	}
	said := "Words in the line, not the log level: a line saying \"no error\" counts and an error-level line without the word does not. Say so with the number; keep it if the person asked for the words."
	if !read {
		return said
	}
	selecting := logql
	if open, closeAt := lokiSelectorSpan(logql); !victoriaLogs && closeAt > 0 {
		selecting = logql[open : closeAt+1] // one selector: a ratio has two, which k8s-service does not read together
	}
	q := url.Values{"levels": {"only"}, "q": {selecting}, "start": {start.UTC().Format(time.RFC3339)}, "end": {end.UTC().Format(time.RFC3339)}}
	var reply struct {
		Levels *lokiLevels `json:"levels"`
	}
	readCtx, cancel := context.WithTimeout(ctx, emptyLevelTimeout)
	defer cancel()
	_, done, err := lokiGet(readCtx, headers, namespace, "/logsearch/labels", q, "", &reply)
	lv := reply.Levels
	if done || err != nil || lv == nil {
		return said + unreadLevels
	}
	byField, byText := lv.Filters["error"], lv.TextFilters["error"]
	numbered := lv.Numbered.said(lv.Lines, "the newest lines", victoriaLogs)
	also := ""
	if numbered != "" {
		also = " " + numbered
	}
	switch {
	case lv.Failed != "" && byText != "":
		return said + " The lines' level field was not read; for the level a line writes, use " + byText + " instead of the words. " + textOnly
	case lv.Failed != "":
		return said + unreadLevels
	case lv.Lines == 0:
	case lv.Name != "" && len(lv.Unclassified) > 0:
		return said + " The lines keep their level in " + lv.Name + " with values that are not level words: judge from its values (logs_labels) which are errors." + also
	case lv.Name != "" && lv.WithLevel < lv.Lines && byField != "" && byText != "":
		return said + fmt.Sprintf(" %d of the %d newest lines keep a level in %s: for errors by level use %s, and for the other lines %s. %s", lv.WithLevel, lv.Lines, lv.Name, byField, byText, textOnly) + also
	case lv.Name != "" && lv.WithLevel == lv.Lines && byField != "":
		return said + " For errors by level use " + byField + " instead of the words."
	case lv.Name == "" && lv.Numbered.found() && byText != "":
		return said + also + " For errors by level use " + byText + " instead of the words."
	case lv.Name == "" && numbered != "" && (byText == "" || lv.Numbered.Lines >= lv.Lines):
		return said + also
	case lv.Name == "" && byText != "":
		head := " None of the newest lines has a level field; for the level a line writes, use "
		if numbered != "" {
			head = also + " For the level the other lines write, use "
		}
		return said + head + byText + " instead of the words. " + textOnly
	}
	return said
}
