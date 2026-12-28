package redact

import (
	"regexp"
	"strings"

	"go.yaml.in/yaml/v3"
)

// A YAML value written in quotes can hold a whole file, its line breaks written as `\n`, folded over several lines or both,
// which the line rules cannot read. Such a value is read as YAML, goes through the same rules and is written back as a
// double-quoted scalar of the same meaning; with nothing to mask it stays as it came. Under a credential's key a value
// that goes over several lines goes whole, since the line rules read only its first. Python twin: app/services/redact.py
// `_mask_quoted_scalars`.

// quotedOpen: a line that opens a quoted value. Group 1 = the key, when the line has one, 2 = the quote.
var quotedOpen = regexp.MustCompile(`^[ \t]*(?:-[ \t]+)*(?:("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|(?:[^ \t\r"'\[\]{}#\-]|-[^ \t"'\[\]{}#])(?:[ \t]*[^ \t"'\[\]{}#])*?)[ \t]*:[ \t]+)?(["'])`)

// fileKey: a key named as a file is one, whose text may be a single line.
var fileKey = regexp.MustCompile(`\.(?:ya?ml|properties|env|conf|cfg|ini|toml)$`)

// cutEscape: what is left of an escape at the end of a cut double-quoted text.
var cutEscape = regexp.MustCompile(`\\(?:x[0-9A-Fa-f]?|u[0-9A-Fa-f]{0,3}|U[0-9A-Fa-f]{0,7})?$`)

// quotedEnd is where the value opened at s[q] ends: past its closing quote, or, when it has none, at the end of the last
// line indented deeper than the line that opened it, which is all a YAML value can take.
func quotedEnd(s string, q, indent int) (end int, closed bool) {
	quote := s[q]
	for i := q + 1; i < len(s); i++ {
		switch c := s[i]; {
		case c == '\\' && quote == '"' && i+1 < len(s) && s[i+1] != '\n':
			i++
		case c == quote && quote == '\'' && i+1 < len(s) && s[i+1] == '\'':
			i++
		case c == quote:
			return i + 1, true
		case c == '\n':
			j := i + 1
			for j < len(s) && (s[j] == ' ' || s[j] == '\t') {
				j++
			}
			if j < len(s) && s[j] != '\n' && s[j] != '\r' && j-i-1 <= indent {
				return len(strings.TrimRight(s[:i], " \t\r\n")), false
			}
		}
	}
	return len(strings.TrimRight(s, " \t\r\n")), false
}

// escapesAsInPython spells a double-quoted text for Go's YAML, which reads two escapes another way than the YAML library of
// ai-service: it refuses an escaped slash, which JSON and YAML have, and takes an escaped apostrophe, which they have not.
func escapesAsInPython(lit string) (string, bool) {
	if !strings.Contains(lit, `\/`) && !strings.Contains(lit, `\'`) {
		return lit, true
	}
	var out strings.Builder
	at := 0
	for i := 0; i+1 < len(lit); i++ {
		if lit[i] != '\\' {
			continue
		}
		switch i++; lit[i] {
		case '\'':
			return "", false
		case '/':
			out.WriteString(lit[at : i-1])
			at = i
		}
	}
	return out.String() + lit[at:], true
}

func decodeQuoted(lit string, closed bool) (string, bool) {
	if !closed {
		if lit[0] == '"' {
			lit = cutEscape.ReplaceAllStringFunc(lit, func(m string) string {
				before := len(lit) - len(m)
				if (before-len(strings.TrimRight(lit[:before], `\`)))%2 == 1 {
					return m[1:] // the backslash is the second of a pair
				}
				return ""
			})
		}
		lit += lit[:1]
	}
	if lit[0] == '"' {
		var ok bool
		if lit, ok = escapesAsInPython(lit); !ok {
			return "", false
		}
	}
	var v string
	if yaml.Unmarshal([]byte(lit), &v) != nil {
		return "", false
	}
	return v, true
}

// maskAsWritten runs the rules on a single-quoted value's lines as they are written, the first one indented as the others
// are: reading it as YAML drops the indentation, and with it which key holds which. The result is single-quoted again.
func maskAsWritten(lit string, closed bool, o Options, n *Numbers) (string, Stats) {
	body := lit[1:]
	if closed {
		body = body[:len(body)-1]
	}
	body = strings.ReplaceAll(body, "''", "'")
	indent := -1
	for _, line := range strings.Split(body, "\n")[1:] {
		if strings.TrimSpace(line) != "" && (indent < 0 || amIndent(line) < indent) {
			indent = amIndent(line)
		}
	}
	pad := strings.Repeat(" ", max(indent, 0))
	red, st := TextNumbered(pad+body, o, n)
	if red = strings.TrimPrefix(red, pad); red == body {
		return lit, Stats{}
	}
	return "'" + strings.ReplaceAll(red, "'", "''") + "'", st
}

func maskQuotedScalars(s string, o Options, n *Numbers, st *Stats) string {
	if !strings.ContainsAny(s, `"'`) {
		return s
	}
	var out strings.Builder
	at, budget := 0, 4*len(s)+1<<16
	for start := 0; start < len(s) && budget > 0; {
		eol := strings.IndexByte(s[start:], '\n')
		if eol < 0 {
			eol = len(s)
		} else {
			eol += start
		}
		line := s[start:eol]
		m := quotedOpen.FindStringSubmatchIndex(line)
		from := start
		start = eol + 1
		if m == nil {
			continue
		}
		q := eol - len(line) + m[4]
		end, closed := quotedEnd(s, q, amIndent(line))
		if end <= q+1 {
			continue
		}
		budget -= end - q
		after := strings.IndexByte(s[end:], '\n')
		if after < 0 {
			after = len(s)
		} else {
			after += end
		}
		// a comma ends a line of a JSON answer that was cut and so is read as text
		if rest := s[end:after]; closed {
			if t := strings.TrimSpace(rest); t != "" && t != "," && (t[0] != '#' || rest[0] != ' ' && rest[0] != '\t') {
				continue
			}
		}
		lit := s[q:end]
		long := strings.Contains(lit, "\n")
		key := ""
		if m[2] >= 0 {
			key = strings.Trim(line[m[2]:m[3]], `"'`)
		}
		file := fileKey.MatchString(key)
		if !long && !file && !strings.Contains(lit, `\`) {
			continue
		}
		text, ok := decodeQuoted(lit, closed)
		if !ok {
			continue
		}
		if long && key == "value" && from > 0 {
			key = envName(key, s[strings.LastIndexByte(s[:from-1], '\n')+1:from-1])
		}
		repl := ""
		switch {
		case long && o.on("key_name") && key != "" && keyIsSensitive(key):
			if !valueStays(key, text) {
				repl = lit[:1] + "<REDACTED:" + key + ">" + lit[:1]
				st.add("key_name", 1)
			}
		default:
			if long && lit[0] == '\'' {
				if kept, found := maskAsWritten(lit, closed, o, n); kept != lit {
					repl = kept
					text, _ = decodeQuoted(kept, true)
					st.merge(found)
				}
			}
			if file || strings.Contains(text, "\n") {
				if red, found := TextNumbered(text, o, n); red != text {
					repl = jsonString(red)
					st.merge(found)
				}
			}
		}
		if repl != "" {
			if !closed {
				repl = repl[:len(repl)-1]
			}
			out.WriteString(s[at:q])
			out.WriteString(repl)
			at = end
		}
		start = after + 1
	}
	if at == 0 {
		return s
	}
	out.WriteString(s[at:])
	return out.String()
}
