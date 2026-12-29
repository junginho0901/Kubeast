package redact

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"
)

// JSON redacts text that is one JSON object or array, optionally after lines kubectl printed before it (warnings). The
// rules of Text see each string decoded, so a YAML document or a log line inside a string is masked as it would be
// alone, and the rules on object keys see each member. Only what the rules change is rewritten: other numbers, key order
// and spacing stay as they came. ok is false when s is not such text; the caller then uses Text.
func JSON(s string, o Options) (out string, st Stats, ok bool) {
	return JSONNumbered(s, o, nil)
}

// JSONNumbered is JSON numbering personal data with n (TextNumbered); nil starts a table for this text.
func JSONNumbered(s string, o Options, n *Numbers) (out string, st Stats, ok bool) {
	start := jsonStart(s)
	if start < 0 || !json.Valid([]byte(s[start:])) {
		return s, st, false
	}
	if o.reading == readBoth && o.Enabled {
		o.reading = readNow
		now, st, _ := JSONNumbered(s, o, n)
		o.reading, o.Numbered = readFloor, false
		floor, _, _ := JSONNumbered(s, o, nil)
		out, more := keepHidden(s, now, floor)
		st.add("key_name", more)
		if more > 0 && !json.Valid([]byte(out[jsonStart(out):])) { // a number behind a mark: today's rules read what 0.9.1's left
			o.reading = readNow
			out, st, _ = JSONNumbered(floor, o, n)
		}
		return out, st, true
	}
	if n == nil {
		n = &Numbers{}
	}
	head, headStats := TextNumbered(s[:start], o, n)
	st.merge(headStats)
	// PII runs once over the whole text below: one address keeps one placeholder across strings.
	each := o
	each.PII = false
	w := jsonRewriter{src: s, opts: each, st: &st}
	w.value(start, jsonValueEnd(s, start), false)
	w.out.WriteString(s[w.pos:])
	return head + redactPII(w.out.String()[start:], o, &st, n), st, true
}

func (s *Stats) merge(other Stats) {
	for k, n := range other.Kinds {
		s.add(k, n)
	}
}

// jsonStart is where the JSON part of s starts, or -1: the first character, or the start of the first line that opens
// an object or an array.
func jsonStart(s string) int {
	first := len(s) - len(strings.TrimLeft(s, " \t\r\n"))
	if first < len(s) && (s[first] == '{' || s[first] == '[') {
		return first
	}
	for i := 0; i < len(s)-1; i++ {
		if s[i] == '\n' && (s[i+1] == '{' || s[i+1] == '[') {
			return i + 1
		}
	}
	return -1
}

// jsonRewriter copies src to out, replacing the strings the rules change; src[:pos] has been copied. It runs on text
// json.Valid has accepted, so every value ends where jsonValueEnd says.
type jsonRewriter struct {
	src  string
	out  strings.Builder
	pos  int
	opts Options
	st   *Stats
	// inside an Alertmanager configuration's `receivers` list (amReceivers) and inside one `*_configs` item or `global`
	// (amConfig), where the keys alertmanager.go names hold secret strings
	amReceivers, amConfig bool
	// inside an `http_headers` object of that configuration, where `secrets` lists a header's secret values
	amHeaders bool
	// inside its `tracing` section, where only an http_headers' secrets are read
	amTracing bool
	// what a command's arguments are replaced with, by where each stands, and the lists already read as arguments
	masked map[int]string
	read   map[int]bool
}

// maskHeaderSecrets masks a `secrets` value under an Alertmanager `http_headers` object: each item of the list.
func (w *jsonRewriter) maskHeaderSecrets(start, end int) {
	items := [][2]int{{start, end}}
	if w.src[start] == '[' {
		items = w.elements(start, end)
	}
	for _, e := range items {
		value, isString := w.stringOf(e[0], e[1])
		if w.src[e[0]] == 'n' || isString && (value == "" || value == alertmanagerPlaceholder) {
			continue
		}
		w.replace(e[0], e[1], `"`+alertmanagerPlaceholder+`"`)
		if value != amOwnPlaceholder {
			w.st.add("alertmanager", 1)
		}
	}
}

func (w *jsonRewriter) replace(start, end int, text string) {
	w.out.WriteString(w.src[w.pos:start])
	w.out.WriteString(text)
	w.pos = end
}

func (w *jsonRewriter) skipSpace(i int) int {
	for i < len(w.src) && isJSONSpace(w.src[i]) {
		i++
	}
	return i
}

func (w *jsonRewriter) value(start, end int, secret bool) {
	switch w.src[start] {
	case '{':
		w.object(start, end, secret)
	case '[':
		es := w.elements(start, end)
		if w.opts.reading != readFloor && w.opts.on("key_name") && !w.read[start] {
			w.readList(start, es)
		}
		for _, e := range es {
			if replacement, ok := w.masked[e[0]]; ok {
				// the other rules still read the rest of the argument
				out, st := Text(replacement, w.opts)
				w.replace(e[0], e[1], jsonString(out))
				w.st.merge(st)
				continue
			}
			w.value(e[0], e[1], secret)
		}
	case '"':
		w.text(start, end)
	}
}

type jsonMember struct {
	key                string
	keyStart, keyEnd   int
	valueStart, valEnd int
}

func (w *jsonRewriter) members(start, end int) []jsonMember {
	var ms []jsonMember
	i := w.skipSpace(start + 1)
	for i < end-1 {
		m := jsonMember{keyStart: i, keyEnd: jsonValueEnd(w.src, i)}
		m.key = decodeJSONString(w.src[m.keyStart:m.keyEnd])
		i = w.skipSpace(m.keyEnd)
		m.valueStart = w.skipSpace(i + 1) // past the colon
		m.valEnd = jsonValueEnd(w.src, m.valueStart)
		ms = append(ms, m)
		i = w.skipSpace(m.valEnd)
		if i < end-1 && w.src[i] == ',' {
			i = w.skipSpace(i + 1)
		}
	}
	return ms
}

func (w *jsonRewriter) elements(start, end int) [][2]int {
	var es [][2]int
	i := w.skipSpace(start + 1)
	for i < end-1 {
		e := jsonValueEnd(w.src, i)
		es = append(es, [2]int{i, e})
		i = w.skipSpace(e)
		if i < end-1 && w.src[i] == ',' {
			i = w.skipSpace(i + 1)
		}
	}
	return es
}

func (w *jsonRewriter) stringOf(start, end int) (string, bool) {
	if w.src[start] != '"' {
		return "", false
	}
	return decodeJSONString(w.src[start:end]), true
}

func (w *jsonRewriter) object(start, end int, secret bool) {
	ms := w.members(start, end)
	envSecret, name := "", ""
	secretList := false
	hasReceivers := false
	for _, m := range ms {
		if m.key == "receivers" && w.src[m.valueStart] == '[' {
			hasReceivers = true
		}
		value, isString := w.stringOf(m.valueStart, m.valEnd)
		if m.key == "kind" && isString && value == "Secret" {
			secret = true
		}
		if m.key == "kind" && isString && value == "SecretList" {
			secretList = true
		}
		if m.key == "name" && isString {
			name = value
		}
		if m.key == "name" && isString && w.opts.on("key_name") && keyIsSensitive(value) {
			envSecret = value // a container env entry: the key is "value", so the name decides
		}
	}
	if w.opts.reading != readFloor && w.opts.on("key_name") {
		w.readCommand(ms)
	}
	for _, m := range ms {
		w.text(m.keyStart, m.keyEnd)
		if w.opts.reading != readFloor {
			w.memberList(m)
		}
		value, isString := w.stringOf(m.valueStart, m.valEnd)
		isNumber := startsNumber(w.src[m.valueStart])
		if isNumber {
			value = w.src[m.valueStart:m.valEnd]
		}
		lastApplied, lastAppliedStats, lastAppliedChanged := "", Stats{}, false
		if m.key == lastAppliedName && isString && !secret {
			if red, st2, ok := redactJSONValue(value, w.opts); ok && red != value {
				lastApplied, lastAppliedStats, lastAppliedChanged = red, st2, true
			}
		}
		switch {
		case lastAppliedChanged:
			w.replace(m.valueStart, m.valEnd, jsonString(lastApplied))
			w.st.merge(lastAppliedStats)
		case secret && secretValueFields[m.key]:
			w.secretField(m.valueStart, m.valEnd)
		case secret && m.key == lastAppliedName && !isPlaceholderValue(value):
			w.replace(m.valueStart, m.valEnd, `"`+secretPlaceholder+`"`)
			w.st.add("secret", 1)
		case w.opts.reading != readFloor && isString && (w.member(m.key, m, value) || m.key == "value" && name != "" && w.member(name, m, value)):
		case w.amHeaders && m.key == "secrets":
			w.maskHeaderSecrets(m.valueStart, m.valEnd)
		case w.amConfig && m.key == "proxy_connect_header" && w.src[m.valueStart] == '{':
			for _, h := range w.members(m.valueStart, m.valEnd) {
				w.maskHeaderSecrets(h.valueStart, h.valEnd)
			}
		case w.amConfig && w.opts.on("key_name") && isString && value != "" && value != alertmanagerPlaceholder && amKeyIsSecret(m.key):
			w.replace(m.valueStart, m.valEnd, `"`+alertmanagerPlaceholder+`"`)
			if value != amOwnPlaceholder {
				w.st.add("alertmanager", 1)
			}
		case w.opts.on("key_name") && holdsCredential(m.key, value, isString, isNumber):
			w.replace(m.valueStart, m.valEnd, jsonString("<REDACTED:"+m.key+">"))
			w.st.add("key_name", 1)
		case m.key == "value" && envSecret != "" && holdsCredential(envSecret, value, isString, isNumber):
			w.replace(m.valueStart, m.valEnd, jsonString("<REDACTED:"+envSecret+">"))
			w.st.add("key_name", 1)
		case w.opts.on("key_name") && w.src[m.valueStart] == '[' && keyIsSensitive(m.key):
			w.credentialList(m.key, m.valueStart, m.valEnd, secret)
		case secretList && m.key == "items" && w.src[m.valueStart] == '[':
			for _, e := range w.elements(m.valueStart, m.valEnd) {
				w.value(e[0], e[1], secret || w.src[e[0]] == '{' && !w.hasKind(e[0], e[1]))
			}
		default:
			prevReceivers, prevConfig, prevHeaders, prevTracing := w.amReceivers, w.amConfig, w.amHeaders, w.amTracing
			if (w.amConfig || w.amTracing) && normalizeKey(m.key) == "http_headers" {
				w.amHeaders = true
			}
			if w.opts.on("key_name") {
				switch first := w.src[m.valueStart]; {
				case m.key == "receivers" && first == '[':
					w.amReceivers = true
				case (m.key == "global" || m.key == "event_recorder") && first == '{' && hasReceivers:
					w.amConfig = true
				case m.key == "tracing" && first == '{' && hasReceivers:
					w.amTracing = true
				case w.amReceivers && first == '[' && amIsConfigs(m.key):
					w.amConfig = true
				}
			}
			w.value(m.valueStart, m.valEnd, secret)
			w.amReceivers, w.amConfig, w.amHeaders, w.amTracing = prevReceivers, prevConfig, prevHeaders, prevTracing
		}
	}
}

// stringsOf is the elements of a list that holds only strings, as far as they have been masked.
func (w *jsonRewriter) stringsOf(es [][2]int) ([]string, bool) {
	items := make([]string, len(es))
	for i, e := range es {
		value, ok := w.stringOf(e[0], e[1])
		if !ok {
			return nil, false
		}
		if masked, ok := w.masked[e[0]]; ok {
			value = masked
		}
		items[i] = value
	}
	return items, true
}

// readArguments records what the arguments of the list at start become.
func (w *jsonRewriter) readArguments(start int, es [][2]int, items []string, programs map[string]bool) {
	if w.read == nil {
		w.read, w.masked = map[int]bool{}, map[int]string{}
	}
	w.read[start] = true
	for i, value := range maskArguments(items, programs, w.st) {
		if value != items[i] {
			w.masked[es[i][0]] = value
		}
	}
}

// readList reads a list of strings with a flag in it as arguments.
func (w *jsonRewriter) readList(start int, es [][2]int) {
	items, ok := w.stringsOf(es)
	if !ok || !slices.ContainsFunc(items, func(a string) bool { return strings.HasPrefix(a, "-") }) {
		return
	}
	w.readArguments(start, es, items, programsOf(items, map[string]bool{}))
}

// readCommand reads the command and args of a container together.
func (w *jsonRewriter) readCommand(ms []jsonMember) {
	type list struct {
		start int
		es    [][2]int
		items []string
	}
	var lists []list
	programs := map[string]bool{}
	for _, m := range ms {
		if (m.key != "command" && m.key != "args") || w.src[m.valueStart] != '[' {
			continue
		}
		es := w.elements(m.valueStart, m.valEnd)
		if items, ok := w.stringsOf(es); ok {
			lists = append(lists, list{m.valueStart, es, items})
			programsOf(items, programs)
		}
	}
	for _, l := range lists {
		w.readArguments(l.start, l.es, l.items, programs)
	}
}

// member masks what a string says by where it stands (maskMember), with the other rules over the rest of it.
func (w *jsonRewriter) member(name string, m jsonMember, value string) bool {
	masked := maskMember(name, value, w.opts, w.st)
	if masked == value {
		return false
	}
	out, st := Text(masked, w.opts)
	w.replace(m.valueStart, m.valEnd, jsonString(out))
	w.st.merge(st)
	return true
}

// hasKind: an object of a typed list with a kind of its own; without one kubectl reads it as the list's (itemIsSecret).
func (w *jsonRewriter) hasKind(start, end int) bool {
	for _, m := range w.members(start, end) {
		if value, isString := w.stringOf(m.valueStart, m.valEnd); m.key == "kind" && isString && value != "" {
			return true
		}
	}
	return false
}

func startsNumber(c byte) bool { return c == '-' || (c >= '0' && c <= '9') }

// credentialList masks each item of a list under a credential's key. A mapping in it has its own keys.
func (w *jsonRewriter) credentialList(key string, start, end int, secret bool) {
	for _, e := range w.elements(start, end) {
		value, isString := w.stringOf(e[0], e[1])
		isNumber := startsNumber(w.src[e[0]])
		if isNumber {
			value = w.src[e[0]:e[1]]
		}
		if holdsCredential(key, value, isString, isNumber) {
			w.replace(e[0], e[1], jsonString("<REDACTED:"+key+">"))
			w.st.add("key_name", 1)
			continue
		}
		w.value(e[0], e[1], secret)
	}
}

// secretField masks one field holding a Secret's values: each value of an object, keys kept; anything else whole.
func (w *jsonRewriter) secretField(start, end int) {
	switch raw := w.src[start:end]; {
	case raw == "null" || raw == `""`:
	case raw[0] == '{':
		for _, m := range w.members(start, end) {
			w.text(m.keyStart, m.keyEnd)
			if value, isString := w.stringOf(m.valueStart, m.valEnd); isString && isPlaceholderValue(value) {
				continue
			}
			w.replace(m.valueStart, m.valEnd, `"`+secretPlaceholder+`"`)
			w.st.add("secret", 1)
		}
	default:
		w.replace(start, end, `"`+secretPlaceholder+`"`)
		w.st.add("secret", 1)
	}
}

func isPlaceholderValue(v string) bool { return strings.HasPrefix(v, "<REDACTED") }

// text runs the rules of Text on one string and rewrites it if they change it.
func (w *jsonRewriter) text(start, end int) {
	s := decodeJSONString(w.src[start:end])
	out, st := Text(s, w.opts)
	if out != s {
		w.replace(start, end, jsonString(out))
	}
	w.st.merge(st)
}

func decodeJSONString(lit string) string {
	if !strings.Contains(lit, `\`) {
		return lit[1 : len(lit)-1]
	}
	var s string
	_ = json.Unmarshal([]byte(lit), &s)
	return s
}

// jsonString encodes s as a JSON string, leaving < and > as they are: the placeholders stay readable.
func jsonString(s string) string {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(s)
	return strings.TrimSuffix(b.String(), "\n")
}

// memberList reads a header given as a list of strings, item by item.
func (w *jsonRewriter) memberList(m jsonMember) {
	if !namesHeader(m.key) || w.src[m.valueStart] != '[' {
		return
	}
	es := w.elements(m.valueStart, m.valEnd)
	for _, e := range es {
		held, ok := w.stringOf(e[0], e[1])
		if !ok {
			continue
		}
		if masked := maskMember(m.key, held, w.opts, w.st); masked != held {
			if w.masked == nil {
				w.read, w.masked = map[int]bool{}, map[int]string{}
			}
			w.masked[e[0]] = masked
		}
	}
}
