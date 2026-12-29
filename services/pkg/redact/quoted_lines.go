package redact

import (
	"regexp"
	"strings"
)

// A value that holds a double quote and a long plain scalar that goes on over lines are read here, not by the line
// rules. Python twin: app/services/redact.py `_mask_quoted_lines` and `_mask_folded_values`.

// valueLine is keyValueLine's prefix with all of the rest of the line as the value. Group 1 = prefix, 2 = key,
// 3 = value, 4 = trailing space and carriage return.
var valueLine = regexp.MustCompile(`^([ \t]*-?[ \t]*(?:export[ \t]+)?"?([A-Za-z0-9_.\-]+)"?[ \t]*[:=][ \t]*)([^\r\n]*?)([ \t]*\r?)$`)

// closingQuote is the index after the quote that closes the one s starts with, -1 if none does.
func closingQuote(s string) int {
	for i := 1; i < len(s); i++ {
		switch {
		case s[i] == '\\' && s[0] == '"':
			i++
		case s[i] == '\'' && s[0] == '\'' && i+1 < len(s) && s[i+1] == '\'':
			i++
		case s[i] == s[0]:
			return i + 1
		}
	}
	return -1
}

// quoteMask is value, which holds a double quote, with the credential out; false when it is left to the other rules.
func quoteMask(key, value string) (string, bool) {
	placeholder := "<REDACTED:" + key + ">"
	switch value[0] {
	case '|', '>':
		return "", false
	case '{', '[':
		if t := strings.TrimRight(value, ", "); len(t) == 1 || strings.HasSuffix(t, "}") || strings.HasSuffix(t, "]") {
			return "", false // a mapping or a list, whose members have their own keys
		}
	case '"', '\'':
		if end := closingQuote(value); end > 0 {
			inner, rest := value[1:end-1], value[end:]
			after := strings.TrimSpace(rest)
			closed := strings.Trim(rest, "}], \t") == "" || strings.HasPrefix(after, ",") ||
				after != "" && (rest[0] == ' ' || rest[0] == '\t')
			if closed {
				if !strings.Contains(inner, `"`) || valueStays(key, inner) {
					return "", false
				}
				return value[:1] + placeholder + value[:1] + rest, true
			}
		}
	}
	body, comma := value, ""
	if t := strings.TrimRight(value, " \t"); strings.HasSuffix(t, ",") {
		body, comma = strings.TrimRight(t[:len(t)-1], " \t"), ","
	}
	if valueStays(key, body) {
		return "", false
	}
	if len(body) > 1 && (body[0] == '"' || body[0] == '\'') && body[len(body)-1] == body[0] {
		return body[:1] + placeholder + body[:1] + comma, true
	}
	return placeholder + comma, true
}

// maskQuotedLines masks a credential's value that holds a double quote, to the end of its line.
func maskQuotedLines(s string, st *Stats) string {
	if !strings.Contains(s, `"`) {
		return s
	}
	lines := strings.Split(s, "\n")
	for i, line := range lines {
		// the key is a credential's, or an env entry's `value`: the rest need no regexp
		if !strings.Contains(line, `"`) || nextCredentialWord(line, 0) < 0 && !strings.Contains(line, "value") {
			continue
		}
		m := valueLine.FindStringSubmatch(line)
		if m == nil || !strings.Contains(m[3], `"`) {
			continue
		}
		name := m[2]
		if i > 0 {
			name = envName(name, lines[i-1])
		}
		if !keyIsSensitive(name) || leftToTheWordRule(m[2], line, inlinePair) {
			continue
		}
		if value, ok := quoteMask(name, m[3]); ok {
			lines[i] = m[1] + value + m[4]
			st.add("key_name", 1)
		}
	}
	return strings.Join(lines, "\n")
}

// foldedKey: a `key: value` line whose plain value has spaces. Group 1 = what stands before the key, 2 = the key,
// 3 = through the spaces after the colon, 4 = the value.
var foldedKey = regexp.MustCompile(`^([ \t]*(?:-[ \t]+)?)"?([A-Za-z0-9_.\-]+)"?([ \t]*:[ \t]+)([^ \t\r\n"'|>\[{#<][^\r\n]* [^\r\n]*?)(\r?)$`)

// foldAt: a YAML writer folds a plain scalar at a space once its line is about 80 columns long.
const foldAt = 60

// maskFoldedValues replaces a credential's plain value that goes on over deeper lines with one placeholder.
func maskFoldedValues(s string, st *Stats) string {
	if !strings.Contains(s, "\n") {
		return s
	}
	lines := strings.Split(s, "\n")
	out := make([]string, 0, len(lines))
	for i := 0; i < len(lines); i++ {
		line := lines[i]
		out = append(out, line)
		if len(line) < foldAt {
			continue
		}
		m := foldedKey.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		name := m[2]
		if i > 0 {
			name = envName(name, lines[i-1])
		}
		if !keyIsSensitive(name) || valueStays(name, m[4]) {
			continue
		}
		end := i + 1
		for ; end < len(lines); end++ {
			next := strings.TrimSpace(lines[end])
			if next == "" || indentOf(lines[end]) <= len(m[1]) || strings.Contains(next, ": ") ||
				strings.HasSuffix(next, ":") || strings.HasPrefix(next, "- ") || strings.HasPrefix(next, "#") {
				break
			}
		}
		if end == i+1 {
			continue
		}
		out[len(out)-1] = m[1] + line[len(m[1]):len(line)-len(m[4])-len(m[5])] + "<REDACTED:" + name + ">" + m[5]
		st.add("key_name", 1)
		i = end - 1
	}
	return strings.Join(out, "\n")
}
