// A text that is going to be cut is masked first: a secret cut in two is no longer of the form it is found by.

package main

import (
	"regexp"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// maskedHeadBytes bounds what of one line is masked before it is cut.
const maskedHeadBytes = 8000

// maskedHead is s masked, of at most `most` bytes of it. Where s was cut, here or before it came (it ends in "…"), the
// word at the cut is left out: a part of a secret would not be found.
func maskedHead(s string, most int, numbers *redact.Numbers) string {
	cut := false
	if len(s) > most {
		s, cut = strings.ToValidUTF8(s[:most], ""), true
	} else if strings.HasSuffix(s, "…") {
		s, cut = strings.TrimSuffix(s, "…"), true
	}
	if cut {
		s = beforeOpenList(s[:strings.LastIndexAny(s, " \t\r\n\"")+1])
	}
	masked := maskBeforeCut(s, numbers)
	if cut {
		masked += "…"
	}
	return masked
}

// maskBeforeCut masks s, a text or a JSON answer, ahead of a cut. With a number table, two people keep two numbers across
// the texts cut from one answer, also where answers are not numbered, and the values stay those of this answer.
func maskBeforeCut(s string, numbers *redact.Numbers) string {
	o := redactOpts
	o.Numbered = o.Numbered || numbers != nil
	numbersLock.Lock()
	defer numbersLock.Unlock()
	masked, _, isJSON := redact.JSONNumbered(s, o, numbers)
	if isJSON {
		masked = readablePlaceholders(masked)
	} else {
		masked, _ = redact.TextNumbered(s, o, numbers)
	}
	numbers.KeepOwn()
	return masked
}

// openListBytes is how far back from a cut the key of an unfinished command list is looked for. A list that began
// further back stays as it is.
const openListBytes = 16 << 10

// commandList is the key of a command written as a list, with its `[` or first `- ` item, also as JSON inside a string.
// The group is the backslashes before the key's closing quote.
var commandList = regexp.MustCompile(`\b(?:args|command)(\\{0,7})["']?[ \t]*:(?:[ \t\r\n]|\\+[rnt])*(?:\[|-[ \t])`)

// beforeOpenList is s, a text cut at its end, up to the first command list of an object the cut left open: a value in
// such a list is found by the list's `]` and the command beside it. An object is closed by a line indented less than the
// key or, after a `[`, by its `}`; one written inside a string is closed where that string ends.
func beforeOpenList(s string) string {
	from := max(0, len(s)-openListBytes)
	tail := s[from:]
	keys := commandList.FindAllStringSubmatchIndex(tail, -1)
	if keys == nil {
		return s
	}
	line := strings.LastIndexByte(s[:from], '\n') + 1 - from // where the line starts in tail
	open, skip, column, slashes, depth := -1, 0, 0, 0, 0
	flow := false
	var quote byte
	for i, next := 0, 0; i < len(tail); i++ {
		for ; next < len(keys) && keys[next][0] <= i; next++ {
			if open < 0 {
				k := keys[next]
				open, skip, slashes = k[0], k[1], k[3]-k[2]
				// the key's column is that of its opening quote, where it has one
				quoted := k[0]
				for quoted > max(0, line) && strings.IndexByte(`"'\`, tail[quoted-1]) >= 0 {
					quoted--
				}
				column = quoted - line
				flow, depth, quote = tail[k[1]-1] == '[', 0, 0
			}
		}
		c := tail[i]
		if c == '\n' {
			line, quote = i+1, 0
			j := i + 1
			for j < len(tail) && (tail[j] == ' ' || tail[j] == '\t') {
				j++
			}
			if open >= 0 && j < len(tail) && tail[j] != '\r' && tail[j] != '\n' && j-line < column {
				open = -1
			}
			continue
		}
		if open < 0 || i < skip || (!flow && slashes == 0) {
			continue
		}
		switch {
		case c == '"':
			b := 0
			for b < i && tail[i-1-b] == '\\' {
				b++
			}
			// a quote of JSON written in a string has `slashes` backslashes or more; one of fewer ends that string
			switch {
			case b%(slashes+1) != slashes:
				open = -1
			case b%(2*slashes+2) == slashes && quote != '\'':
				quote ^= '"'
			}
		case slashes > 0: // its `}` leaves the string cut, and the list in it is not read as text
		case c == '\'' && quote != '"':
			quote ^= '\''
		case quote != 0:
		case c == '{':
			depth++
		case c == '}':
			if depth--; depth < 0 {
				open = -1
			}
		}
	}
	if open < 0 {
		return s
	}
	return s[:from+open]
}
