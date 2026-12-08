package logsearch

import (
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// vlTok is one token of a LogsQL query as VictoriaLogs v1.55.0 splits it. depth is the number of open parentheses
// before the token (a "(" has the depth outside it, a ")" the depth outside it as well).
type vlTok struct {
	text   string
	quoted bool
	depth  int
}

// isTokenRune is the store's word character: lib/logstorage/filter_phrase.go isTokenRune (ASCII letters, digits and _;
// beyond ASCII unicode.IsLetter, unicode.IsDigit and _).
func isTokenRune(c rune) bool {
	if c < utf8.RuneSelf {
		return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_'
	}
	return unicode.IsLetter(c) || unicode.IsDigit(c)
}

// vlTokens splits q the way VictoriaLogs v1.55.0's lexer does (lib/logstorage/parser.go, lexer.nextToken, lines 275-372):
// unicode.IsSpace runs are skipped, a # starts a comment to the end of the line (any number of them), a run of word
// runes is one token, "…" and `…` go through strconv.QuotedPrefix and Unquote, '…' through UnquoteChar, "=~" "!~" "!="
// are one token and any other rune is a token of its own. ok is false where the lexer cannot tell (invalid UTF-8, a
// quote that does not end or does not unquote): the store would read what follows as plain tokens, so a caller that
// guards the query must refuse it.
func vlTokens(q string) (toks []vlTok, ok bool) {
	s := q
	depth := 0
	for {
		for len(s) > 0 {
			r, size := utf8.DecodeRuneInString(s)
			if r == utf8.RuneError && size <= 1 {
				return nil, false
			}
			if unicode.IsSpace(r) {
				s = s[size:]
				continue
			}
			if r == '#' {
				if n := strings.IndexByte(s, '\n'); n < 0 {
					s = ""
				} else {
					s = s[n+1:]
				}
				continue
			}
			break
		}
		if len(s) == 0 {
			return toks, true
		}
		r, size := utf8.DecodeRuneInString(s)
		if r == utf8.RuneError && size <= 1 {
			return nil, false
		}
		if isTokenRune(r) {
			n := 0
			for n < len(s) {
				c, sz := utf8.DecodeRuneInString(s[n:])
				if c == utf8.RuneError && sz <= 1 || !isTokenRune(c) {
					break
				}
				n += sz
			}
			toks = append(toks, vlTok{text: s[:n], depth: depth})
			s = s[n:]
			continue
		}
		switch r {
		case '"', '`':
			prefix, err := strconv.QuotedPrefix(s)
			if err != nil {
				return nil, false
			}
			text, err := strconv.Unquote(prefix)
			if err != nil {
				return nil, false
			}
			toks = append(toks, vlTok{text: text, quoted: true, depth: depth})
			s = s[len(prefix):]
		case '\'':
			var b []byte
			for !strings.HasPrefix(s[size:], "'") {
				ch, _, tail, err := strconv.UnquoteChar(s[size:], '\'')
				if err != nil {
					return nil, false
				}
				b = utf8.AppendRune(b, ch)
				size = len(s) - len(tail)
			}
			size++
			toks = append(toks, vlTok{text: string(b), quoted: true, depth: depth})
			s = s[size:]
		case '=', '!':
			n := size
			if r == '=' && strings.HasPrefix(s[size:], "~") || r == '!' && (strings.HasPrefix(s[size:], "~") || strings.HasPrefix(s[size:], "=")) {
				n++
			}
			toks = append(toks, vlTok{text: s[:n], depth: depth})
			s = s[n:]
		case '(':
			toks = append(toks, vlTok{text: "(", depth: depth})
			depth++
			s = s[size:]
		case ')':
			if depth > 0 {
				depth--
			}
			toks = append(toks, vlTok{text: ")", depth: depth})
			s = s[size:]
		default:
			toks = append(toks, vlTok{text: s[:size], depth: depth})
			s = s[size:]
		}
	}
}

// word is the token read as a keyword: the store compares strings.ToLower(token) with its keywords and never a quoted token
// (lexer.isKeywordAny, lines 251-257).
func (t vlTok) word() string {
	if t.quoted {
		return ""
	}
	return strings.ToLower(t.text)
}

// isOpen is an unquoted "(".
func (t vlTok) isOpen() bool { return !t.quoted && t.text == "(" }

// hasOptions is whether the keyword options, then (, is in the query where the store reads keywords. A query the lexer
// cannot split counts as holding it.
func hasOptions(q string) bool {
	toks, ok := vlTokens(q)
	if !ok {
		return true
	}
	return optionsIn(toks)
}

func optionsIn(toks []vlTok) bool {
	for i := 0; i+1 < len(toks); i++ {
		if toks[i].word() == "options" && toks[i+1].isOpen() {
			return true
		}
	}
	return false
}

// hasPipe is whether a | stands outside a string and a comment (false for a query the lexer cannot split: checkLogsQL
// refuses that one).
func hasPipe(q string) bool {
	toks, ok := vlTokens(q)
	if !ok {
		return false
	}
	for _, t := range toks {
		if !t.quoted && t.text == "|" {
			return true
		}
	}
	return false
}

// statsFunctions are the stats pipe functions of LogsQL as the documentation of VictoriaLogs v1.55.0 lists them
// (docs/victorialogs/logsql.md, "Stats pipe functions").
var statsFunctions = map[string]bool{
	"any": true, "avg": true, "count": true, "count_empty": true, "count_uniq": true, "count_uniq_hash": true,
	"field_max": true, "field_min": true, "histogram": true, "json_values": true, "max": true, "median": true,
	"min": true, "quantile": true, "rate": true, "rate_sum": true, "row_any": true, "row_max": true, "row_min": true,
	"stddev": true, "sum": true, "sum_len": true, "uniq_values": true, "values": true,
}

// isStats is whether the query has a pipe, outside strings, comments and parentheses, that starts with stats, by, or a
// stats function and its (: its answer is numbers per group, not lines.
func isStats(q string) bool {
	toks, ok := vlTokens(q)
	if !ok {
		return false
	}
	for i := 0; i+1 < len(toks); i++ {
		if toks[i].quoted || toks[i].text != "|" || toks[i].depth != 0 {
			continue
		}
		word := toks[i+1].word()
		if word == "stats" || word == "by" {
			return true
		}
		if statsFunctions[word] && i+2 < len(toks) && toks[i+2].isOpen() && toks[i+2].depth == 0 {
			return true
		}
	}
	return false
}
