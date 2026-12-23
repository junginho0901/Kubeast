package redact

import (
	"regexp"
	"slices"
	"strings"
)

// A header's secret values. A block list whose items each end on their line and a list or a scalar written whole on one
// line are read value by value. A bracketed, quoted or flow value that goes on is read to its own end, and the text
// after that end stays. What has no end (a cut text) is masked with every line of its value. Reading past a line is
// bounded by a budget over the whole text, so the time grows with its length. Python twin: app/services/redact.py
// `_am_header_secrets`.

// amQuoted: the end of the quoted scalar that opens at s[i]; a doubled quote in single quotes and `\"` in double ones are
// inside it.
func amQuoted(s string, i int) (int, bool) {
	q := s[i]
	for i++; i < len(s); i++ {
		switch {
		case q == '"' && s[i] == '\\':
			i++
		case s[i] == q:
			if q == '\'' && i+1 < len(s) && s[i+1] == '\'' {
				i++
				continue
			}
			return i + 1, true
		}
	}
	return 0, false
}

// amItem: the end of the quoted or plain scalar at s[i]. A plain one ends at a comment or at one of stops.
func amItem(s string, i int, stops string) (int, bool) {
	if i >= len(s) {
		return 0, false
	}
	if s[i] == '"' || s[i] == '\'' {
		return amQuoted(s, i)
	}
	if strings.IndexByte("[]{},#&*!|>%@`", s[i]) >= 0 {
		return 0, false
	}
	for ; i < len(s); i++ {
		if strings.IndexByte(stops, s[i]) >= 0 || s[i] == '#' && (s[i-1] == ' ' || s[i-1] == '\t') {
			break
		}
	}
	return i, true
}

func amSkip(s string, i int) int {
	for i < len(s) && (s[i] == ' ' || s[i] == '\t') {
		i++
	}
	return i
}

// amCleanValue: the length of the value s starts with, when it is a one-line list of such scalars or one such scalar
// and only a comment follows it (in a flow collection also `,`, `}` or `]`).
func amCleanValue(s string, flow bool) (int, bool) {
	stops := ""
	if flow {
		stops = ",[]{}"
	}
	n, ok := 0, false
	if strings.HasPrefix(s, "[") {
		for i := 1; ; i++ {
			if i = amSkip(s, i); i < len(s) && s[i] == ']' {
				n, ok = i+1, true
				break
			}
			j, item := amItem(s, i, ",[]{}")
			if !item {
				break
			}
			if i = amSkip(s, j); i < len(s) && s[i] == ']' {
				n, ok = i+1, true
			}
			if i >= len(s) || s[i] != ',' {
				break
			}
		}
	} else {
		n, ok = amItem(s, 0, stops)
	}
	if !ok {
		return 0, false
	}
	j := amSkip(s, n)
	if j == len(s) || s[j] == '#' && (s[j-1] == ' ' || s[j-1] == '\t') || flow && strings.IndexByte(",}]", s[j]) >= 0 {
		return n, true
	}
	return 0, false
}

// amMarkFor is what takes the place of a value that starts as v does.
func amMarkFor(v string) string {
	if strings.HasPrefix(v, "[") {
		return "[" + alertmanagerPlaceholder + "]"
	}
	return alertmanagerPlaceholder
}

// amCountValue counts a value written over. Only Alertmanager's own marks are not counted as hidden; a value that
// holds another rule's mark may hold more than that.
func amCountValue(v string, c *amCount) {
	rest := v
	if strings.HasPrefix(v, "[") {
		rest = strings.NewReplacer(`"`, "", "'", "", ",", "", "[", "", "]", "", " ", "", "\t", "").Replace(v)
	}
	if strings.ReplaceAll(rest, amOwnPlaceholder, "") == "" {
		c.own++
	} else {
		c.counted++
	}
}

// amSpot is a place in the text: a line and a column.
type amSpot struct{ line, col int }

// amOpens: whether the quote at s[i] starts a quoted scalar in a flow collection; prev and before are the last two
// characters that are not blanks. A colon inside a plain scalar, `a:'b`, starts none.
func amOpens(s string, i int, prev, before byte) bool {
	if strings.IndexByte("[{,?", prev) >= 0 {
		return true
	}
	return prev == ':' && (i == 0 || s[i-1] == ' ' || s[i-1] == '\t' || strings.IndexByte(`"'}]`, before) >= 0)
}

// amScan: where the flow value that starts at first[col] ends: past its closing bracket or quote, or, for a plain
// scalar, at the `,`, `}` or `]` after it. first is the text of line li; the lines after it are read from lines. It
// stops, with no end, at a document marker and when the budget is used up.
func amScan(first string, lines []string, li, col int, budget *int) (amSpot, bool) {
	var quote, before byte
	prev := byte('{')
	depth := 0
	for j := li; j == li || j < len(lines); j++ {
		s, from := first, col
		if j != li {
			s, from = strings.TrimSuffix(lines[j], "\r"), 0
			if quote == 0 && (strings.HasPrefix(s, "---") || strings.HasPrefix(s, "...")) {
				break
			}
		}
		if *budget -= len(s) - from + 1; *budget < 0 {
			break
		}
		for i := from; i < len(s); i++ {
			ch := s[i]
			if quote != 0 {
				switch {
				case quote == '"' && ch == '\\':
					i++
				case ch == quote:
					if quote == '\'' && i+1 < len(s) && s[i+1] == '\'' {
						i++
						continue
					}
					quote, before, prev = 0, prev, ch
					if depth == 0 {
						return amSpot{j, i + 1}, true
					}
				}
				continue
			}
			if ch == '#' && (i == 0 || s[i-1] == ' ' || s[i-1] == '\t') {
				break
			}
			switch {
			case (ch == '"' || ch == '\'') && amOpens(s, i, prev, before):
				quote = ch
				continue
			case ch == '[' || ch == '{':
				depth++
			case ch == ']' || ch == '}':
				if depth == 0 {
					return amSpot{j, i}, true
				}
				if depth--; depth == 0 {
					return amSpot{j, i + 1}, true
				}
			case ch == ',' && depth == 0:
				return amSpot{j, i}, true
			}
			if ch != ' ' && ch != '\t' {
				before, prev = prev, ch
			}
		}
	}
	return amSpot{}, false
}

// amFlowClose: the index of the bracket that closes the flow collection opening at s[i], when it closes on this line.
func amFlowClose(s string, i int) (int, bool) {
	budget := len(s) + 1
	end, ok := amScan(s, nil, 0, i, &budget)
	if !ok || end.col == 0 || s[end.col-1] != ']' && s[end.col-1] != '}' {
		return 0, false
	}
	return end.col - 1, true
}

// amStarts says where a flow collection can open outside any other: at the start of a line, or behind a key's `:` or a
// list's `-`, anchors and tags aside. Anywhere else the bracket is part of a plain scalar. It reads the line once,
// forward, so it is asked about places in order.
type amStarts struct {
	s        string
	closes   bool // the line starts with `,`, `]` or `}`
	at       int  // the line is read up to here
	run, end int  // the last run of letters before at
	opens    bool // whether a collection can open where that run starts
}

func newStarts(s string) amStarts {
	t := strings.TrimLeft(s, " \t")
	return amStarts{s: s, closes: t != "" && strings.IndexByte(",]}", t[0]) >= 0}
}

// open reports whether a collection can open at s[i].
func (a *amStarts) open(i int) bool {
	for ; a.at < i; a.at++ {
		if c := a.s[a.at]; c == ' ' || c == '\t' {
			continue
		}
		if a.at == 0 || a.s[a.at-1] == ' ' || a.s[a.at-1] == '\t' {
			a.opens, a.run = a.behind(a.at), a.at
		}
		a.end = a.at + 1
	}
	return a.behind(i)
}

// behind answers for s[i] from what was read before it.
func (a *amStarts) behind(i int) bool {
	s, j := a.s, a.end
	if j == 0 {
		return true
	}
	if s[a.run] == '&' || s[a.run] == '!' {
		return a.opens
	}
	switch s[j-1] {
	case ':':
		return j < i || (j > 1 && (s[j-2] == '"' || s[j-2] == '\''))
	case '-', '?':
		return j < i
	case ',':
		return a.closes
	}
	return false
}

// amBrackets reads the brackets of one line: those left open, as the closers they need, and where the outermost of them
// stands.
func amBrackets(s string) (closers []byte, at int) {
	var before byte
	prev := byte('{')
	at = -1
	starts := newStarts(s)
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if ch == '#' && (i == 0 || s[i-1] == ' ' || s[i-1] == '\t') {
			break
		}
		switch {
		case (ch == '"' || ch == '\'') && (amOpens(s, i, prev, before) || prev == '-'):
			end, ok := amQuoted(s, i)
			if !ok {
				end = len(s) // the quoted scalar goes on; what stands before it is open
			}
			i = end - 1
		case (ch == '{' || ch == '[') && (len(closers) > 0 || starts.open(i)):
			if len(closers) == 0 {
				at = i
			}
			closers = append(closers, ch+2) // `]` is `[`+2 and `}` is `{`+2
		case (ch == '}' || ch == ']') && len(closers) > 0:
			closers = closers[:len(closers)-1]
		}
		if s[i] != ' ' && s[i] != '\t' {
			before, prev = prev, s[i]
		}
	}
	if len(closers) == 0 {
		return nil, -1
	}
	return closers, at
}

// amClosers: the brackets that would close the flow collections s leaves open.
func amClosers(s string) string {
	closers, _ := amBrackets(s)
	slices.Reverse(closers)
	return string(closers)
}

// amProps: where the value at s[i] starts behind its `&anchor`s and `!tag`s, and the anchors, which stay.
func amProps(s string, i int) (int, string) {
	anchors := ""
	for i < len(s) && (s[i] == '&' || s[i] == '!') {
		j := i
		for j < len(s) && strings.IndexByte(" \t,[]{}", s[j]) < 0 {
			j++
		}
		next := amSkip(s, j)
		if s[i] == '&' {
			anchors += s[i:j] + " "
		}
		i = next
	}
	return i, anchors
}

// amValueStart: what stands before a line's value: the indent, the dashes, a key and the opening brackets.
var amValueStart = regexp.MustCompile(`^[ \t]*(?:-[ \t]+)*(?:(?:[^"'{}\[\]: \t\-]|-[^"'{}\[\]: \t])[^"'{}\[\]:]*:[ \t]+)?[\[{ \t]*`)

// amOpenQuote: the quote of a quoted scalar that starts s's value and does not close on it, or 0.
func amOpenQuote(s string) byte {
	v := s[len(amValueStart.FindString(s)):]
	if v == "" || v[0] != '"' && v[0] != '\'' {
		return 0
	}
	if _, closed := amQuoted(v, 0); closed {
		return 0
	}
	return v[0]
}

// amValueTail: the last line of the value of a key at column base that goes on under line i, and whether any of those
// lines is more than a comment. dashes: list items at the key's own column belong to it. quote: the quote the value
// left open on line i; a quoted scalar is read to its closing quote whatever the columns of its lines.
func amValueTail(lines []string, i, base int, dashes bool, quote byte) (end int, content bool) {
	end = i
	literal := -1 // the indent of a block scalar's header, while its lines are read: a quote there opens nothing
	if amBlockHeader(lines[i]) {
		literal = amIndent(lines[i])
	}
	opens := amValueMayFollow(lines[i]) // whether a value may start on the next line with nothing before it
	for j := i + 1; j < len(lines); j++ {
		l := strings.TrimSuffix(lines[j], "\r")
		if literal >= 0 && quote == 0 {
			if strings.TrimSpace(l) == "" {
				continue
			}
			if amIndent(l) > literal && amIndent(l) > base {
				end, content = j, true
				continue
			}
			literal = -1
		}
		if quote != 0 {
			end, content = j, true
			if _, closed := amQuoted(string(quote)+l, 0); closed {
				quote = 0
			}
			continue
		}
		t := strings.TrimSpace(l)
		if t == "" {
			continue
		}
		ind := amIndent(l)
		if t[0] == '#' && ind <= base {
			continue // a comment there ends nothing
		}
		closer := ind == base && (t[0] == ']' || t[0] == '}')
		if ind <= base && !closer && !(dashes && ind == base && amDash(t)) {
			break
		}
		end = j
		if t[0] != '#' {
			content = true
			// a line that only goes on a plain scalar may start with a quote
			if start := strings.TrimLeft(t, "[{ \t"); opens || start == "" || start[0] != '"' && start[0] != '\'' {
				quote = amOpenQuote(l)
			}
			opens = amValueMayFollow(l)
			if amBlockHeader(l) {
				literal = ind
			}
		}
		if closer {
			break
		}
	}
	return end, content
}

// amValueMayFollow: whether the line ends where a value is still to come.
func amValueMayFollow(line string) bool {
	if at := strings.Index(line, " #"); at >= 0 {
		line = line[:at]
	}
	f := strings.Fields(line)
	if len(f) == 0 {
		return true
	}
	last := f[len(f)-1]
	return last == "-" || last == "?" || last[0] == '&' || last[0] == '!' || strings.IndexByte(":,[{", last[len(last)-1]) >= 0
}

// amBlockHeader: whether the line ends in a block scalar's header, `key: |-` or `- >2`.
func amBlockHeader(line string) bool {
	if at := strings.Index(line, " #"); at >= 0 {
		line = line[:at]
	}
	f := strings.Fields(line)
	if len(f) < 2 || f[len(f)-1][0] != '|' && f[len(f)-1][0] != '>' || strings.Trim(f[len(f)-1][1:], "-+0123456789") != "" {
		return false
	}
	before := f[len(f)-2]
	return before == "-" || strings.HasSuffix(before, ":") || before[0] == '&' || before[0] == '!'
}

// amFlowBase is the column the further lines of a flow collection on this line stand deeper than.
func amFlowBase(line string) int {
	l := strings.TrimSuffix(line, "\r")
	t := strings.TrimLeft(l, " \t")
	for strings.HasPrefix(t, "- ") {
		t = strings.TrimLeft(t[1:], " \t")
	}
	if strings.HasPrefix(t, "{") || strings.HasPrefix(t, "[") {
		return amIndent(l)
	}
	return len(l) - len(t)
}

// amAfterValue: what may follow, on its line, a bracketed or quoted value of a block key: the closers and the next key of
// the flow collection the line stands in.
var amAfterValue = regexp.MustCompile(`^[ \t]*(?:[}\]][ \t]*)*(?:,[ \t]*(?:["']?[^ \t"'{}\[\],:]+["']?[ \t]*:.*)?)?(?:#.*)?$`)

// amBracketed: whether s[i] starts a collection or a quoted scalar.
func amBracketed(s string, i int) bool { return i < len(s) && strings.IndexByte("[{\"'", s[i]) >= 0 }

// amHeaderBlock masks a value written under its key's line, at column keyCol: the lines that take its place, the last
// line of the input they stand for and whether a value is written there.
func amHeaderBlock(lines []string, i, keyCol int, c *amCount) (under []string, end int, found bool) {
	first := i + 1
	for first < len(lines) && amBlank(strings.TrimSuffix(lines[first], "\r")) {
		first++
	}
	if first == len(lines) || !amInside(strings.TrimSuffix(lines[first], "\r"), keyCol) {
		return nil, i, false
	}
	head := strings.TrimSuffix(lines[first], "\r")
	trimmed := strings.TrimLeft(head, " \t")
	pad := head[:len(head)-len(trimmed)]
	end, _ = amValueTail(lines, i, keyCol, true, 0)
	plain := true
	for j := first; j <= end && plain; j++ {
		l := strings.TrimSuffix(lines[j], "\r")
		t := strings.TrimSpace(l)
		if amBlank(l) {
			continue
		}
		ok := amIndent(l) == len(pad) && len(t) > 2 && t[0] == '-' && (t[1] == ' ' || t[1] == '\t')
		if ok {
			v := strings.TrimSpace(t[1:])
			_, ok = amCleanValue(v, false)
			ok = ok && v[0] != '['
		}
		plain = ok
	}
	if plain {
		for j := i + 1; j <= end; j++ {
			l := strings.TrimSuffix(lines[j], "\r")
			if amBlank(l) {
				under = append(under, amCommented(l, true, c)+amCR(lines[j]))
				continue
			}
			if v := strings.TrimSpace(strings.TrimSpace(l)[1:]); v != alertmanagerPlaceholder {
				amCountValue(v, c)
			}
			under = append(under, pad+"- "+alertmanagerPlaceholder+amCR(lines[j]))
		}
		return under, end, true
	}
	for j := i + 1; j < first; j++ {
		under = append(under, amCommented(strings.TrimSuffix(lines[j], "\r"), true, c)+amCR(lines[j]))
	}
	if amDash(trimmed) {
		return append(under, amHeaderItems(lines, first, end, pad, c)...), end, true
	}
	// a collection or a quoted scalar is read to its own end, whatever the columns of its lines
	if vs, anchors := amProps(trimmed, 0); amBracketed(trimmed, vs) {
		if e, ok := amScan(head, lines, first, len(pad)+vs, &c.scan); ok && e.line >= end {
			tail := strings.TrimSuffix(lines[e.line], "\r")[e.col:]
			if amAfterValue.MatchString(tail) {
				mark := amMarkFor(trimmed[vs:])
				if e.line == first {
					value := head[len(pad)+vs : e.col]
					if value == mark || value == "[]" {
						return nil, i, true
					}
					amCountValue(value, c)
				} else {
					c.counted++
				}
				return append(under, pad+anchors+mark+tail+amCR(lines[e.line])), e.line, true
			}
		}
	}
	value, tail := trimmed, ""
	if n, ok := amCleanValue(trimmed, false); ok && end == first {
		value = strings.TrimRight(trimmed[:n], " \t")
		tail = trimmed[len(value):]
	}
	mark := amMarkFor(value)
	if end == first && (value == mark || value == "[]") {
		return nil, i, true
	}
	amCountValue(value, c)
	return append(under, pad+mark+tail+amCR(lines[end])), end, true
}

// amHeaderItems masks a block list whose items start at column len(pad) on lines[first:end+1], one mark an item: a
// save puts each value back where its mark stands, so the list keeps its length. The lines that go on an item go with it.
func amHeaderItems(lines []string, first, end int, pad string, c *amCount) (under []string) {
	for j := first; j <= end; j++ {
		l := strings.TrimSuffix(lines[j], "\r")
		t := strings.TrimSpace(l)
		if amBlank(l) {
			under = append(under, amCommented(l, true, c)+amCR(lines[j]))
			continue
		}
		if amIndent(l) != len(pad) || !amDash(t) {
			continue
		}
		e, _ := amValueTail(lines[:end+1], j, len(pad), false, amOpenQuote(l))
		value := strings.TrimSpace(t[1:])
		if vs, _ := amProps(value, 0); amBracketed(value, vs) {
			if close, ok := amScan(l, lines, j, len(l)-len(value)+vs, &c.scan); ok && close.line <= end {
				e = max(e, close.line)
			}
		}
		if n, ok := amCleanValue(value, false); ok && e == j {
			value = strings.TrimRight(value[:n], " \t")
		}
		mark := amMarkFor(value)
		if e == j && value != mark {
			amCountValue(value, c)
		} else if e > j {
			c.counted++
		}
		under = append(under, pad+"- "+mark+amCR(lines[e]))
		j = e
	}
	return under
}

// amHeaderSecrets masks the values of the keys keyRe finds on lines[i]. out is what takes the line's place, under the
// lines that follow it, end the last line of the input both stand for. cr becomes the line end of that line when out
// took it in. spans are the parts of the line whose keys are read, in order: {from, -1} is from that column to the end,
// {from, until} a flow collection that closes at until. inFlow: the line is inside a collection opened above.
//
// When a value ends on a later line, out stops at its mark, end is that line and tail the column behind the value there
// (else -1): the caller reads the rest of that line as a line of its own and writes it after out.
func amHeaderSecrets(lines []string, i int, line string, keyRe *regexp.Regexp, spans [][2]int, inFlow bool, cr *string, c *amCount) (out string, under []string, end, tail int) {
	end = i
	var keys [][5]int // the key's match, its group 1 and the until of its span
	for _, span := range spans {
		from, limit := span[0], len(line)
		if span[1] >= 0 {
			limit = span[1]
		}
		for _, m := range keyRe.FindAllStringSubmatchIndex(line[from:limit], -1) {
			keys = append(keys, [5]int{from + m[0], from + m[1], from + m[2], from + m[3], span[1]})
		}
	}
	if keys == nil {
		return line, nil, end, -1
	}
	flowAt := strings.IndexAny(line, "{,")
	var b strings.Builder
	done := 0 // line[:done] is in b
	for _, key := range keys {
		at, after, group, keyCol, until := key[0], key[1], key[2], key[3], key[4]
		if at < done {
			continue // inside a value already masked
		}
		for line[after-1] == ' ' || line[after-1] == '\t' {
			after--
		}
		block := !inFlow && group == 0 && (flowAt < 0 || flowAt >= keyCol)
		start := amSkip(line, after)
		empty := start == len(line) || line[start] == '#'
		vs, anchors := start, ""
		if !empty {
			vs, anchors = amProps(line, start)
		}
		bare := vs == len(line) || line[vs] == '#'
		if block && bare {
			u, e, found := amHeaderBlock(lines, end, keyCol, c)
			if found {
				under, end = u, e
				break
			}
		}
		if bare {
			vs, anchors = start, "" // `!word` or `&word` alone may be the value itself
		}
		// goesOn: a block key's value has more lines under this one
		goesOn := func() bool {
			if !block {
				return false
			}
			_, more := amValueTail(lines, end, keyCol, false, 0)
			return more
		}
		if !empty {
			if size, ok := amCleanValue(line[vs:], !block); ok {
				// in a flow collection a plain scalar with nothing behind it may go on
				whole := block || amBracketed(line, vs) || strings.IndexByte(",}]", amByte(line, amSkip(line, vs+size))) >= 0
				if whole && !goesOn() {
					value := strings.TrimRight(line[vs:vs+size], " \t")
					if value != amMarkFor(value) && value != "[]" {
						amCountValue(value, c)
						b.WriteString(line[done:start])
						b.WriteString(anchors + amMarkFor(value))
						done = vs + len(value)
					}
					continue
				}
			}
		}
		// a collection, a quoted scalar or a flow value is read to its own end
		if !empty && (!block || amBracketed(line, vs)) || empty && !block {
			from, col, text := end, vs, line
			if empty {
				for from = end + 1; from < len(lines) && amBlank(strings.TrimSuffix(lines[from], "\r")); from++ {
				}
				if from < len(lines) {
					text = strings.TrimSuffix(lines[from], "\r")
					col = amSkip(text, 0)
				}
			}
			if from < len(lines) && col < len(text) && strings.IndexByte(",}]", text[col]) < 0 {
				if e, ok := amScan(text, lines, from, col, &c.scan); ok {
					closing := line
					if e.line != end {
						closing = strings.TrimSuffix(lines[e.line], "\r")
					}
					tail := closing[e.col:]
					tagged := vs > start && e.line == end && (closing[e.col-1] == ']' || closing[e.col-1] == '}')
					fits := !block || tagged || amAfterValue.MatchString(tail)
					if fits && e.line == end && block && !tagged {
						if t := strings.TrimSpace(tail); (t == "" || t[0] == '#') && goesOn() {
							fits = false
						}
					}
					if fits && e.line == end {
						value := strings.TrimRight(line[vs:e.col], " \t")
						if value != amMarkFor(value) && value != "[]" {
							amCountValue(value, c)
							b.WriteString(line[done:start])
							b.WriteString(anchors + amMarkFor(value))
							done = vs + len(value)
						}
						continue
					}
					if fits {
						c.counted++
						mark := anchors + amMarkFor(text[col:])
						if empty {
							b.WriteString(line[done:after])
							done, start = after, after
							mark = " " + mark
						}
						b.WriteString(line[done:start])
						b.WriteString(mark)
						return b.String(), under, e.line, e.col
					}
				}
			}
		}
		// no value that ends: the rest of the line and the lines of the value go
		if empty {
			start, vs = after, after
		}
		c.counted++
		b.WriteString(line[done:start])
		if start == after {
			b.WriteString(" ")
		}
		b.WriteString(anchors + amMarkFor(line[vs:]))
		if until >= 0 {
			done = until // the collection closes on this line: nothing past it is the value
			continue
		}
		base := keyCol
		if !block {
			base = amFlowBase(lines[end])
			if c.floor >= 0 && c.floor < base {
				base = c.floor // in a collection that never closes, a value may go on left of its own line
			}
		}
		opened := line[:start]
		end, _ = amValueTail(lines, end, base, false, amOpenQuote(line[vs:]))
		b.WriteString(amClosers(opened)) // the collections the value stood in went with its lines
		done = len(line)
		*cr = amCR(lines[end])
		break
	}
	b.WriteString(line[done:])
	return b.String(), under, end, -1
}

func amByte(s string, i int) byte {
	if i < len(s) {
		return s[i]
	}
	return 0
}

func amCR(line string) string {
	if strings.HasSuffix(line, "\r") {
		return "\r"
	}
	return ""
}
