package logsearch

import (
	"encoding/json"
	"maps"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

const (
	// maxShapeFields is how many field names of the lines an answer names.
	maxShapeFields = 12
	// maxShapedLine is the longest line read for its field names; a longer one is only counted, as JSON or other text.
	maxShapedLine = 8 << 10
)

// LineShapes is how the lines read are written, so that a query can take a number out of them: how many are JSON objects,
// logfmt or other text, and the names of their fields with what their values look like. Never a value or a line's text,
// but for the numbers of a level (NumberedLevel.Values).
type LineShapes struct {
	JSON   int          `json:"json"`
	Logfmt int          `json:"logfmt"`
	Other  int          `json:"other"`
	Fields []ShapeField `json:"fields"`
	// Hidden counts the field names that are not told: one line alone has it, or it does not read as a name.
	Hidden int `json:"hidden,omitempty"`
	// More counts the names past the most that are told.
	More int `json:"more,omitempty"`
	// numbered is the level the lines write as a number, for Levels.Numbered.
	numbered *NumberedLevel
}

// NumberedLevel is a level field the lines write as a number: its name as the parser In gives it, how many of the
// lines read write it so, and the numbers they write (a level's values, as Levels.Values gives a stored one's).
type NumberedLevel struct {
	Name   string       `json:"name"`
	In     string       `json:"in"`
	Lines  int          `json:"lines"`
	Values []LevelValue `json:"values,omitempty"`
	// Numbers is set where the values belong to a known scale (level_scale.go).
	Numbers *LevelNumbers `json:"numbers,omitempty"`
	// texts are the lines that write it, formats how they do ("json", "logfmt"), and takes the LogQL parser stages that
	// take the number out of them: one, unless the lines write it in more than one place.
	texts   []string
	formats []string
	takes   []string
}

// writtenLevel is the value of a level's name in one line, and the keys that lead to it.
type writtenLevel struct {
	value string
	path  []string
}

// take is the LogQL parser stage that takes one field out of a line under name. The whole parser would give a line that is
// not of its format an error that a count of the lines refuses, and every other field a label of its own.
func (w writtenLevel) take(in, name string) string {
	expression := w.path[0]
	if in == "json" {
		expression = ""
		for _, key := range w.path {
			expression += "[" + strconv.Quote(key) + "]"
		}
	}
	return "| " + in + " " + name + "=" + strconv.Quote(expression) + " | drop __error__, __error_details__"
}

// ShapeField is one name: Kind is "number", "duration", "bytes" or "text" (values of more than one kind are text); In is
// "json" or "logfmt" (a parser gives the name) or "field" (the store keeps it beside the line).
type ShapeField struct {
	Name string `json:"name"`
	Kind string `json:"kind"`
	In   string `json:"in"`
}

var (
	// fieldShape is an ordinary identifier, short enough to be a field's name.
	fieldShape = regexp.MustCompile(`^@?[A-Za-z_][A-Za-z0-9_.\-]{0,31}$`)
	// dataLike is a long run of hex or many digits: an id, not a name.
	dataLike = regexp.MustCompile(`[0-9a-fA-F]{16}|(?:[0-9][^0-9]*){6}`)
	// credentialStart is how the keys of common services begin, at the start of a name or of a part of one.
	credentialStart = regexp.MustCompile(`(?:^|[_.\-@])(?:(?:sk|pk|rk)[\-_](?:live|test|proj|ant|svcacct)|xox[a-z]-|glpat-|gh[pousr]_|github_pat_|npm_|hf_|shpat_|dop_v1_|AKIA|ASIA|AIza|eyJ)`)
	// longRun is sixteen letters of one case with nothing between them, and digitRun a run of digits.
	longRun  = regexp.MustCompile(`[a-z]{16}|[A-Z]{16}`)
	digitRun = regexp.MustCompile(`[0-9]+`)
	// nameWords are the words of a camelCase part.
	nameWords  = regexp.MustCompile(`[A-Z]+[a-z]*|[a-z]+`)
	numberText = regexp.MustCompile(`^-?\d+(\.\d+)?([eE][+-]?\d+)?$`)
	durationTx = regexp.MustCompile(`^-?(\d+(\.\d+)?(ns|us|µs|ms|s|m|h))+$`)
	bytesText  = regexp.MustCompile(`^\d+(\.\d+)?\s?([KMGTP]i?B|[kmgtp]i?b|B)$`)
	// ownLevel is the name of a line's own level, not that of something else (compression_level).
	ownLevel    = regexp.MustCompile(`(?i)^(log[._]?)?(level|severity|lvl)$`)
	logfmtPair  = regexp.MustCompile(`(?:^|\s)(@?[A-Za-z_][\w.\-]*)=("(?:\\.|[^"\\])*"|[^\s"]*)`)
	notLokiName = regexp.MustCompile(`[^A-Za-z0-9_]`)
)

// zeroKind is a 0 written without a unit: a number, and also a duration or a size where other lines write the unit.
const zeroKind = "zero"

func valueKind(v string) string {
	switch {
	case v == "":
		return ""
	case numberText.MatchString(v):
		if n, err := strconv.ParseFloat(v, 64); err == nil && n == 0 {
			return zeroKind
		}
		return "number"
	case durationTx.MatchString(v):
		return "duration"
	case bytesText.MatchString(v):
		return "bytes"
	}
	return "text"
}

// readsAsName is whether a key, as the line writes it, is a field's name and not a value, a credential or a random run
// that stands where a name does.
func readsAsName(key string) bool {
	if !fieldShape.MatchString(key) || dataLike.MatchString(key) || credentialStart.MatchString(key) {
		return false
	}
	if masked, _ := redact.Text(key, redact.Options{Enabled: true}); masked != key {
		return false
	}
	for _, part := range strings.FieldsFunc(key, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) {
		if len(part) < 8 {
			continue
		}
		// no word is that long, and a name has one number in a part, not two
		if longRun.MatchString(part) || len(digitRun.FindAllString(part, -1)) >= 2 {
			return false
		}
		// capitals and small letters in runs of one or two, as base64 has them: camelCase words are longer
		words := nameWords.FindAllString(part, -1)
		letters := 0
		for _, w := range words {
			letters += len(w)
		}
		if len(words) >= 3 && (letters < len(words)*3 || len(part) >= 12 && letters < len(words)*4) {
			return false
		}
	}
	return true
}

func letterOrDigit(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }

// jsonFields are the names an object's parser gives: a nested object's joined with sep, two levels down; a list none.
func jsonFields(into map[string]string, levels map[string]writtenLevel, refused map[string]bool, prefix, sep string, path []string, obj map[string]any, depth int) {
	for k, v := range obj {
		name := prefix + k
		if !readsAsName(k) {
			refused[name] = true
			continue
		}
		switch x := v.(type) {
		case map[string]any:
			if depth < 2 {
				jsonFields(into, levels, refused, name+sep, sep, append(slices.Clip(path), k), x, depth+1)
			}
		case json.Number:
			into[name], levels[name] = valueKind(x.String()), writtenLevel{x.String(), append(slices.Clip(path), k)}
		case string:
			into[name], levels[name] = valueKind(x), writtenLevel{x, append(slices.Clip(path), k)}
		case bool:
			into[name] = "text"
		case nil:
			into[name] = ""
		}
	}
}

// lineFields are the fields of one line and how it is written ("json", "logfmt" or "other"); the keys that do not read as
// names go into refused, and the values as written into levels, where a numbered level's are read.
func lineFields(text, sep string, refused map[string]bool, levels map[string]writtenLevel) (map[string]string, string) {
	if len(text) > maxShapedLine {
		if strings.HasPrefix(text, "{") && json.Valid([]byte(text)) {
			return nil, "json"
		}
		return nil, "other"
	}
	if strings.HasPrefix(text, "{") {
		var obj map[string]any
		d := json.NewDecoder(strings.NewReader(text))
		d.UseNumber()
		if d.Decode(&obj) == nil {
			fields := map[string]string{}
			jsonFields(fields, levels, refused, "", sep, nil, obj, 0)
			return fields, "json"
		}
	}
	var pairs [][]string
	taken := 0
	for _, p := range logfmtPair.FindAllStringSubmatch(text, -1) {
		// count a pair only when its value holds a letter or a digit and does not start with a separator: "abc=", "abc=."
		// and "abc=:def" end a value, they are no pair
		if strings.IndexFunc(p[2], letterOrDigit) < 0 || strings.IndexByte(":;,)]}>=&|<'\\", p[2][0]) >= 0 {
			continue
		}
		pairs = append(pairs, p)
		taken += len(p[0])
	}
	// a sentence with a pair or two in it is not logfmt
	if len(pairs) < 2 || taken*2 < len(text) {
		return nil, "other"
	}
	fields := map[string]string{}
	for _, p := range pairs {
		if !readsAsName(p[1]) {
			refused[p[1]] = true
			continue
		}
		levels[p[1]] = writtenLevel{strings.Trim(p[2], `"`), []string{p[1]}}
		fields[p[1]] = valueKind(levels[p[1]].value)
	}
	return fields, "logfmt"
}

// shapesOfLines is the shape of the lines read, nil where none has text.
func shapesOfLines(lines []levelLine, vl bool) *LineShapes {
	// the names as the store's own parser gives them
	sep, clean := "_", func(n string) string { return notLokiName.ReplaceAllString(n, "_") }
	if vl {
		sep, clean = ".", func(n string) string { return n }
	}
	type key struct{ name, in string }
	seen, kinds := map[key]int{}, map[key]string{}
	// the numbered levels by name, whichever format writes them
	type numbers struct {
		values  map[string]int
		texts   []string
		formats map[string]int
		stages  map[string]bool
	}
	numbered := map[string]*numbers{}
	written, line := map[string]writtenLevel{}, ""
	refused := map[string]bool{}
	add := func(name, kind, in string) {
		if levelName.MatchString(name) {
			if (kind == "number" || kind == zeroKind) && in != "field" && ownLevel.MatchString(name) {
				n := numbered[clean(name)]
				if n == nil {
					n = &numbers{values: map[string]int{}, formats: map[string]int{}, stages: map[string]bool{}}
					numbered[clean(name)] = n
				}
				n.values[written[name].value]++
				n.texts = append(n.texts, line)
				n.formats[in]++
				n.stages[written[name].take(in, clean(name))] = true
			}
			return
		}
		k := key{name, in}
		if in != "field" {
			k.name = clean(name)
		}
		seen[k]++
		switch had := kinds[k]; {
		case had == "" || had == zeroKind && (kind == "number" || kind == "duration" || kind == "bytes"):
			kinds[k] = kind
		case kind == zeroKind && (had == "number" || had == "duration" || had == "bytes"):
		case kind != "" && kind != had:
			kinds[k] = "text"
		}
	}
	out := &LineShapes{Fields: []ShapeField{}}
	for _, l := range lines {
		// what the store keeps beside the line is queried as it is: only its numbers need saying here
		for _, m := range []map[string]string{l.meta, l.field} {
			for n, v := range m {
				if kind := valueKind(v); kind != "" && kind != "text" && !strings.HasPrefix(n, "__") {
					if !readsAsName(n) {
						refused[n] = true
						continue
					}
					add(n, kind, "field")
				}
			}
		}
		text := strings.TrimSpace(l.text)
		if text == "" {
			continue
		}
		clear(written)
		line = text
		fields, in := lineFields(text, sep, refused, written)
		switch in {
		case "json":
			out.JSON++
		case "logfmt":
			out.Logfmt++
		default:
			out.Other++
		}
		for n, kind := range fields {
			add(n, kind, in)
		}
	}
	var names []key
	for k, n := range seen {
		// a name one line alone has may be that line's data
		if n > 1 {
			names = append(names, k)
		} else {
			out.Hidden++
		}
	}
	out.Hidden += len(refused)
	numeric := func(k key) bool { return kinds[k] != "text" && kinds[k] != "" }
	sort.Slice(names, func(i, j int) bool {
		a, b := names[i], names[j]
		if numeric(a) != numeric(b) {
			return numeric(a)
		}
		if seen[a] != seen[b] {
			return seen[a] > seen[b]
		}
		return a.name+" "+a.in < b.name+" "+b.in
	})
	for name, n := range numbered {
		if had := out.numbered; had != nil && (len(n.texts) < had.Lines || len(n.texts) == had.Lines && name > had.Name) {
			continue
		}
		formats := slices.Sorted(maps.Keys(n.formats))
		in := formats[0]
		for _, f := range formats[1:] {
			if n.formats[f] > n.formats[in] {
				in = f
			}
		}
		out.numbered = &NumberedLevel{Name: name, In: in, Lines: len(n.texts), Values: countedNumbers(n.values),
			texts: n.texts, formats: formats, takes: slices.Sorted(maps.Keys(n.stages))}
	}
	out.More = max(0, len(names)-maxShapeFields)
	for _, k := range names[:min(len(names), maxShapeFields)] {
		kind := kinds[k]
		switch kind {
		case "":
			kind = "text"
		case zeroKind:
			kind = "number"
		}
		out.Fields = append(out.Fields, ShapeField{Name: k.name, Kind: kind, In: k.in})
	}
	if out.JSON+out.Logfmt+out.Other == 0 && len(out.Fields) == 0 && out.Hidden == 0 {
		return nil
	}
	out.Fields = slices.Clip(out.Fields)
	return out
}
