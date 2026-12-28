package redact

import (
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

// 0.9.1's rules of names, and the check that keeps what they hide hidden. Python twin: app/services/redact_floor.py.
//
// A text is read twice from what came in, by today's rules and by 0.9.1's, and a word of it that 0.9.1's answer does not
// show is not shown. The patterns here stay as they are.
const (
	readBoth = iota
	readNow
	readFloor
)

var (
	floorPair   = regexp.MustCompile(`(\\?")([A-Za-z0-9_.\-]+)(\\?"[ \t]*:[ \t]*\\?")((?:[^"\\]|\\[^"]|\\\\")*?)(\\?")`)
	floorEnv    = regexp.MustCompile(`("name"[ \t]*:[ \t]*"([A-Za-z0-9_.\-]+)"[ \t]*,[ \t\r\n]*"value"[ \t]*:[ \t]*")([^"]*)(")`)
	floorEnvCut = regexp.MustCompile(`(?m)("name"[ \t]*:[ \t]*"([A-Za-z0-9_.\-]+)"[ \t]*,[ \t\r\n]*"value"[ \t]*:[ \t]*")([^"\r\n]+)()$`)
	floorWord   = regexp.MustCompile(`(?i)` + inlineBefore + inlineKey + `(=)([^\s"'\\&;,)\]}|={*%<>\[(][^\s"'\\&;,)\]}|]*)`)
	floorQuoted = regexp.MustCompile(`(?i)` + inlineBefore + inlineKey + `(["'\\]*[ \t]*[=:][ \t]*)("[^"\r\n]*"|'[^'\r\n]*'|\\"[^"\\\r\n]*\\")`)
	floorURL    = regexp.MustCompile(`([A-Za-z][A-Za-z0-9+.\-]*://[^:/\s@"']+:)[^@\s"']+(@)`)
)

func floorNames(s string, st *Stats) string {
	s = replaceCount(floorPair, s, func(m string) string {
		sub := floorPair.FindStringSubmatch(m)
		if !keyIsSensitive(sub[2]) || valueStays(sub[2], sub[4]) {
			return m
		}
		return sub[1] + sub[2] + sub[3] + "<REDACTED:" + sub[2] + ">" + sub[5]
	}, st, "key_name")
	if strings.Contains(s, `"name"`) {
		for _, re := range []*regexp.Regexp{floorEnv, floorEnvCut} {
			s = replaceCount(re, s, func(m string) string {
				sub := re.FindStringSubmatch(m)
				if !keyIsSensitive(sub[2]) || valueStays(sub[2], sub[3]) {
					return m
				}
				return sub[1] + "<REDACTED:" + sub[2] + ">" + sub[4]
			}, st, "key_name")
		}
	}
	s = maskKeyValueLines(s, floorWord, st)
	for needs, re := range []*regexp.Regexp{floorQuoted, floorWord} {
		s = replaceOnCredentialLines(re, []string{`"'`, "="}[needs], s, func(m string) string {
			sub := re.FindStringSubmatch(m)
			if inlineValueStays(sub[2], sub[4]) || fileAfterAKey(sub[1], sub[4]) {
				return m
			}
			quote := ""
			switch sub[4][0] {
			case '\\':
				quote = `\"`
			case '"', '\'':
				quote = sub[4][:1]
			}
			return sub[1] + sub[2] + sub[3] + quote + "<REDACTED:" + strings.TrimLeft(sub[2], "-") + ">" + quote
		}, st, "key_name")
	}
	return s
}

// token is a word of a text, a mark (its word is markWord), or a letter outside ASCII, spelled `\hex` as in Python.
type token struct {
	start, end int
	word       string
}

const (
	markWord  = "<"
	runNear   = 4096
	runFails  = 64
	valueMark = "<REDACTED:value>"
)

func isWordByte(c byte) bool {
	return c == '_' || c >= '0' && c <= '9' || c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z'
}

func isLetterApart(r rune) bool {
	return r >= 0xc0 && r <= 0x1fff || r >= 0x2c00 && r <= 0xd7ff || r >= 0xf900 && r <= 0xffef
}

// markEnd is where the mark that starts at i ends, or -1.
func markEnd(s string, i int) int {
	rest := s[i+1:]
	if strings.HasPrefix(rest, "REDACTED:") {
		if end := strings.IndexAny(rest, "<>\r\n"); end >= 0 && rest[end] == '>' {
			return i + end + 2
		}
	}
	k := 0
	for k < len(rest) && rest[k] >= 'A' && rest[k] <= 'Z' {
		k++
	}
	d := k + 1
	for d < len(rest) && rest[d] >= '0' && rest[d] <= '9' {
		d++
	}
	if k > 0 && d > k+1 && rest[k] == '_' && d < len(rest) && rest[d] == '>' {
		return i + d + 2
	}
	return -1
}

// escapeEnd is where the escape that starts at i ends, or -1, and the letter it spells, if one: a text reads the same with
// its line breaks spelled or not.
func escapeEnd(s string, i int) (int, rune) {
	if i+1 >= len(s) {
		return -1, 0
	}
	digits := map[byte]int{'x': 2, 'u': 4, 'U': 8}[s[i+1]]
	if digits == 0 {
		if strings.IndexByte("abefnrtv0NLP_", s[i+1]) >= 0 {
			return i + 2, 0
		}
		return -1, 0
	}
	end := i + 2 + digits
	if end > len(s) {
		return -1, 0
	}
	code, err := strconv.ParseUint(s[i+2:end], 16, 32)
	if err != nil {
		return -1, 0
	}
	if digits == 8 {
		code = 0
	}
	return end, rune(code)
}

// isSign: a byte of signs, two or more of which are a word of their own, as a value may hold no word.
func isSign(c byte) bool { return strings.IndexByte("!#$%&()*+-./:;=?@^`{|}~", c) >= 0 }

func tokens(s string) []token {
	out := make([]token, 0, len(s)/6)
	for i := 0; i < len(s); {
		switch c := s[i]; {
		case isWordByte(c):
			start := i
			for i < len(s) && isWordByte(s[i]) {
				i++
			}
			out = append(out, token{start, i, s[start:i]})
		case c == '<':
			end := markEnd(s, i)
			if end < 0 {
				i++
				continue
			}
			out = append(out, token{i, end, markWord})
			i = end
		case c == '\\':
			end, letter := escapeEnd(s, i)
			if end < 0 {
				i++
				continue
			}
			if isLetterApart(letter) {
				out = append(out, token{i, end, `\` + strconv.FormatInt(int64(letter), 16)})
			}
			i = end
		case isSign(c):
			start := i
			for i < len(s) && isSign(s[i]) {
				i++
			}
			if i-start < 2 {
				continue
			}
			out = append(out, token{start, i, s[start:i]})
		case c < utf8.RuneSelf:
			i++
		default:
			r, size := utf8.DecodeRuneInString(s[i:])
			if isLetterApart(r) {
				out = append(out, token{i, i + size, `\` + strconv.FormatInt(int64(r), 16)})
			}
			i += size
		}
	}
	return out
}

func runOf(ts []token) string {
	var b strings.Builder
	for _, t := range ts {
		b.WriteByte('\n')
		b.WriteString(t.word)
	}
	b.WriteByte('\n')
	return b.String()
}

// indexIn is the first place of run in s[from:to], or -1.
func indexIn(s, run string, from, to int) int {
	to = min(to, len(s))
	if from > to {
		return -1
	}
	if p := strings.Index(s[from:to], run); p >= 0 {
		return from + p
	}
	return -1
}

// placesIn is where each word of an answer stands in source, the text's words with a line each; -1 when it is not found. An
// answer is the text with some of its words behind marks, so what stands between two marks is found again as one run.
func placesIn(ts []token, source string) []int {
	at := make([]int, len(ts))
	for i := range at {
		at[i] = -1
	}
	pos, fails, budget := 0, 0, 8*len(source)
	lay := func(first, last, p int) int {
		for k := first; k < last; k++ {
			at[k] = p
			p += 1 + len(ts[k].word)
		}
		return p
	}
	for i, j := 0, 0; i < len(ts); i = j {
		if ts[i].word == markWord {
			j = i + 1
			continue
		}
		for j = i; j < len(ts) && ts[j].word != markWord; j++ {
		}
		// a word that touches a mark may be a piece of one whose rest is behind it
		first, last := i, j
		if i > 0 && ts[i-1].end == ts[i].start {
			first++
		}
		if j < len(ts) && ts[j].start == ts[j-1].end {
			last--
		}
		last = max(first, last)
		if first < last {
			run, p := runOf(ts[first:last]), -1
			if j == len(ts) && strings.HasSuffix(source, run) && len(source)-len(run) >= pos {
				p = len(source) - len(run)
			} else if budget > 0 {
				p = indexIn(source, run, pos, len(source))
				if p == pos && i > 0 { // the mark before it stands for something: the next place, when it is near
					p = max(p, indexIn(source, run, pos+1, pos+len(run)+200))
				}
			}
			if p < 0 { // a word of it reads otherwise here: its halves are looked for, each near
				budget -= len(source) - pos
				for todo := [][2]int{{first, last}}; len(todo) > 0 && fails < runFails; {
					x, y := todo[len(todo)-1][0], todo[len(todo)-1][1]
					todo = todo[:len(todo)-1]
					run := runOf(ts[x:y])
					if p := indexIn(source, run, pos, pos+len(run)+runNear); p >= 0 {
						pos = lay(x, y, p)
					} else if y-x > 1 {
						todo = append(todo, [2]int{(x + y) / 2, y}, [2]int{x, (x + y) / 2})
					} else {
						fails++
					}
				}
				continue
			}
			if first > i {
				if start := strings.LastIndexByte(source[:p], '\n'); start >= pos && strings.HasSuffix(source[start+1:p], ts[i].word) {
					at[i] = start
				}
			}
			pos = lay(first, last, p)
		}
		if first <= last && last < j && pos+1 <= len(source) && strings.HasPrefix(source[pos+1:], ts[last].word) {
			at[last] = pos
		}
	}
	return at
}

// keepHidden is now, with every word of s that floor does not show behind a mark, and how many marks that took. Where floor
// has one mark between two words it shows, now has that mark there too, from the same place to the same place.
func keepHidden(s, now, floor string) (string, int) {
	if now == floor || floor == s {
		return now, 0
	}
	a, b, source := tokens(now), tokens(floor), runOf(tokens(s))
	var shown []int                                                               // the places floor shows
	gaps := [][]int{nil}                                                          // its marks before, between and after them
	loose, words, seen := map[string]bool{}, map[string]bool{}, map[string]bool{} // floor's words without a place, all of floor's, and now's
	visible := map[int]bool{}
	for i, p := range placesIn(b, source) {
		switch word := b[i].word; {
		case word == markWord:
			gaps[len(gaps)-1] = append(gaps[len(gaps)-1], i)
		case p < 0:
			words[word], loose[word] = true, true
		default:
			words[word], visible[p] = true, true
			shown, gaps = append(shown, p), append(gaps, nil)
		}
	}
	for _, t := range a {
		seen[t.word] = true
	}
	name := func(mark string) string { return strings.TrimSuffix(strings.TrimPrefix(mark, "<REDACTED:"), ">") }
	// saysNoValue: the words of a mark's name are among by. A key glued to a value is not a name to show.
	saysNoValue := func(mark string, by map[string]bool) bool {
		return !slices.ContainsFunc(tokens(name(mark)), func(t token) bool { return !by[t.word] })
	}
	marks := map[string]bool{}
	for _, gap := range gaps {
		for _, k := range gap {
			marks[floor[b[k].start:b[k].end]] = true
		}
	}
	names := map[string]bool{}
	var out strings.Builder
	at, n, opened, last := 0, 0, -1, -1 // opened: the first mark after the last word shown; last: the gap of the last word hidden after it
	for i, p := range placesIn(a, source) {
		start, end, word := a[i].start, a[i].end, a[i].word
		if word == markWord {
			mark := now[start:end]
			keep, known := names[mark]
			if !known {
				// cheapest first: the search in the whole text is for a name with a word floor does not show
				keep = !strings.HasPrefix(mark, "<REDACTED:") || marks[mark] || saysNoValue(mark, words) || !strings.Contains(s, name(mark))
				names[mark] = keep
			}
			if !keep {
				out.WriteString(now[at:start] + valueMark)
				at, n = end, n+1
			} else if opened < 0 {
				opened = start
			}
			continue
		}
		if visible[p] || loose[word] || p < 0 && words[word] {
			opened, last = -1, -1
			continue
		}
		gap := -2
		if p >= 0 {
			gap = sort.SearchInts(shown, p)
		}
		one := gap >= 0 && len(gaps[gap]) == 1
		if gap == last && (one || !strings.ContainsAny(now[at:start], "\r\n\"'\\<>")) {
			at = end
		} else {
			mark := valueMark
			if one {
				k := gaps[gap][0]
				if saysNoValue(floor[b[k].start:b[k].end], seen) {
					mark = floor[b[k].start:b[k].end]
				}
				if opened >= at {
					start = opened
				}
				before, head := floor[:b[k].start], 0
				if k > 0 {
					before = floor[b[k-1].end:b[k].start]
				}
				for h := i; h > 0; h-- { // where the last word or mark before start ends
					if a[h-1].end <= start {
						head = a[h-1].end
						break
					}
				}
				if head = max(at, head); strings.HasPrefix(now[head:], before) && head+len(before) < start {
					start = head + len(before)
				}
			}
			out.WriteString(now[at:start] + mark)
			at, n, last = end, n+1, gap
		}
		if one { // what stands between the value's last word and what floor has after its mark
			k := gaps[gap][0]
			after, stop := floor[b[k].end:], len(now)
			if k+1 < len(b) {
				after = floor[b[k].end:b[k+1].start]
			}
			if i+1 < len(a) {
				stop = a[i+1].start
			}
			if stop -= len(after); stop > at && strings.HasPrefix(now[stop:], after) {
				at = stop
			}
		}
	}
	return out.String() + now[at:], n
}

// keepHiddenIn is keepHidden for a decoded value: now changes in place.
func keepHiddenIn(value, now, floor any) (any, int) {
	_, masked := floor.(string)
	n, more := 0, 0
	switch t := now.(type) {
	case string:
		if s, ok := value.(string); ok && masked {
			return keepHidden(s, t, floor.(string))
		}
		return now, 0
	case map[string]any:
		if f, ok := floor.(map[string]any); ok {
			for k, v := range t {
				t[k], more = keepHiddenIn(value.(map[string]any)[k], v, f[k])
				n += more
			}
			return t, n
		}
	case []any:
		if f, ok := floor.([]any); ok {
			for i, v := range t {
				t[i], more = keepHiddenIn(value.([]any)[i], v, f[i])
				n += more
			}
			return t, n
		}
	}
	if masked {
		return floor, 1
	}
	return now, 0
}

func copyOf(v any) any {
	switch t := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(t))
		for k, val := range t {
			out[k] = copyOf(val)
		}
		return out
	case []any:
		out := make([]any, len(t))
		for i, val := range t {
			out[i] = copyOf(val)
		}
		return out
	}
	return v
}
