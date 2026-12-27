// A text that is going to be cut is masked first: a secret cut in two is no longer of the form it is found by.

package main

import (
	"regexp"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// maskedHeadBytes bounds what of one line is masked before it is cut.
const maskedHeadBytes = 8000

// maskedHead is s masked, of at most `most` bytes of it. Where s was cut, here or before it came (it ends in "…"), what
// the cut left unfinished is left out (atBreak, beforeOpenQuote, beforeOpenList): a part of a secret would not be found.
func maskedHead(s string, most int, numbers *redact.Numbers) string {
	cut := false
	if len(s) > most {
		s, cut = strings.ToValidUTF8(s[:most], ""), true
	} else if strings.HasSuffix(s, "…") {
		s, cut = strings.TrimSuffix(s, "…"), true
	}
	if cut {
		head, found := atBreak(s)
		if !found {
			head = ""
		}
		s = beforeOpenList(beforeOpenQuote(head))
	}
	masked := maskBeforeCut(s, numbers)
	if cut {
		masked += "…"
	}
	return masked
}

// maskBeforeCut masks s, a text or a JSON answer, ahead of a cut. Where answers are numbered, two people keep two numbers
// across the texts cut from one answer; where they are not, an address masked here gets no number, so that one person
// does not get two.
func maskBeforeCut(s string, numbers *redact.Numbers) string {
	o := redactOpts
	if !o.Numbered {
		numbers = nil
	}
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

// beforeOpenQuote is s, a text cut at its end, up to a quote its last line leaves open: a value with spaces is found by
// its closing quote.
func beforeOpenQuote(s string) string {
	from := max(0, len(s)-openListBytes)
	if i := strings.LastIndexByte(s[from:], '\n'); i >= 0 {
		from += i + 1
	}
	open, level := -1, 0
	var quote byte
	for i := from; i < len(s); i++ {
		c := s[i]
		if c != '"' && c != '\'' {
			continue
		}
		b := 0
		for i-b > from && s[i-b-1] == '\\' {
			b++
		}
		switch {
		case open < 0:
			// an opening quote stands behind a separator, a closing one behind the value
			if j := i - b; j == from || strings.IndexByte("=:([{, \t", s[j-1]) >= 0 {
				open, level, quote = i-b, b, c
			}
		case b < level || (b == level && c == quote):
			open = -1
		}
	}
	if open < 0 {
		return s
	}
	return s[:open+level+1] // the quote itself stays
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

// beforeOpenList is s, a text cut at its end, up to the first command list the cut left unfinished: a list that is not
// closed, or an args list with its command still to come behind it. A value in such a list is found by the list's `]` and
// the command beside it.
func beforeOpenList(s string) string {
	from := max(0, len(s)-openListBytes)
	line := strings.LastIndexByte(s[:from], '\n') + 1
	for _, k := range commandList.FindAllStringSubmatchIndex(s[from:], -1) {
		start, slashes := from+k[0], k[5]-k[4]
		end, closed := listEnd(s, from, line, start, from+k[1], slashes)
		if !closed || (slashes == 0 && s[from+k[2]:from+k[3]] == "args" && commandToCome(s, from, line, end)) {
			return s[:start]
		}
	}
	return s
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
