// The shape of one pod log line for the whole-log read (pod_log_whole.go): lineShape's rules (log_shapes.go — UUIDs, IP
// addresses with a port, hex runs of 8 or more and numbers as <_>) in one pass over the line, since lineShape's four
// regular expressions take about 16 µs a line and a log of a million lines would spend its read on them; and, for a pod
// log only, the quoted values of prose and e-mail addresses as <_> too, which vary between the lines of one kind. A line
// without quotes or an @ gets lineShape's shape (TestPodLineShape_IsLineShapeWithoutQuotesOrAddresses).

package main

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

// podQuoteMax: a quoted value longer than this is prose of its own and stays.
const podQuoteMax = 160

func isWordByte(c byte) bool {
	return c == '_' || '0' <= c && c <= '9' || 'a' <= c && c <= 'z' || 'A' <= c && c <= 'Z'
}

func isDigitByte(c byte) bool { return '0' <= c && c <= '9' }

func isHexByte(c byte) bool { return isDigitByte(c) || 'a' <= c && c <= 'f' || 'A' <= c && c <= 'F' }

// uuidAt: a UUID starts at i and ends at a word's end.
func uuidAt(s string, i int) bool {
	if len(s)-i < 36 {
		return false
	}
	for k := 0; k < 36; k++ {
		c := s[i+k]
		switch k {
		case 8, 13, 18, 23:
			if c != '-' {
				return false
			}
		default:
			if !isHexByte(c) {
				return false
			}
		}
	}
	return i+36 == len(s) || !isWordByte(s[i+36])
}

// ipAt is the length of the IPv4 address (with a port) that starts at i and ends at a word's end, 0 where none does.
func ipAt(s string, i int) int {
	j := i
	for g := 0; g < 4; g++ {
		if g > 0 {
			if j >= len(s) || s[j] != '.' {
				return 0
			}
			j++
		}
		k := j
		for k < len(s) && isDigitByte(s[k]) {
			k++
		}
		if n := k - j; n == 0 || n > 3 {
			return 0
		}
		j = k
	}
	if j < len(s) && s[j] == ':' {
		k := j + 1
		for k < len(s) && isDigitByte(s[k]) {
			k++
		}
		if k > j+1 && (k == len(s) || !isWordByte(s[k])) {
			return k - i
		}
	}
	if j == len(s) || !isWordByte(s[j]) {
		return j - i
	}
	return 0
}

// hexWord: a word of hex digits (0x before them or not) holding a digit and a letter, 8 or more long.
func hexWord(w string) bool {
	if len(w) > 2 && w[0] == '0' && (w[1] == 'x' || w[1] == 'X') {
		w = w[2:]
	}
	if len(w) < 8 {
		return false
	}
	digit, letter := false, false
	for i := 0; i < len(w); i++ {
		c := w[i]
		switch {
		case isDigitByte(c):
			digit = true
		case isHexByte(c):
			letter = true
		default:
			return false
		}
	}
	return digit && letter
}

func isEmailLocal(c byte) bool {
	return isWordByte(c) || c == '.' || c == '%' || c == '+' || c == '-'
}

// emailAt is the length of the address that starts at i, 0 where none does: a local part, an @ and a domain with a dot.
func emailAt(s string, i int) int {
	j := i
	for j < len(s) && isEmailLocal(s[j]) {
		j++
	}
	if j == i || j >= len(s) || s[j] != '@' {
		return 0
	}
	k := j + 1
	dot := false
	for k < len(s) && (isWordByte(s[k]) || s[k] == '.' || s[k] == '-') {
		if s[k] == '.' && k > j+1 {
			dot = true
		}
		k++
	}
	for k > j+1 && (s[k-1] == '.' || s[k-1] == '-') { // a sentence's full stop is not the domain's
		k--
	}
	if !dot || !strings.Contains(s[j+1:k], ".") {
		return 0
	}
	return k - i
}

// quoteEnd is past the quote that closes the one opening at i (a backslash escapes one), 0 where none does: an apostrophe
// in a word opens none.
func quoteEnd(s string, i int) int {
	q := s[i]
	if q == '\'' && i > 0 && isWordByte(s[i-1]) {
		return 0
	}
	for k := i + 1; k < len(s); k++ {
		switch s[k] {
		case '\\':
			k++
		case q:
			if q == '\'' && k+1 < len(s) && isWordByte(s[k+1]) {
				continue // an apostrophe in a word, inside the quote
			}
			return k + 1
		}
	}
	return 0
}

// quoteMasked: the quoted value from i to end is one a shape leaves out. A JSON key, a value after ":" or "=" (the
// message of a structured line) and a longer text stay.
func quoteMasked(s string, i, end int) bool {
	if end-i-2 > podQuoteMax {
		return false
	}
	if before := strings.TrimRight(s[:i], " "); before != "" {
		if last := before[len(before)-1]; last == ':' || last == '=' {
			return false
		}
	}
	after := strings.TrimLeft(s[end:], " ")
	return after == "" || after[0] != ':'
}

// podLineShape is the shape of a pod log line: lineShape's, with quoted values (quoted) and e-mail addresses as <_>.
func podLineShape(line string, quoted bool) string { return podLineShapeValues(line, quoted, nil) }

// podLineShapeValues is podLineShape, handing each value it writes as <_> to value, in order, when value is not nil.
func podLineShapeValues(line string, quoted bool, value func(string)) string {
	took := func(v string) {
		if value != nil {
			value(v)
		}
	}
	var b strings.Builder
	b.Grow(len(line))
	space := false
	closing := -1 // the closing quote of the quote the scan is in
	for i := 0; i < len(line); {
		c := line[i]
		switch c {
		case ' ', '\t', '\n', '\f', '\r':
			if !space {
				b.WriteByte(' ')
			}
			space = true
			i++
			continue
		}
		space = false
		if quoted && (c == '"' || c == '\'') {
			switch {
			case i == closing:
				closing = -1
			case closing < 0:
				if end := quoteEnd(line, i); end > 0 {
					if quoteMasked(line, i, end) {
						took(line[i+1 : end-1])
						b.WriteByte(c)
						b.WriteString("<_>")
						b.WriteByte(c)
						i = end
						continue
					}
					closing = end - 1
				}
			}
		}
		if !isWordByte(c) || i > 0 && isWordByte(line[i-1]) {
			b.WriteByte(c)
			i++
			continue
		}
		// a word starts here
		if quoted {
			if n := emailAt(line, i); n > 0 {
				took(line[i : i+n])
				b.WriteString("<_>")
				i += n
				continue
			}
		}
		if uuidAt(line, i) {
			took(line[i : i+36])
			b.WriteString("<_>")
			i += 36
			continue
		}
		if n := ipAt(line, i); n > 0 {
			took(line[i : i+n])
			b.WriteString("<_>")
			i += n
			continue
		}
		j := i
		for j < len(line) && isWordByte(line[j]) {
			j++
		}
		word := line[i:j]
		if hexWord(word) {
			took(word)
			b.WriteString("<_>")
		} else {
			for k := 0; k < len(word); {
				if !isDigitByte(word[k]) {
					b.WriteByte(word[k])
					k++
					continue
				}
				from := k
				for k < len(word) && isDigitByte(word[k]) {
					k++
				}
				took(word[from:k])
				b.WriteString("<_>")
			}
		}
		i = j
	}
	out := strings.TrimSpace(b.String())
	if utf8.RuneCountInString(out) > logShapeChars {
		out = string([]rune(out)[:logShapeChars]) + "…"
	}
	return out
}

// Log levels a shape is ranked by: an error's words first, then a warning's, then the rest.
const (
	levelError = iota
	levelWarn
	levelOther
)

var (
	// A level the line writes itself: level=, "level":, severity, a bracketed or capitalised word, klog's letter.
	reOwnLevel = regexp.MustCompile(`(?:(?i:\b(?:level|lvl|severity|loglevel)["']?\s*[=:]\s*["']?)|\[)((?i:trace|debug|info|notice|warn|warning|error|err|fatal|panic|critical|crit|emerg|alert))\b` +
		`|\b(TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|FATAL|PANIC|CRITICAL)\b|^([IWEF])<_> `)
	reErrorWords = regexp.MustCompile(`(?i)\b(?:errors?|err|fatal|panic(?:ked)?|exception|traceback|critical|fail(?:ed|ure|s|ing)?|refused|denied|forbidden|unauthori[sz]ed|timed? ?out|unable|cannot|can't|could ?n[o']t|oom|out of memory|killed|crash(?:ed|ing)?|unreachable|unavailable|invalid|no such|not found)\b`)
	// an error's or an exception's class name: OutOfMemoryError, NullPointerException
	reErrorClass = regexp.MustCompile(`[a-z](?:Error|Exception)\b|OutOfMemory|OOMKilled`)
	reWarnWords  = regexp.MustCompile(`(?i)\b(?:warn(?:ing)?|deprecated|retry(?:ing)?|retries|slow|throttl(?:ed|ing))\b`)
)

// levelOf reads a shape's level: the one the line writes, else its words.
func levelOf(shape string) int {
	if m := reOwnLevel.FindStringSubmatch(shape); m != nil {
		word := strings.ToLower(m[1] + m[2] + m[3])
		switch word {
		case "error", "err", "fatal", "panic", "critical", "crit", "emerg", "alert", "e", "f":
			return levelError
		case "warn", "warning", "w":
			return levelWarn
		}
		return levelOther
	}
	switch {
	case reErrorWords.MatchString(shape), reErrorClass.MatchString(shape):
		return levelError
	case reWarnWords.MatchString(shape):
		return levelWarn
	}
	return levelOther
}
