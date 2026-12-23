// Whether a filter's expression reads what was masked before it ran. It goes by the paths the expression names and by
// where the masked values are, never by the values themselves.

package main

import (
	"context"
	"encoding/json"
	"regexp"
	"slices"
	"strings"
)

var maskedMark = regexp.MustCompile(`<REDACTED|<(EMAIL|PHONE|RRN|CARD)_[0-9]+>|<secret>`)

// maskedPlaces are the keys that hold masked values, the keys of the maps those keys are in, and every key a masked
// value is somewhere under.
type maskedPlaces struct{ keys, maps, above map[string]bool }

// add records the masked places of one JSON document, read token by token so no second copy of it is built.
func (p *maskedPlaces) add(text string) {
	start := strings.IndexAny(text, "{[")
	if start < 0 {
		return
	}
	type level struct {
		object, keyNext bool
		key, under      string // the member being read, and the key this object or array is under
	}
	var stack []level
	dec := json.NewDecoder(strings.NewReader(text[start:]))
	dec.UseNumber()
	for {
		tok, err := dec.Token()
		if err != nil {
			return
		}
		top := len(stack) - 1
		if d, ok := tok.(json.Delim); ok {
			if d == '}' || d == ']' {
				stack = stack[:top]
				continue
			}
			under := ""
			if top >= 0 {
				under = stack[top].under
				if stack[top].object {
					under, stack[top].keyNext = stack[top].key, true
				}
			}
			stack = append(stack, level{object: d == '{', keyNext: d == '{', under: under})
			continue
		}
		if top < 0 {
			continue
		}
		at := &stack[top]
		s, isString := tok.(string)
		if at.object && at.keyNext {
			at.key, at.keyNext = s, false
			continue
		}
		at.keyNext = at.object
		if !isString || !maskedMark.MatchString(s) {
			continue
		}
		if p.keys == nil {
			p.keys, p.maps, p.above = map[string]bool{}, map[string]bool{}, map[string]bool{}
		}
		for _, l := range stack {
			if l.object {
				p.above[l.key] = true
			}
		}
		if at.object {
			p.keys[at.key] = true
			p.maps[at.under] = true
		} else {
			p.keys[at.under] = true
		}
	}
}

func (p *maskedPlaces) names() []string {
	names := make([]string, 0, len(p.keys))
	for k := range p.keys {
		names = append(names, k)
	}
	slices.Sort(names)
	return names
}

var (
	// a quoted string, or a word with jsonpath's escaped dots
	expressionWord = regexp.MustCompile(`"(?:[^"\\]|\\.)*"|(?:[A-Za-z0-9_-]|\\.)+`)
	// reads every value of what it is given, naming none
	readsEverything = regexp.MustCompile(`(^|[^.])\.\.($|[^.])|\b(recurse|walk|tostring|tojson|paths|leaf_paths|getpath|inside|contains)\b|@(json|text|base64|sh|csv|tsv)\b`)
	// goes through the entries of the maps it is given
	allEntries = regexp.MustCompile(`\b(to_entries|with_entries|values)\b`)
)

var (
	// filters that only rewrite the string they are given: what is read is what stands before them
	stringFilters = regexp.MustCompile(`(\|\s*(ascii_downcase|ascii_upcase|tostring|tojson|ltrimstr\([^()]*\)|rtrimstr\([^()]*\))\s*)+\|?\s*$`)
	// the path an operator is given, as `.a.b[]?|` or `(.a.b//0)|`
	pathGiven = regexp.MustCompile(`(\.[A-Za-z0-9_.\[\]?"\\/-]*)\s*\)*\s*(//[^|()]*)?\)*\s*\|?\s*$`)
	lastKey   = regexp.MustCompile(`"([^"]+)"[\]\[?]*$|([A-Za-z0-9_-]+)[\]\[?0-9]*$`)
)

// givesMasked: what an operator that reads all it is given is handed, by the expression before it, can hold a masked
// value. Where no path says what that is, it is taken for the whole object.
func (p *maskedPlaces) givesMasked(before string) bool {
	before = strings.TrimRight(stringFilters.ReplaceAllString(before, "|"), " |")
	if open := listStart(before); open >= 0 { // [.a, .b]|@tsv reads .a and .b
		for _, element := range strings.Split(before[open+1:len(before)-1], ",") {
			if p.givesMasked(element) {
				return true
			}
		}
		return false
	}
	m := pathGiven.FindStringSubmatch(before)
	if m == nil {
		return true
	}
	key := lastKey.FindStringSubmatch(m[1])
	if key == nil {
		return true
	}
	name := key[1] + key[2]
	return p.keys[name] || p.above[name]
}

// listStart is where the list that ends the expression was opened, or -1 when it ends in no list made there.
func listStart(expression string) int {
	if !strings.HasSuffix(expression, "]") {
		return -1
	}
	depth := 0
	for i := len(expression) - 1; i >= 0; i-- {
		switch expression[i] {
		case ']':
			depth++
		case '[':
			depth--
		}
		if depth == 0 {
			if i == 0 || strings.IndexByte(" |(,", expression[i-1]) >= 0 {
				return i
			}
			return -1
		}
	}
	return -1
}

// readsMasked: the expression names a key that holds a masked value, goes through the entries of a map that has one,
// compares a map or a list that holds one, or hands one to an operator that reads everything.
func (p *maskedPlaces) readsMasked(expression string) bool {
	if len(p.keys) == 0 {
		return false
	}
	for _, at := range readsEverything.FindAllStringSubmatchIndex(expression, -1) {
		before := expression[:at[0]]
		if at[2] >= 0 { // `..`: the match starts with the character before it
			before = expression[:at[3]]
		} else if strings.HasSuffix(before, ".") {
			continue // a field of that name
		}
		if p.givesMasked(before) {
			return true
		}
	}
	for name := range p.above {
		compared := `(^|[^A-Za-z0-9_-])` + regexp.QuoteMeta(name) + `"?\]?(\[\])?\??\s*([=!]=|\|\s*(any|all)\b)`
		if name != "items" && regexp.MustCompile(compared).MatchString(expression) {
			return true
		}
	}
	for _, word := range expressionWord.FindAllString(expression, -1) {
		if strings.HasPrefix(word, `"`) {
			word = strings.Trim(word, `"`)
		}
		word = strings.ReplaceAll(word, `\`, "")
		if p.keys[word] {
			return true
		}
	}
	for name := range p.maps {
		if name == "" || name == "items" {
			continue
		}
		at := `(^|[^A-Za-z0-9_-])` + regexp.QuoteMeta(name) + `($|[^A-Za-z0-9_-])`
		entries := regexp.MustCompile(`(^|[^A-Za-z0-9_-])` + regexp.QuoteMeta(name) +
			`"?\]?\??(\s*//\s*\{\})?\)?\s*($|\[\s*([\]$.(]|[A-Za-z_])|\.\*|\|\s*(join|map|map_values|\.\[))|range[^}]*\b` +
			regexp.QuoteMeta(name) + `\b`)
		if entries.MatchString(expression) || allEntries.MatchString(expression) && regexp.MustCompile(at).MatchString(expression) {
			return true
		}
	}
	return false
}

// readsMaskedValues: the expression reads a value this call masked.
func readsMaskedValues(ctx context.Context, expression string) bool {
	masks, ok := ctx.Value(readMasksKey{}).(*readMasks)
	if !ok {
		return false
	}
	masks.mu.Lock()
	defer masks.mu.Unlock()
	return masks.places.readsMasked(expression)
}

func recordMaskedPlaces(ctx context.Context, masked string) {
	if masks, ok := ctx.Value(readMasksKey{}).(*readMasks); ok {
		masks.mu.Lock()
		defer masks.mu.Unlock()
		masks.places.add(masked)
	}
}
