// What a call filters, cuts or computes from is masked first. A filter that runs over values — a jq program, a
// jsonpath or go-template, a column path, a grep, a diff — can take them apart, or ask a yes/no question about them,
// and the masking of the answer (handleCall) then no longer knows what it sees. So the filter gets the masked text,
// and the answer is masked again.

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

type numbersKey struct{}

// withNumbers hands the request's personal data number table to the reads, so a value masked before a filter keeps
// the number the answer gives it.
func withNumbers(ctx context.Context, numbers *redact.Numbers) context.Context {
	return context.WithValue(ctx, numbersKey{}, numbers)
}

func numbersOf(ctx context.Context) *redact.Numbers {
	if n, _ := ctx.Value(numbersKey{}).(*redact.Numbers); n != nil {
		return n
	}
	return &redact.Numbers{}
}

// numbersLock: one table is not made for two writers.
var numbersLock sync.Mutex

// maskRead masks JSON a filter is about to read, as the answer's masking would; false when text is not JSON.
func maskRead(ctx context.Context, text string) (string, bool) {
	numbersLock.Lock()
	defer numbersLock.Unlock()
	numbers := numbersOf(ctx)
	masked, stats, ok := redact.JSONNumbered(text, redactOpts, numbers)
	if !ok {
		return "", false
	}
	numbers.KeepOwn()
	countReadStats(ctx, stats)
	if stats.Count > 0 {
		recordMaskedPlaces(ctx, masked)
	}
	return masked, true
}

// maskReadText is maskRead for plain text, such as a log whose lines a grep picks from.
func maskReadText(ctx context.Context, text string) string {
	numbersLock.Lock()
	defer numbersLock.Unlock()
	numbers := numbersOf(ctx)
	masked, stats := redact.TextNumbered(text, redactOpts, numbers)
	numbers.KeepOwn()
	countReadStats(ctx, stats)
	return masked
}

// maskedValuesNote goes with the answer of a filter whose expression reads masked values.
const maskedValuesNote = "Some values the expression reads were masked before it ran, and a masked value matches no comparison: " +
	"an empty result, a count or a no from it does not show that nothing exists. Select by another field, such as the name or a label, " +
	"and do not answer that there is none from this alone."

// showsMask: the results print a mask, so the answer says itself that values were masked.
func showsMask(results []json.RawMessage) bool {
	for _, r := range results {
		if maskedMark.Match(r) || bytes.Contains(r, []byte(`\u003cREDACTED`)) {
			return true
		}
	}
	return false
}

var (
	escapedPlaceholder = regexp.MustCompile(`\\u003c(REDACTED|(EMAIL|PHONE|RRN|CARD)_[0-9]+\\u003e)`)
	jsonStringLiteral  = regexp.MustCompile(`"(?:[^"\\]|\\.)*"`)
)

// readablePlaceholders writes <, > and & as they are in the strings of a JSON answer that hold a placeholder. The
// answer's masking writes a string it rewrites so; one whose value was masked before the answer was encoded keeps the
// encoder's \u003c, which a reader of the answer does not take for the placeholder.
func readablePlaceholders(answer string) string {
	if !escapedPlaceholder.MatchString(answer) {
		return answer
	}
	return jsonStringLiteral.ReplaceAllStringFunc(answer, func(s string) string {
		if !escapedPlaceholder.MatchString(s) {
			return s
		}
		var b strings.Builder
		for i := 0; i < len(s); i++ {
			if s[i] != '\\' {
				b.WriteByte(s[i])
				continue
			}
			switch {
			case strings.HasPrefix(s[i:], `\u003c`):
				b.WriteByte('<')
				i += 5
			case strings.HasPrefix(s[i:], `\u003e`):
				b.WriteByte('>')
				i += 5
			case strings.HasPrefix(s[i:], `\u0026`):
				b.WriteByte('&')
				i += 5
			default: // any other escape, a backslash's own too, as it came
				b.WriteString(s[i : i+2])
				i++
			}
		}
		return b.String()
	})
}

// computedChunk: the objects a page of a computed list holds. The proxy holds a page whole to mask it, up to
// computedBodyMax, and kubectl's 500 of large objects are past it. A sorted list is read in one, whatever this says.
const computedChunk = "--chunk-size=50"

// smallerChunk: the page asked for when one of computedChunk was too large to mask.
const smallerChunk = "--chunk-size=5"

// runComputed is runKubectl, run once more in smaller pages when a page was too large to mask.
func runComputed(ctx context.Context, headers http.Header, args ...string) (string, error) {
	out, err := runKubectl(ctx, headers, args...)
	i := slices.Index(args, computedChunk)
	if err == nil || i < 0 || !strings.Contains(err.Error(), "too large to mask") {
		return out, err
	}
	args = slices.Clone(args)
	args[i] = smallerChunk
	return runKubectl(ctx, headers, args...)
}

type computedOutputKey struct{}

// withComputedOutput marks a kubectl run whose output kubectl computes from the objects (a table of columns, a
// jsonpath, a go-template, a sort): the proxy masks what the API server answers before kubectl reads it.
func withComputedOutput(ctx context.Context) context.Context {
	return context.WithValue(ctx, computedOutputKey{}, true)
}

func computedOutput(ctx context.Context) bool {
	v, _ := ctx.Value(computedOutputKey{}).(bool)
	return v
}

// keyBlockLines: the most lines of one private key a log is masked for; past them the block is taken for unended.
const keyBlockLines = 200

// logKeys follows a private key block through a log read line by line, where the rules that see one line at a time
// know its first line only: by container, the lines of an open block that are still masked.
type logKeys map[string]int

// line gives raw, or the placeholder for a line of a key block; began says a block started here.
func (k logKeys) line(container string, raw []byte) (out []byte, began bool) {
	const placeholder = "<REDACTED:private_key>"
	if !redactOpts.Enabled || redactOpts.Disabled["private_key"] {
		return raw, false
	}
	has := func(mark string) bool {
		i := bytes.Index(raw, []byte(mark))
		return i >= 0 && bytes.Contains(raw[i:], []byte("PRIVATE KEY-----"))
	}
	if k[container] > 0 {
		k[container]--
		if has("-----END ") {
			delete(k, container)
		}
		return []byte(placeholder), false
	}
	if has("-----BEGIN ") && !has("-----END ") {
		k[container] = keyBlockLines
		return []byte(placeholder), true
	}
	return raw, false
}
