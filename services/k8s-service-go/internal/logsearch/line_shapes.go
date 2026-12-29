package logsearch

import (
	"encoding/json"
	"regexp"
	"slices"
	"sort"
	"strings"
)

const (
	// maxShapeFields is how many field names of the lines an answer names.
	maxShapeFields = 20
	// maxShapedLine is the longest line read for its field names; a longer one counts as plain text.
	maxShapedLine = 8 << 10
)

// LineShapes is how the lines read are written, so that a query can take a number out of them: how many are JSON objects,
// logfmt or other text, and the names of their fields with what their values look like. Never a value or a line's text.
type LineShapes struct {
	JSON   int          `json:"json"`
	Logfmt int          `json:"logfmt"`
	Other  int          `json:"other"`
	Fields []ShapeField `json:"fields"`
}

// ShapeField is one name: Kind is "number", "duration", "bytes" or "text" (values of more than one kind are text); In is
// "json" or "logfmt" (a parser gives the name) or "field" (the store keeps it beside the line).
type ShapeField struct {
	Name string `json:"name"`
	Kind string `json:"kind"`
	In   string `json:"in"`
}

var (
	// fieldShape is a name that reads as a field's and not as data: no long run of digits or hex.
	fieldShape  = regexp.MustCompile(`^@?[A-Za-z_][A-Za-z0-9_.\-]{0,39}$`)
	dataLike    = regexp.MustCompile(`[0-9a-fA-F]{16}|(?:[0-9][^0-9]*){6}`)
	numberText  = regexp.MustCompile(`^-?\d+(\.\d+)?([eE][+-]?\d+)?$`)
	durationTx  = regexp.MustCompile(`^-?(\d+(\.\d+)?(ns|us|µs|ms|s|m|h))+$`)
	bytesText   = regexp.MustCompile(`^\d+(\.\d+)?\s?([KMGTP]i?B|[kmgtp]i?b|B)$`)
	logfmtPair  = regexp.MustCompile(`(?:^|\s)(@?[A-Za-z_][\w.\-]*)=("(?:\\.|[^"\\])*"|[^\s"]*)`)
	notLokiName = regexp.MustCompile(`[^A-Za-z0-9_]`)
)

func valueKind(v string) string {
	switch {
	case v == "":
		return ""
	case numberText.MatchString(v):
		return "number"
	case durationTx.MatchString(v):
		return "duration"
	case bytesText.MatchString(v):
		return "bytes"
	}
	return "text"
}

// jsonFields are the names an object's parser gives: a nested object's joined with sep, two levels down; a list none.
func jsonFields(into map[string]string, prefix, sep string, obj map[string]any, depth int) {
	for k, v := range obj {
		name := prefix + k
		switch x := v.(type) {
		case map[string]any:
			if depth < 2 {
				jsonFields(into, name+sep, sep, x, depth+1)
			}
		case json.Number:
			into[name] = "number"
		case string:
			into[name] = valueKind(x)
		case bool:
			into[name] = "text"
		case nil:
			into[name] = ""
		}
	}
}

// lineFields are the fields of one line and how it is written ("json", "logfmt" or "other").
func lineFields(text, sep string) (map[string]string, string) {
	if len(text) > maxShapedLine {
		return nil, "other"
	}
	if strings.HasPrefix(text, "{") {
		var obj map[string]any
		d := json.NewDecoder(strings.NewReader(text))
		d.UseNumber()
		if d.Decode(&obj) == nil {
			fields := map[string]string{}
			jsonFields(fields, "", sep, obj, 0)
			return fields, "json"
		}
	}
	pairs := logfmtPair.FindAllStringSubmatch(text, -1)
	taken := 0
	for _, p := range pairs {
		taken += len(p[0])
	}
	// a sentence with a pair or two in it is not logfmt
	if len(pairs) < 2 || taken*2 < len(text) {
		return nil, "other"
	}
	fields := map[string]string{}
	for _, p := range pairs {
		fields[p[1]] = valueKind(strings.Trim(p[2], `"`))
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
	add := func(name, kind, in string) {
		if !fieldShape.MatchString(name) || dataLike.MatchString(name) || levelName.MatchString(name) {
			return
		}
		k := key{name, in}
		if in != "field" {
			k.name = clean(name)
		}
		seen[k]++
		switch had := kinds[k]; {
		case had == "":
			kinds[k] = kind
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
					add(n, kind, "field")
				}
			}
		}
		text := strings.TrimSpace(l.text)
		if text == "" {
			continue
		}
		fields, in := lineFields(text, sep)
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
	of := map[string]int{"json": out.JSON, "logfmt": out.Logfmt, "field": len(lines)}
	var names []key
	for k, n := range seen {
		// a name one line alone has may be that line's data
		if n > 1 || of[k.in] < 2 {
			names = append(names, k)
		}
	}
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
	for _, k := range names[:min(len(names), maxShapeFields)] {
		kind := kinds[k]
		if kind == "" {
			kind = "text"
		}
		out.Fields = append(out.Fields, ShapeField{Name: k.name, Kind: kind, In: k.in})
	}
	if out.JSON+out.Logfmt+out.Other == 0 && len(out.Fields) == 0 {
		return nil
	}
	out.Fields = slices.Clip(out.Fields)
	return out
}
