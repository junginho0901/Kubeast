package redact

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// storedRules are Text's rules that Stored runs: the URL ones (passwords and webhook addresses) and the Alertmanager one.
// Secret documents are stripped whatever the rules say.
var storedRules = Options{Enabled: true, alertmanager: true, Disabled: map[string]bool{
	"key_name": true, "private_key": true, "authorization": true, "jwt": true, "aws_key": true, "provider_key": true,
}}

// urlReference is a URL whose password is only a reference to a value kept elsewhere: $(X), ${X} or {{.X}}.
var urlReference = regexp.MustCompile(`(://[^:/\s@"']*:(?:\$\([A-Za-z0-9_.\-]+\)|\$\{[A-Za-z0-9_.\-]+\}|\{\{\.?[A-Za-z0-9_.\-]+\}\}))@`)

// heldReference is where storedText set a reference apart.
var heldReference = regexp.MustCompile(` kubeast-reference-([0-9]+) `)

// Stored masks a value as it is stored in the cluster, for the screen of one who may read it but neither save it nor
// reveal Secrets: the secret fields of an Alertmanager configuration, the password of a URL, the webhook addresses that
// are secret themselves and the values of a Secret written inside. Unlike Text it masks nothing by a key's name, and
// does not read the redaction settings. It gives s back as it is, and 0, when there is nothing of those shapes.
func Stored(s string) (string, int) {
	// each shape says one of these: most values cost these searches only
	if !strings.Contains(s, "://") && !strings.Contains(s, `:\/\/`) && !strings.Contains(s, "receivers") && !strings.Contains(s, "Secret") &&
		!containsFold(s, "hooks.slack") && !containsFold(s, "discord") && !containsFold(s, ".logic.azure.com") {
		return s, 0
	}
	if start := jsonStart(s); start >= 0 && json.Valid([]byte(s[start:])) {
		var st Stats
		head, count := storedText(s[:start])
		if namesSecret(s) {
			// a JSON Secret is stripped as a whole document, then read on as any JSON
			stripped, n := stripSecretDocuments(s[start:])
			s, start, count = head+stripped, len(head), count+n
			if !json.Valid([]byte(s[start:])) {
				return s, count
			}
		} else {
			s, start = head+s[start:], len(head)
		}
		w := jsonRewriter{src: s, st: &st}
		w.pos = start
		w.storedValue(start, jsonValueEnd(s, start), 0)
		w.out.WriteString(s[w.pos:])
		return head + w.out.String(), count + st.Count
	}
	return storedText(s)
}

func storedText(s string) (string, int) {
	in, count := s, 0
	if namesSecret(s) {
		s, count = stripSecretDocuments(s)
	}
	// a reference is set apart from its @ while the URL rule reads, which then finds no password there
	var held []string
	if strings.Contains(s, "://") {
		s = urlReference.ReplaceAllStringFunc(s, func(m string) string {
			held = append(held, m)
			return fmt.Sprintf(" kubeast-reference-%d ", len(held)-1)
		})
	}
	s, st := Text(s, storedRules)
	if count+st.Count == 0 {
		return in, 0
	}
	if len(held) > 0 {
		s = heldReference.ReplaceAllStringFunc(s, func(m string) string {
			i, err := strconv.Atoi(heldReference.FindStringSubmatch(m)[1])
			if err != nil || i >= len(held) {
				return m
			}
			return held[i]
		})
	}
	return s, count + st.Count
}

// storedValue rewrites the strings of one JSON value as Stored does, leaving every other byte as it came. am is where the
// value stands in an Alertmanager configuration, as walk counts it.
func (w *jsonRewriter) storedValue(start, end, am int) {
	switch w.src[start] {
	case '"':
		value, _ := w.stringOf(start, end)
		if out, n := Stored(value); n > 0 {
			w.replace(start, end, jsonString(out))
			w.st.Count += n
		}
	case '[':
		for _, e := range w.elements(start, end) {
			w.storedValue(e[0], e[1], am)
		}
	case '{':
		members := w.members(start, end)
		hasReceivers := false
		for _, m := range members {
			hasReceivers = hasReceivers || m.key == "receivers" && w.src[m.valueStart] == '['
		}
		for _, m := range members {
			first := w.src[m.valueStart]
			value, isText := w.stringOf(m.valueStart, m.valEnd)
			if startsNumber(first) {
				value, isText = w.src[m.valueStart:m.valEnd], true // a password written as a number
			}
			switch {
			case am == 3 && m.key == "secrets":
				w.maskHeaderSecrets(m.valueStart, m.valEnd)
				continue
			case am == 2 && m.key == "proxy_connect_header" && first == '{':
				for _, h := range w.members(m.valueStart, m.valEnd) {
					w.maskHeaderSecrets(h.valueStart, h.valEnd)
				}
				continue
			case (am == 2 || am == 3) && isText && value != "" && value != amOwnPlaceholder && value != alertmanagerPlaceholder && amKeyIsSecret(m.key):
				w.replace(m.valueStart, m.valEnd, `"`+alertmanagerPlaceholder+`"`)
				w.st.add("alertmanager", 1)
				continue
			}
			child := am
			switch {
			case m.key == "receivers" && first == '[':
				child = 1
			case (m.key == "global" || m.key == "event_recorder") && first == '{' && hasReceivers:
				child = 2
			case m.key == "tracing" && first == '{' && hasReceivers:
				child = 4
			case am == 1 && first == '[' && amIsConfigs(m.key):
				child = 2
			case (am == 2 || am == 4) && normalizeKey(m.key) == "http_headers":
				child = 3
			}
			w.storedValue(m.valueStart, m.valEnd, child)
		}
	}
}
