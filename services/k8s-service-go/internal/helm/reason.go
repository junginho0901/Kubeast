package helm

import (
	"errors"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/redact"
	"sigs.k8s.io/yaml"
)

// A release's description and an action's error carry the words of whatever failed. Besides the form rules (maskText),
// the values the Values tab hides are replaced in that text. A secret in the chart's own defaults is not hidden there and is not found here.

// minReasonValue is the shortest value searched for: shorter words are no credential and would cut into the reason.
const minReasonValue = 4

// fixedReasons are the descriptions Helm writes with nothing of the release in them.
var fixedReasons = map[string]bool{
	"Install complete": true, "Upgrade complete": true, "Uninstallation complete": true, "superseded by new release": true,
	"Initial install underway": true, "Preparing upgrade": true, "Dry run complete": true,
	"Deletion in progress (or silently failed)": true,
}

var rollbackReason = regexp.MustCompile(`^Rollback to \d+$`)

func fixedReason(reason string) bool {
	return reason == "" || fixedReasons[reason] || rollbackReason.MatchString(reason)
}

// releaseRef names a release. A value that stands in its name or namespace is not searched for: replacing it would cut
// into the object names of the reason, and where "***" stood would tell that the value is the name.
type releaseRef struct{ name, namespace string }

func (r releaseRef) holds(text string) bool {
	return strings.Contains(r.name, text) || strings.Contains(r.namespace, text)
}

// MaskReason is a revision's description as whoever may not reveal its values reads it; config is that revision's values.
func MaskReason(reason, name, namespace string, config map[string]interface{}) string {
	if fixedReason(reason) {
		return reason
	}
	return maskReason(reason, releaseRef{name, namespace}, config)
}

// omittedReason stands for a reason that may quote a hidden value this package cannot tell apart.
const omittedReason = "(the failure reason is omitted: it may quote a hidden value)"

// maskReason replaces in reason what configs hide and what reads as a credential by its form.
func maskReason(reason string, ref releaseRef, configs ...map[string]interface{}) string {
	return audit.MaskInvalidValues(maskText(hideStored(reason, ref, nil, configs...)))
}

// hideStored takes out of reason what configs hide, but not the texts in sent, which the reader wrote, and any
// difference of objects.
func hideStored(reason string, ref releaseRef, sent map[string]bool, configs ...map[string]interface{}) string {
	found := &keptValues{}
	unsure := false
	for _, config := range configs {
		plain := plainValues(config)
		addHidden(found, plain, shownValues(config), &unsure)
		object, _ := redact.Object(plainValues(config), maskOpts) // Object writes into what it is given
		addHidden(found, plain, object, &unsure)
	}
	if unsure {
		return omittedReason
	}
	var long []string
	searched := map[string]bool{}
	for _, text := range found.texts {
		for _, t := range []string{text, unquoted(text)} {
			if utf8.RuneCountInString(t) >= minReasonValue && !searched[t] && !sent[t] && !ref.holds(t) {
				long = append(long, t)
				searched[t] = true
			}
		}
	}
	found.texts = long
	return found.scrub(errors.New(cutDifferences(reason))).Error()
}

// The API server refuses some updates with the difference of the old and the new object after the sentence, and the old
// object holds values of an earlier revision, which the values searched for do not name. The sentence stays and the
// difference goes, up to the next of the errors Helm joins.
var (
	differenceHead = regexp.MustCompile(`^[\s\x{00a0}+-]*(@@ -\d|&?[A-Za-z0-9]+\.[A-Z]\w*\{|\{[A-Za-z0-9]+\.[A-Z]\w*\}[.:\[])`)
	joinedError    = regexp.MustCompile(` && (cannot patch "|failed to replace object|failed to create patch)`)
)

const omittedDifference = "(the difference between the objects is omitted)"

func cutDifferences(reason string) string {
	var out strings.Builder
	for {
		at := differenceAt(reason)
		if at < 0 {
			out.WriteString(reason)
			return out.String()
		}
		out.WriteString(reason[:at] + "\n" + omittedDifference)
		next := joinedError.FindStringIndex(reason[at:])
		if next == nil {
			return out.String()
		}
		reason = reason[at+next[0]:]
	}
}

// differenceAt is the offset of the line break before a difference, or -1: a line that reads as one, or any text on the
// lines after a "Forbidden:" sentence, so that a form not known here goes too.
func differenceAt(reason string) int {
	lines := strings.Split(reason, "\n")
	at, refused := 0, false
	for i := 1; i < len(lines); i++ {
		at += len(lines[i-1])
		refused = refused || strings.Contains(lines[i-1], "Forbidden:")
		switch {
		case strings.HasPrefix(lines[i], omittedDifference):
			refused = false // cut already
		case strings.TrimSpace(lines[i]) != "" && (refused || differenceHead.MatchString(lines[i])):
			return at
		}
		at++
	}
	return -1
}

// addHidden lists what value holds that shown, its masked copy, does not. A masked text that no longer parses is a nil
// map, under which every value counts as hidden. unsure is set for a text whose hidden parts cannot be told.
func addHidden(found *keptValues, value, shown interface{}, unsure *bool) {
	if shown == nil || reflect.DeepEqual(value, shown) {
		return
	}
	switch v := value.(type) {
	case map[string]interface{}:
		if s, ok := shown.(map[string]interface{}); ok {
			for key, inner := range v {
				if masked, there := s[key]; there {
					addHidden(found, inner, masked, unsure)
				} else {
					found.addTexts(inner)
				}
			}
			return
		}
	case []interface{}:
		if s, ok := shown.([]interface{}); ok && len(s) == len(v) {
			for i := range v {
				addHidden(found, v[i], s[i], unsure)
			}
			return
		}
	case string:
		if s, ok := shown.(string); ok {
			addHiddenText(found, v, s, unsure)
			found.texts = append(found.texts, v)
			return
		}
	}
	found.addTexts(value)
}

// addHiddenText lists the pieces of a text that masking changed: what placeholders stand for, what the lines that are gone
// assign and, for a text that holds documents, what differs inside them.
func addHiddenText(found *keptValues, value, shown string, unsure *bool) {
	parts, all := hiddenParts(value, shown)
	if lines, masked := strings.Split(value, "\n"), strings.Split(shown, "\n"); !all && len(lines) == len(masked) {
		parts, all = nil, true
		for i, line := range lines {
			if strings.TrimSpace(masked[i]) == "" || line == masked[i] {
				continue // a line that is gone is read below
			}
			inLine, told := hiddenParts(line, masked[i])
			parts, all = append(parts, inLine...), all && told
		}
	}
	for _, part := range parts {
		found.addTexts(part)
	}
	kept := map[string]bool{}
	for _, line := range strings.Split(shown, "\n") {
		kept[strings.TrimSpace(line)] = true
	}
	for _, line := range strings.Split(value, "\n") {
		if line = strings.TrimSpace(line); line == "" || kept[line] {
			continue
		}
		line = strings.TrimPrefix(line, "- ")
		if strings.HasPrefix(line, "kind:") || strings.HasPrefix(line, "apiVersion:") {
			continue
		}
		found.addTexts(line)
		for _, separator := range []string{": ", "="} {
			if _, after, ok := strings.Cut(line, separator); ok {
				after, _, _ = strings.Cut(after, " #")
				found.addTexts(strings.TrimSpace(after))
			}
		}
	}
	documents := documentsOf(value)
	if documents == nil {
		if !all {
			*unsure = true
		}
		return
	}
	masked := documentsOf(shown)
	for i, document := range documents {
		if len(masked) == len(documents) {
			addHidden(found, document, masked[i], unsure)
		} else {
			found.addTexts(withoutKind(document))
		}
	}
}

// documentsOf is the YAML or JSON documents a text holds, or nil when one of them is no map or list.
func documentsOf(text string) []interface{} {
	var out []interface{}
	for _, part := range strings.Split(text, "\n---") {
		var document interface{}
		if yaml.Unmarshal([]byte(part), &document) != nil {
			return nil
		}
		switch document.(type) {
		case map[string]interface{}, []interface{}:
			out = append(out, document)
		case nil:
		default:
			return nil
		}
	}
	return out
}

// withoutKind is a document without the words that name its kind, which every reason may use.
func withoutKind(document interface{}) interface{} {
	m, ok := document.(map[string]interface{})
	if !ok {
		return document
	}
	out := map[string]interface{}{}
	for key, inner := range m {
		if key != "kind" && key != "apiVersion" {
			out[key] = inner
		}
	}
	return out
}

// unquoted is text without the quotes around it, as a failure may name what a text wrote quoted.
func unquoted(text string) string {
	if len(text) < 2 || text[0] != text[len(text)-1] {
		return text
	}
	switch text[0] {
	case '"':
		if out, err := strconv.Unquote(text); err == nil {
			return out
		}
		return text[1 : len(text)-1]
	case '\'':
		return strings.ReplaceAll(text[1:len(text)-1], "''", "'")
	}
	return text
}

var placeholder = regexp.MustCompile(`<REDACTED:[^>]*>`)

// hiddenParts are the pieces of value that placeholders stand for in shown, as the password inside a URL; false when a
// placeholder's piece cannot be told.
func hiddenParts(value, shown string) ([]string, bool) {
	kept := placeholder.Split(shown, -1)
	if len(kept) < 2 {
		return nil, true
	}
	if !strings.HasPrefix(value, kept[0]) {
		return nil, false
	}
	rest := value[len(kept[0]):]
	var parts []string
	for i, next := range kept[1:] {
		at := strings.Index(rest, next)
		if i == len(kept)-2 {
			if !strings.HasSuffix(rest, next) {
				return parts, false
			}
			at = len(rest) - len(next)
		} else if next == "" || at < 0 {
			return parts, false
		}
		parts = append(parts, rest[:at])
		rest = rest[at+len(next):]
	}
	return parts, true
}

// maskedError is err with its reason masked, still what it wraps for errors.Is.
func maskedError(err error, ref releaseRef, configs ...map[string]interface{}) error {
	if err == nil {
		return nil
	}
	return reworded(err, maskReason(err.Error(), ref, configs...))
}

// reworded is err reading text, still what it wraps for errors.Is.
func reworded(err error, text string) error {
	if text == err.Error() {
		return err
	}
	return &scrubbedError{text: text, err: err}
}

// answeredTo is an upgrade's error as its sender, who may not reveal the values, reads it: the stored values and a
// difference of objects are out, what they sent stays, so no rule by form is applied. The row's text is as it was.
func answeredTo(err error, ref releaseRef, stored, sent map[string]interface{}) error {
	var both *recordedError
	if !errors.As(err, &both) {
		return err
	}
	own := &keptValues{}
	own.addTexts(sent)
	wrote := make(map[string]bool, len(own.texts))
	for _, text := range own.texts {
		wrote[text] = true
	}
	answer := reworded(both.error, hideStored(both.error.Error(), ref, wrote, stored, both.base))
	return &recordedError{error: answer, base: both.base, recorded: both.recorded}
}

// recordedError is an error answered whole to whoever sent the values, with the text the audit row keeps.
type recordedError struct {
	error
	// base is the values of the revision the SDK compared with: the deployed one, which a failed one may follow
	base     map[string]interface{}
	recorded error
}

func (e *recordedError) Unwrap() error { return e.error }

// scrubBoth takes the kept values out of an upgrade's error, both as answered and as recorded.
func (k *keptValues) scrubBoth(err error) error {
	var both *recordedError
	if errors.As(err, &both) {
		return &recordedError{error: k.scrub(both.error), base: both.base, recorded: k.scrub(both.recorded)}
	}
	return k.scrub(err)
}

// Recorded is err as an audit row may keep it.
func Recorded(err error) error {
	var both *recordedError
	if errors.As(err, &both) {
		return both.recorded
	}
	return err
}
