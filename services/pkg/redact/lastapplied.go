package redact

import (
	"encoding/json"
	"regexp"
	"strings"
)

// The annotation kubectl.kubernetes.io/last-applied-configuration of an object made by `kubectl apply` holds the whole
// object again as one line of JSON, with the values of a ConfigMap's data as strings inside it. The line rules cannot
// read a line of JSON whose strings hold `\n` as two characters, so a copy of a configuration there would stay as it
// was. The value is read as JSON and goes through the JSON rules (every string through Text, the Alertmanager rule
// included) and is put back. A Secret's is dropped whole elsewhere (stripSecretDocuments). Python twin:
// app/services/redact.py `_mask_last_applied`.

var lastAppliedLine = regexp.MustCompile(`^([ \t]*)"?` + regexp.QuoteMeta(lastAppliedName) + `"?:[ \t]*(.*)$`)

// redactJSONValue runs the JSON rules over a value that is one JSON object as text. ok is false for any other value. A
// value that opens an object but is not whole JSON (cut by an output limit, or broken) cannot be read by the rules, and the
// annotation only repeats the object, so it goes whole as secretPlaceholder, the mark a Secret's copy already has.
func redactJSONValue(s string, o Options) (out string, st Stats, ok bool) {
	if !o.Enabled || !strings.HasPrefix(strings.TrimSpace(s), "{") {
		return s, st, false
	}
	if !json.Valid([]byte(strings.TrimSpace(s))) {
		st.add("secret", 1)
		return secretPlaceholder, st, true
	}
	return JSONNumbered(s, o, nil)
}

// maskLastAppliedText applies it to the annotation's line in YAML text: a block scalar, a quoted scalar or a flow mapping.
func maskLastAppliedText(s string, o Options, st *Stats) string {
	if !strings.Contains(s, lastAppliedName) {
		return s
	}
	o.PII = false // the whole text is read for personal data once, after this
	lines := strings.Split(s, "\n")
	out := make([]string, 0, len(lines))
	for i := 0; i < len(lines); i++ {
		m := lastAppliedLine.FindStringSubmatch(lines[i])
		if m == nil {
			out = append(out, lines[i])
			continue
		}
		rest := strings.TrimSpace(m[2])
		if rest == "" {
			out = append(out, lines[i])
			continue
		}
		head := lines[i][:len(lines[i])-len(m[2])]
		switch rest[0] {
		case '|', '>':
			var body []string
			end := i
			for j := i + 1; j < len(lines); j++ {
				l := lines[j]
				if strings.TrimSpace(l) == "" {
					body = append(body, "")
					continue
				}
				if amIndent(l) <= len(m[1]) {
					break
				}
				body = append(body, strings.TrimSpace(l))
				end = j
			}
			if end == i {
				out = append(out, lines[i])
				continue
			}
			text := strings.TrimSpace(strings.Join(body, "\n"))
			red, st2, ok := redactJSONValue(text, o)
			if !ok || red == text {
				out = append(out, lines[i:end+1]...)
			} else {
				pad := lines[i+1][:amIndent(lines[i+1])]
				out = append(out, lines[i], pad+red)
				st.merge(st2)
			}
			i = end
		case '\'':
			if len(rest) < 2 || rest[len(rest)-1] != '\'' {
				out = append(out, lines[i])
				continue
			}
			text := strings.ReplaceAll(rest[1:len(rest)-1], "''", "'")
			if red, st2, ok := redactJSONValue(text, o); ok && red != text {
				out = append(out, head+"'"+strings.ReplaceAll(red, "'", "''")+"'")
				st.merge(st2)
			} else {
				out = append(out, lines[i])
			}
		case '"':
			var text string
			if json.Unmarshal([]byte(rest), &text) != nil {
				out = append(out, lines[i])
				continue
			}
			if red, st2, ok := redactJSONValue(text, o); ok && red != text {
				out = append(out, head+jsonString(red))
				st.merge(st2)
			} else {
				out = append(out, lines[i])
			}
		case '{':
			if red, st2, ok := redactJSONValue(rest, o); ok && red != rest {
				out = append(out, head+red)
				st.merge(st2)
			} else {
				out = append(out, lines[i])
			}
		default:
			out = append(out, lines[i])
		}
	}
	return strings.Join(out, "\n")
}
