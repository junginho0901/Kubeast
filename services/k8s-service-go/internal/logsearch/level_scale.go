package logsearch

import (
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
)

// maxLevelNumbers is the most different numbers told of a numbered level: more is not a level's scale.
const maxLevelNumbers = 10

var levelNumber = regexp.MustCompile(`^\d{1,3}$`)

// LevelNumbers is which numbers of a level are errors and warnings, where the numbers seen belong to a scale known here.
// Unsure are numbers seen whose meaning differs between the loggers of that scale.
type LevelNumbers struct {
	Errors   []string `json:"errors"`
	Warnings []string `json:"warnings,omitempty"`
	Unsure   []string `json:"unsure,omitempty"`
	// known are the numbers whose meaning is settled, and orWorse those that are a warning or worse in every logger of
	// the scale where which of them are warnings is not.
	known, orWorse []string
}

// scaleOf reads the scale of the numbers seen under a level's name, nil where it is not known:
//   - tens, 10 to 60: 50 and above are errors in Node's loggers (pino: 40 warn, 50 error, 60 fatal) and in Python's
//     logging (30 warning, 40 error, 50 critical). Only pino has 60, so without it what 30 and 40 are is not known.
//   - syslog's 0 to 7 (RFC 5424: 3 and below errors, 4 warning), only under a name ending in severity: other loggers
//     count the same range the other way.
func scaleOf(name string, seen []string) *LevelNumbers {
	if len(seen) == 0 || len(seen) > maxLevelNumbers {
		return nil
	}
	all := func(set ...string) bool {
		return !slices.ContainsFunc(seen, func(v string) bool { return !slices.Contains(set, v) })
	}
	tens := []string{"10", "20", "30", "40", "50", "60"}
	switch {
	case all(tens...):
		out := &LevelNumbers{Errors: []string{"50", "60"}, known: []string{"10", "20", "50", "60"}}
		if slices.Contains(seen, "60") {
			out.Warnings, out.known = []string{"40"}, tens
		} else {
			// 40 is a warning to pino and an error to Python: warning or worse either way
			out.orWorse = []string{"40", "50", "60"}
			if slices.Contains(seen, "40") {
				out.Unsure = []string{"40"}
			}
		}
		return out
	case strings.HasSuffix(strings.ToLower(name), "severity") && all("0", "1", "2", "3", "4", "5", "6", "7"):
		return &LevelNumbers{Errors: []string{"0", "1", "2", "3"}, Warnings: []string{"4"}, known: []string{"0", "1", "2", "3", "4", "5", "6", "7"}}
	}
	return nil
}

// of are the numbers a class of lines takes, none where the scale does not say.
func (n *LevelNumbers) of(class string) []string {
	switch {
	case n == nil:
		return nil
	case class == "error":
		return n.Errors
	case class == "warning_or_worse" && len(n.orWorse) > 0:
		return n.orWorse
	case len(n.Warnings) == 0:
		return nil
	case class == "warning":
		return n.Warnings
	}
	return slices.Concat(n.Warnings, n.Errors)
}

// numberPattern matches a line that writes one of numbers under name, in the formats the lines were read in: "name":50
// of a JSON object, name=50 of logfmt. A message that quotes name=50 inside a JSON line is not one.
func numberPattern(name string, formats, numbers []string) string {
	key, alt := regexp.QuoteMeta(name), `(?:`+strings.Join(numbers, "|")+`)\b`
	var written []string
	for _, f := range formats {
		if f == "json" {
			written = append(written, `"`+key+`"\s*:\s*"?`+alt)
		} else {
			written = append(written, `(?:^|\s)`+key+`="?`+alt)
		}
	}
	return `(?i:` + strings.Join(written, "|") + `)`
}

// countedNumbers are the values of a numbered level, most lines first; none where one is no whole number of three digits
// or there are too many to be a level's.
func countedNumbers(values map[string]int) []LevelValue {
	if len(values) > maxLevelNumbers {
		return nil
	}
	var out []LevelValue
	for v, n := range values {
		if !levelNumber.MatchString(v) {
			return nil
		}
		out = append(out, LevelValue{Value: v, Lines: n})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Lines != out[j].Lines {
			return out[i].Lines > out[j].Lines
		}
		a, _ := strconv.Atoi(out[i].Value)
		b, _ := strconv.Atoi(out[j].Value)
		return a < b
	})
	return out
}

// numberFilters reads the scale of the numbers lines write and of those the store keeps, and puts them into the
// filters: a filter told to be copied has to find the lines it is given for.
func numberFilters(out *Levels, vl bool) {
	numbered := out.Numbered
	if numbered != nil {
		seen := make([]string, 0, len(numbered.Values))
		for _, v := range numbered.Values {
			seen = append(seen, v.Value)
		}
		numbered.Numbers = scaleOf(numbered.Name, seen)
		// a stored level is joined with one stage in LogQL: a name the lines write in two places cannot be
		if !vl && out.Name != "" && len(numbered.takes) != 1 {
			numbered.Numbers = nil
		}
		// where the numbers are found by text, every line that writes one has to be: a name inside an object is not
		if numbered.Numbers != nil && (vl || out.Name == "") {
			re := regexp.MustCompile(numberPattern(numbered.Name, numbered.formats, seen))
			if slices.ContainsFunc(numbered.texts, func(t string) bool { return !re.MatchString(t) }) {
				numbered.Numbers = nil
			}
		}
	}
	if out.Name == "" {
		if numbered == nil {
			return
		}
		for class, words := range levelClasses() {
			if numbers := numbered.Numbers.of(class); len(numbers) > 0 {
				out.TextFilters[class] = textFilter(vl, textPattern(words)+"|"+numberPattern(numbered.Name, numbered.formats, numbers))
			}
		}
		return
	}
	var stored []string
	for _, v := range out.Unclassified {
		if _, err := strconv.ParseFloat(v, 64); err != nil {
			continue
		}
		if !levelNumber.MatchString(v) {
			stored = nil
			break
		}
		stored = append(stored, v)
	}
	out.StoredNumbers = scaleOf(out.Name, stored)
	if out.StoredNumbers != nil {
		out.Unclassified = slices.DeleteFunc(out.Unclassified, func(v string) bool { return slices.Contains(out.StoredNumbers.known, v) })
	}
	for class, words := range levelClasses() {
		filter := nameFilter(vl, out.Name, slices.Concat(words, out.StoredNumbers.of(class)))
		if numbered != nil {
			if numbers := numbered.Numbers.of(class); len(numbers) > 0 {
				if vl {
					filter = "(" + filter + " or " + textFilter(vl, numberPattern(numbered.Name, numbered.formats, numbers)) + ")"
				} else {
					// a number is matched as text, so one written as a string is found too
					filter = numbered.takes[0] + " " + filter + " or " + numbered.Name + "=~" + strconv.Quote(strings.Join(numbers, "|"))
				}
			}
		}
		out.Filters[class] = filter
	}
}

func textFilter(vl bool, pattern string) string {
	if vl {
		return "_msg:~" + strconv.Quote(pattern)
	}
	return "|~ " + strconv.Quote(pattern)
}
