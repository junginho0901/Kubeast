package logsearch

import (
	"bytes"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/prometheus/common/model"
)

// MaxLogQLLength caps a LogQL query written by hand or by the AI.
const MaxLogQLLength = 4096

// ErrInvalidLogQL is a query the injector could not rewrite safely.
var ErrInvalidLogQL = errors.New("invalid LogQL")

// Matcher is one matcher added to every stream selector: = by default, != with Not, =~ with Regex (!~ with both).
type Matcher struct {
	Name  string
	Value string
	Not   bool
	Regex bool
}

// appendTo writes the matcher after b, its value a quoted literal.
func (m Matcher) appendTo(b []byte) []byte {
	b = append(b, m.Name...)
	switch {
	case m.Not && m.Regex:
		b = append(b, "!~"...)
	case m.Regex:
		b = append(b, "=~"...)
	case m.Not:
		b = append(b, "!="...)
	default:
		b = append(b, '=')
	}
	return strconv.AppendQuote(b, m.Value)
}

// appendMatchers writes matchers after b, separated by ", ".
func appendMatchers(b []byte, matchers []Matcher) []byte {
	for i, m := range matchers {
		if i > 0 {
			b = append(b, ", "...)
		}
		b = m.appendTo(b)
	}
	return b
}

// InjectMatchers adds matchers to every stream selector of a LogQL query, so a
// query written by hand cannot reach past the cluster and namespace it is run
// for. It does not parse LogQL: it scans the query with Loki's lexical rules
// for what is not a selector — "…" strings with Go escapes, `…` raw strings,
// '…' char literals, # and // line comments and /* */ block comments
// (pkg/logql/syntax/lex.go on text/scanner's GoTokens) — and treats every
// other "{" as the start of a selector, up to its "}". What the lexer skips
// cannot hide a selector from Loki either, and anything else is left for Loki
// to judge: a query this rewrite misunderstands fails there instead of
// reaching further. Matchers already in a selector stay (Loki ANDs them), so
// a user's own cluster or namespace matcher cannot widen the scope.
func InjectMatchers(query string, matchers []Matcher) (string, error) {
	return injectMatchers(query, matchers, nil)
}

// injectMatchers is InjectMatchers that also hands each rewritten selector, braces included, to selector (nil: none).
func injectMatchers(query string, matchers []Matcher, selector func(string)) (string, error) {
	if len(query) > MaxLogQLLength {
		return "", fmt.Errorf("%w: longer than %d bytes", ErrInvalidLogQL, MaxLogQLLength)
	}
	if !utf8.ValidString(query) || strings.ContainsRune(query, 0) {
		return "", fmt.Errorf("%w: not valid UTF-8", ErrInvalidLogQL)
	}
	if strings.TrimSpace(query) == "" {
		return "", fmt.Errorf("%w: empty query", ErrInvalidLogQL)
	}
	added := appendMatchers(nil, matchers)

	out := make([]byte, 0, len(query)+len(matchers)*48)
	selectors := 0
	inSelector := false
	bodyStart := 0 // where the current selector's body starts in out
	selStart := 0  // where its "{" is in out
	for i := 0; i < len(query); {
		c := query[i]
		switch {
		case c == '#' || (c == '/' && i+1 < len(query) && query[i+1] == '/'):
			// a line comment, copied through up to (not including) the newline
			end := strings.IndexByte(query[i:], '\n')
			if end < 0 {
				end = len(query) - i
			}
			out = append(out, query[i:i+end]...)
			i += end
		case c == '/' && i+1 < len(query) && query[i+1] == '*':
			end := strings.Index(query[i+2:], "*/")
			if end < 0 {
				return "", fmt.Errorf("%w: unterminated comment", ErrInvalidLogQL)
			}
			out = append(out, query[i:i+2+end+2]...)
			i += 2 + end + 2
		case c == '"' || c == '\'' || c == '`':
			n, err := literalLen(query[i:])
			if err != nil {
				return "", err
			}
			out = append(out, query[i:i+n]...)
			i += n
		case c == '{':
			if inSelector {
				return "", fmt.Errorf("%w: a selector inside a selector", ErrInvalidLogQL)
			}
			inSelector = true
			selStart = len(out)
			out = append(out, '{')
			out = append(out, added...)
			bodyStart = len(out)
			i++
		case c == '}':
			if !inSelector {
				return "", fmt.Errorf("%w: unexpected }", ErrInvalidLogQL)
			}
			// copied: the body is cut off out and written back after the
			// separator, as it was (a trailing line comment must keep its
			// newline before the brace)
			body := append([]byte(nil), out[bodyStart:]...)
			out = out[:bodyStart]
			if len(bytes.TrimSpace(body)) > 0 {
				if len(added) > 0 {
					out = append(out, ", "...)
				}
				out = append(out, body...)
			}
			out = append(out, '}')
			if selector != nil {
				selector(string(out[selStart:]))
			}
			inSelector = false
			selectors++
			i++
		default:
			out = append(out, c)
			i++
		}
	}
	if inSelector {
		return "", fmt.Errorf("%w: unterminated stream selector", ErrInvalidLogQL)
	}
	if selectors == 0 {
		return "", fmt.Errorf("%w: no stream selector", ErrInvalidLogQL)
	}
	return string(out), nil
}

// checkRanges refuses a metric query whose range selector ("[30d]") reads further back than longest (Loki's
// max_query_range): each point of it reads that much of the store whatever the request's own range. 0: no limit, the
// query goes as it is. query is one InjectMatchers took, so its strings and comments are whole.
func checkRanges(query string, longest time.Duration) error {
	if longest == 0 {
		return nil
	}
	for i := 0; i < len(query); i++ {
		switch c := query[i]; {
		case c == '"' || c == '\'' || c == '`':
			n, err := literalLen(query[i:])
			if err != nil {
				return err
			}
			i += n - 1
		case c == '#' || (c == '/' && i+1 < len(query) && query[i+1] == '/'):
			if end := strings.IndexByte(query[i:], '\n'); end >= 0 {
				i += end
			} else {
				i = len(query)
			}
		case c == '/' && i+1 < len(query) && query[i+1] == '*':
			i += 2 + strings.Index(query[i+2:], "*/") + 1
		case c == '[':
			end := strings.IndexByte(query[i:], ']')
			if end < 0 {
				return fmt.Errorf("%w: unterminated range", ErrInvalidLogQL)
			}
			text := strings.TrimSpace(query[i+1 : i+end])
			d, err := time.ParseDuration(text)
			if err != nil {
				var p model.Duration
				p, err = model.ParseDuration(text)
				d = time.Duration(p)
			}
			if err != nil {
				return fmt.Errorf("%w: the range [%s] is not a duration", ErrInvalidLogQL, text)
			}
			if d > longest {
				return fmt.Errorf("%w: the range [%s] is longer than %s, the most this installation lets a range selector read (features.logSearch.maxRangeSelector)", ErrInvalidLogQL, text, longest)
			}
			i += end
		}
	}
	return nil
}

// literalLen is the length of the string, raw string or char literal that
// starts s (its opening quote included), the way text/scanner reads them: a
// backslash escapes the next byte in "…" and '…', nothing does in `…`, and
// only a raw string may hold a newline.
func literalLen(s string) (int, error) {
	quote := s[0]
	for i := 1; i < len(s); i++ {
		switch {
		case s[i] == quote:
			return i + 1, nil
		case s[i] == '\\' && quote != '`':
			i++
		case s[i] == '\n' && quote != '`':
			return 0, fmt.Errorf("%w: newline in a %c literal", ErrInvalidLogQL, quote)
		}
	}
	return 0, fmt.Errorf("%w: unterminated %c literal", ErrInvalidLogQL, quote)
}

// CountSelectors is the number of stream selectors InjectMatchers rewrites in
// query, -1 when it refuses the query.
func CountSelectors(query string) int {
	out, err := InjectMatchers(query, []Matcher{{Name: "__kubeast_count__", Value: "1"}})
	if err != nil {
		return -1
	}
	return strings.Count(out, `__kubeast_count__="1"`)
}

// Selectors are the distinct stream selectors of query, as InjectMatchers reads them, in order.
func Selectors(query string) ([]string, error) {
	var out []string
	seen := map[string]bool{}
	_, err := injectMatchers(query, nil, func(s string) {
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	})
	return out, err
}
