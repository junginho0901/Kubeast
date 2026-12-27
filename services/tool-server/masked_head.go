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
		head, found := atBreak(s)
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
		b := 0
		for i-b > from && s[i-b-1] == '\\' {
			b++
		}
		at := len(open) - 1
		for at >= 0 && open[at] != (quote{b, c}) {
			at--
		}
		if at >= 0 {
			open = open[:at]
			continue
		}
		// a double quote of fewer backslashes ends the strings written with more; an opening quote stands behind a separator
		for c == '"' && len(open) > 0 && open[len(open)-1].level > b {
			open = open[:len(open)-1]
		}
		if j := i - b; j == from || strings.IndexByte("=:([{, \t", s[j-1]) >= 0 {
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
const maskedQuoteBytes = 2 * openListBytes

// maskOpenQuote is s, a text cut at its end, with the secrets of a quoted value the cut left open masked; the last mask
// of an answer would not find them without the closing quote. Personal data is left to that mask.
func maskOpenQuote(s string) string {
	closing := openQuotes(s)
	if closing == "" {
		return s
	}
	from := max(0, len(s)-maskedQuoteBytes)
	if i := strings.LastIndexByte(s[from:], '\n'); i >= 0 {
		from += i + 1
	}
	o := redactOpts
	o.PII = false
	masked, _ := redact.TextNumbered(strings.ToValidUTF8(s[from:], "")+closing, o, nil)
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
