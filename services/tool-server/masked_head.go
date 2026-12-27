// A text that is going to be cut is masked first: a secret cut in two is no longer of the form it is found by.

package main

import (
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// maskedHeadBytes bounds what of one line is masked before it is cut.
const maskedHeadBytes = 8000

// maskedHead is s masked, of at most `most` bytes of it. Where s was cut, here or before it came (it ends in "…"), what
// the cut left unfinished is left out (atBreak, beforeOpenList), and
// a quote it left open is closed for the masking (openQuotes): a part of a secret would not be found.
func maskedHead(s string, most int, numbers *redact.Numbers) string {
	cut := false
	if len(s) > most {
		s, cut = strings.ToValidUTF8(s[:most], ""), true
	} else if strings.HasSuffix(s, "…") {
		s, cut = strings.TrimSuffix(s, "…"), true
	}
	closing := ""
	if cut {
		head, found := atBreak(maskFirst(closedPart(s)))
		if !found {
			head = ""
		}
		s = beforeOpenList(head)
		closing = openQuotes(s)
	}
	masked := withoutEnd(maskBeforeCut(s+closing, numbers), closing)
	if cut {
		masked += "…"
	}
	return masked
}

// closedPart is s up to what the cut left unfinished; all of s where nothing is.
func closedPart(s string) string {
	broken, _ := atBreak(s)
	if kept := beforeOpenList(broken); len(kept) < len(broken) {
		return kept
	}
	return s
}

// maskFirst is s, a text cut at its end, with the secrets that are whole before the cut masked: what is left out for the
// cut takes the closing quote or `]` of a value with it. Personal data is left to the mask that follows.
func maskFirst(s string) string {
	// from the start of a line: read from its middle, a quote that closes there is taken for one that opens
	from := strings.LastIndexByte(s[:max(0, len(s)-maskedQuoteBytes)], '\n') + 1
	o := redactOpts
	o.PII = false
	masked, _ := redact.TextNumbered(readable(s[from:]), o, nil)
	return s[:from] + masked
}

// maskBeforeCut masks s, a text or a JSON answer, ahead of a cut. Where answers are numbered, two people keep two numbers
// across the texts cut from one answer; where they are not, an address masked here gets no number, so that one person
// does not get two.
func maskBeforeCut(s string, numbers *redact.Numbers) string {
	o := redactOpts
	numbersLock.Lock()
	defer numbersLock.Unlock()
	masked, _, isJSON := redact.JSONNumbered(s, o, numbers)
	if isJSON {
		masked = readablePlaceholders(masked)
	} else {
		masked, _ = redact.TextNumbered(s, o, numbers)
	}
	numbers.KeepOwn()
	if o.PII && !o.Numbered {
		masked = emailNumber.ReplaceAllStringFunc(masked, func(m string) string {
			if strings.Contains(s, m) { // it came so
				return m
			}
			return "<REDACTED:email>"
		})
	}
	return masked
}

var emailNumber = regexp.MustCompile(`<EMAIL_[0-9]+>`)

// openListBytes is how far back from a cut what it left unfinished is looked for. What began further back stays.
const openListBytes = 16 << 10

// atBreak is kept, a text cut at its end, up to its last space or quote, with an unended private key left out. found is
// false where there is neither, and kept is as it was.
func atBreak(kept string) (string, bool) {
	from := max(0, len(kept)-openListBytes)
	ended := false
	if i := strings.LastIndex(kept[from:], "-----BEGIN "); i >= 0 {
		end := pemEnd.FindStringIndex(kept[from+i:])
		if end == nil {
			return kept[:from+i], true
		}
		from, ended = from+i+end[1], true // the block is whole: its last line stays
	}
	i := strings.LastIndexAny(kept[from:], " \t\r\n\"")
	if i < 0 && !ended {
		return kept, false
	}
	return kept[:from+i+1], true
}

// valueEnds is what stands behind a closing quote.
const valueEnds = " \t\r\n,;)}]\"'\\"

// openQuotes is what closes the quotes s, a text cut at its end, leaves open on its last line, the innermost first. A
// value with spaces is found by its closing quote, so a cut text is masked with these behind it.
func openQuotes(s string) string {
	from := max(0, len(s)-openListBytes)
	if i := strings.LastIndexByte(s[from:], '\n'); i >= 0 {
		from += i + 1
	}
	type quote struct {
		level int
		c     byte
	}
	var open []quote
	for i := from; i < len(s); i++ {
		c := s[i]
		if c != '"' && c != '\'' {
			continue
		}
		if c == '\'' && i > from && i+1 < len(s) && inWord(utf8.DecodeLastRuneInString(s[:i])) && inWord(utf8.DecodeRuneInString(s[i+1:])) {
			continue // an apostrophe
		}
		b := 0
		for i-b > from && s[i-b-1] == '\\' {
			b++
		}
		at := len(open) - 1
		for at >= 0 && open[at] != (quote{b, c}) {
			at--
		}
		j := i - b - 1
		for j >= from && (s[j] == ' ' || s[j] == '\t') {
			j--
		}
		// a quote behind `=` or `:` with a value behind it opens, also where one of its kind is open: that one was none
		opens := j >= from && (s[j] == '=' || s[j] == ':') && i+1 < len(s) && strings.IndexByte(valueEnds, s[i+1]) < 0
		if at >= 0 && !opens {
			open = open[:at]
			continue
		}
		// a double quote of fewer backslashes ends the strings written with more; an opening quote stands behind a separator
		for c == '"' && len(open) > 0 && open[len(open)-1].level > b {
			open = open[:len(open)-1]
		}
		if j := i - b; j == from || strings.IndexByte("=:([{, \t", s[j-1]) >= 0 {
			if at >= 0 && at < len(open) {
				open = open[:at]
			}
			open = append(open, quote{b, c})
		}
	}
	var closing strings.Builder
	for i := len(open) - 1; i >= 0; i-- {
		closing.WriteString(strings.Repeat(`\`, open[i].level))
		closing.WriteByte(open[i].c)
	}
	return closing.String()
}

func inWord(r rune, _ int) bool { return unicode.IsLetter(r) || unicode.IsNumber(r) }

// withoutEnd is masked, a text that was masked with closing behind it, without what is left of closing at its end.
func withoutEnd(masked, closing string) string {
	for n := len(closing); n > 0; n-- {
		if strings.HasSuffix(masked, closing[len(closing)-n:]) {
			return masked[:len(masked)-n]
		}
	}
	return masked
}

// maskedQuoteBytes bounds the end of a last line that is masked for a quote the cut left open.
var maskedQuoteBytes = 2 * openListBytes // a var for the tests

// readable is s, a text cut at its end, without the half of a character the cut left there, and with U+FFFD where it is
// not UTF-8.
func readable(s string) string {
	for i := len(s) - 1; i >= 0 && i >= len(s)-utf8.UTFMax; i-- {
		if utf8.RuneStart(s[i]) {
			if !utf8.FullRuneInString(s[i:]) {
				s = s[:i]
			}
			break
		}
	}
	return strings.ToValidUTF8(s, "\uFFFD")
}

// runeStart is the first place at or behind i where a character of s starts.
func runeStart(s string, i int) int {
	for i < len(s) && !utf8.RuneStart(s[i]) {
		i++
	}
	return i
}

// maskOpenQuote is s, a text cut at its end, with the secrets of a quoted value the cut left open masked; the last mask
// of an answer would not find them without the closing quote. Personal data is left to that mask.
func maskOpenQuote(s string) string {
	closing := openQuotes(s)
	if closing == "" {
		return s
	}
	from := runeStart(s, max(0, len(s)-maskedQuoteBytes))
	if i := strings.LastIndexByte(s[from:], '\n'); i >= 0 {
		from += i + 1
	}
	o := redactOpts
	o.PII = false
	masked, _ := redact.TextNumbered(readable(s[from:])+closing, o, nil)
	return s[:from] + withoutEnd(masked, closing)
}

// longestCommandList is the longest [...] the masking rules read as a command.
const longestCommandList = 4000

const commandListForm = `(args|command)(\\{0,7})["']?[ \t]*:(?:[ \t\r\n]|\\+[rnt])*(?:\[|-[ \t])`

var (
	// commandList is the key of a command written as a list, with its `[` or first `- ` item, also as JSON inside a
	// string. The groups are the key and the backslashes before its closing quote.
	commandList     = regexp.MustCompile(`\b` + commandListForm)
	commandListHere = regexp.MustCompile(`^` + commandListForm)
	betweenLists    = regexp.MustCompile(`^(?:[ \t\r\n,]|-[ \t])*["']?`)
	partCommandKey  = regexp.MustCompile(`^command["']?[ \t]*:?[ \t\r\n]*-?$`)
)

// beforeOpenList is s, a text cut at its end, up to the first thing the cut left unfinished: a command list that is not
// closed, an args list with its command still to come behind it, a list of quoted items with a flag among them that is
// not closed (openFlagList), or a `$(` in the quoted value of a flag (openSubstitution). A value there is found only by
// what closes it.
func beforeOpenList(s string) string {
	return s[:min(openCommandList(s), openFlagList(s), openSubstitution(s))]
}

// openCommandList is where the key of the first command list the cut left unfinished stands; len(s) where there is none.
func openCommandList(s string) int {
	from := max(0, len(s)-openListBytes)
	line := strings.LastIndexByte(s[:from], '\n') + 1
	for _, k := range commandList.FindAllStringSubmatchIndex(s[from:], -1) {
		start, slashes := from+k[0], k[5]-k[4]
		end, closed := listEnd(s, from, line, start, from+k[1], slashes)
		if !closed || (slashes == 0 && s[from+k[2]:from+k[3]] == "args" && commandToCome(s, from, line, end)) {
			return start
		}
	}
	return len(s)
}

// listEnd is where the list of the key at start, whose `[` or first `- ` ends at at, is closed. A flow list is closed by
// its `]`, a block list by a line behind it that is no item of it. One in JSON written inside a string is not read as a
// list by the rules, so it is closed only where that string ends. line is where the line at from starts.
func listEnd(s string, from, line, start, at, slashes int) (int, bool) {
	switch {
	case slashes > 0:
		for i := at; i < len(s); i++ {
			if s[i] == '\n' {
				return i, true
			}
			if s[i] == '"' && backslashes(s, i)%(slashes+1) != slashes {
				return i, true
			}
		}
	case s[at-1] == '[':
		var quote byte
		for i := at; i < len(s) && i-at < longestCommandList-1; i++ {
			switch c := s[i]; {
			case quote != 0:
				if c == '[' || c == ']' { // the rules read no list with a bracket in it
					return 0, false
				}
				if c == quote && (c == '\'' || backslashes(s, i)%2 == 0) {
					quote = 0
				}
			case c == '"' || c == '\'':
				quote = c
			case c == '[':
				return 0, false
			case c == ']':
				return i + 1, true
			}
		}
	default:
		if i := strings.LastIndexByte(s[from:start], '\n'); i >= 0 {
			line = from + i + 1
		}
		key := start // the key's column is that of its opening quote, where it has one
		for key > line && strings.IndexByte(`"'\`, s[key-1]) >= 0 {
			key--
		}
		for i := at; ; {
			next := strings.IndexByte(s[i:], '\n')
			if next < 0 {
				break
			}
			i += next + 1
			j := i
			for j < len(s) && (s[j] == ' ' || s[j] == '\t') {
				j++
			}
			if j < len(s) && s[j] != '\r' && s[j] != '\n' && (j-i < key-line || (j-i == key-line && s[j] != '-')) {
				return i, true
			}
		}
	}
	return 0, false
}

// commandToCome reports whether the text ends where the command of the args list closed at end would stand, or in it.
func commandToCome(s string, from, line, end int) bool {
	at := end + len(betweenLists.FindString(s[end:]))
	rest := s[at:]
	if strings.HasPrefix("command", rest) {
		return true
	}
	if m := commandListHere.FindStringSubmatchIndex(rest); m != nil {
		_, closed := listEnd(s, from, line, at, at+m[1], m[5]-m[4])
		return !closed
	}
	return partCommandKey.MatchString(rest)
}

func backslashes(s string, i int) int {
	n := 0
	for n < i && s[i-1-n] == '\\' {
		n++
	}
	return n
}

// openFlagList is where the first `[` stands whose quoted items, one of them a flag, reach the end of s without a `]`;
// len(s) where there is none. Items may be quoted as JSON written inside a string.
func openFlagList(s string) int {
	type result struct{ open, flag bool }
	known := map[int]result{}  // where an item may start -> what the items from there come to
	quotes := map[[2]int]int{} // quote and backslashes -> where the last one found stands
	closing := func(at, b int, c byte) int {
		key := [2]int{int(c), b}
		if i, ok := quotes[key]; ok && i >= at {
			return i
		}
		i := at
		for ; i < len(s); i++ {
			if s[i] != c {
				continue
			}
			n := 0
			for i-n > at && s[i-n-1] == '\\' {
				n++
			}
			if n%(2*b+2) == b {
				break
			}
		}
		quotes[key] = i
		return i
	}
	from := max(0, len(s)-openListBytes)
	for start := from; ; start++ {
		next := strings.IndexByte(s[start:], '[')
		if next < 0 {
			return len(s)
		}
		start += next
		var seen []int
		var flags []bool
		end := result{}
		for p := start + 1; ; {
			if r, ok := known[p]; ok {
				end = r
				break
			}
			at := p
			for p < len(s) {
				if strings.IndexByte(" \t\r\n,", s[p]) >= 0 {
					p++
				} else if s[p] == '\\' && p+1 < len(s) && strings.IndexByte("rnt", s[p+1]) >= 0 {
					p += 2
				} else {
					break
				}
			}
			b := 0
			for p+b < len(s) && s[p+b] == '\\' {
				b++
			}
			if p+b == len(s) {
				end = result{open: true}
				break
			}
			c := s[p+b]
			if (c == 'b' || c == 'u') && p+b+1 < len(s) && (s[p+b+1] == '\'' || s[p+b+1] == '"') {
				p++
				c = s[p+b]
			}
			if n := plainItem(s[p:]); n > 0 {
				seen, flags = append(seen, at), append(flags, false)
				p += n
				continue
			}
			if c != '"' && c != '\'' {
				break
			}
			item := p + b + 1
			seen, flags = append(seen, at), append(flags, flagItem.MatchString(s[item:min(len(s), item+3)]))
			i := closing(item, b, c)
			if i == len(s) {
				end = result{open: true}
				break
			}
			p = i + 1
		}
		for i := len(seen) - 1; i >= 0; i-- {
			end.flag = end.flag || flags[i]
			known[seen[i]] = end
		}
		if end.open && end.flag {
			return start
		}
	}
}

// flagItem is the start of an item that is a flag.
var flagItem = regexp.MustCompile(`^--?[A-Za-z]`)

// plainItem is the length of the number, boolean or null item s starts with; 0 where it starts with none.
func plainItem(s string) int {
	n := 0
	if m := plainWord.FindString(s); m != "" {
		n = len(m)
	} else {
		if n < len(s) && s[n] == '-' {
			n++
		}
		digits := n
		for n < len(s) && (s[n] == '.' || s[n] >= '0' && s[n] <= '9') {
			n++
		}
		if n == digits {
			return 0
		}
	}
	if n < len(s) && strings.IndexByte(" \t\r\n,", s[n]) < 0 {
		return 0
	}
	return n
}

var plainWord = regexp.MustCompile(`^(?:true|false|null|None|True|False)`)

// flagSubstitution is a `$(` in the quoted value of a flag.
var flagSubstitution = regexp.MustCompile(`(?:^|[ \t\n\["',])--?[A-Za-z][A-Za-z0-9-]*[ =]+\\*["'][^"'\n]*?\$\(`)

// openSubstitution is where the first flag's `$(` with no `)` behind it stands; len(s) where there is none.
func openSubstitution(s string) int {
	from := max(0, len(s)-openListBytes)
	matches := flagSubstitution.FindAllStringIndex(s[from:], -1)
	if matches == nil {
		return len(s)
	}
	var open []int // every `(` with no `)`, outermost first
	for i := from; i < len(s); i++ {
		switch s[i] {
		case '(':
			open = append(open, i)
		case ')':
			if len(open) > 0 {
				open = open[:len(open)-1]
			}
		}
	}
	for _, m := range matches {
		at := from + m[1] - 1
		if _, ok := slices.BinarySearch(open, at); ok {
			return at - len("$")
		}
	}
	return len(s)
}
