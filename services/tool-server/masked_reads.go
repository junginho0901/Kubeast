// What a call filters, cuts or computes from is masked first. A filter that runs over values — a jq program, a
// jsonpath or go-template, a column path, a grep, a diff — can take them apart, or ask a yes/no question about them,
// and the masking of the answer (handleCall) then no longer knows what it sees. So the filter gets the masked text,
// and the answer is masked again.

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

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

// beforeCut masks a text that is about to be cut short, which the answer's masking could then no longer know.
func beforeCut(s string) string {
	out, _ := redact.Text(s, redactOpts)
	return out
}

// maskLogLines masks a log store's lines in place before they are cut or grouped. A private key printed over several
// lines is followed through its stream in time order, whichever way the store lists them.
func maskLogLines(ctx context.Context, lines []interface{}) {
	rows := make([]map[string]interface{}, 0, len(lines))
	for _, l := range lines {
		if row, ok := l.(map[string]interface{}); ok {
			rows = append(rows, row)
		}
	}
	at := func(row map[string]interface{}) time.Time {
		s, _ := row["ts"].(string)
		t, _ := time.Parse(time.RFC3339Nano, s)
		return t
	}
	if len(rows) > 1 && at(rows[0]).After(at(rows[len(rows)-1])) {
		slices.Reverse(rows) // newest first: lines of one instant keep the order they were written in
	}
	slices.SortStableFunc(rows, func(a, b map[string]interface{}) int { return at(a).Compare(at(b)) })
	keys := logKeys{}
	for _, row := range rows {
		text, ok := row["line"].(string)
		if !ok {
			continue
		}
		stream := fmt.Sprint(row["namespace"], "/", row["pod"], "/", row["container"])
		if raw, began := keys.line(stream, []byte(text)); string(raw) != text {
			if began != "" {
				countReadStats(ctx, redact.Stats{Count: 1, Kinds: map[string]int{began: 1}})
			}
			row["line"] = string(raw)
			continue
		}
		row["line"] = maskReadText(ctx, text)
	}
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

// maskColumns masks a table's cells under a column named for a credential: a custom resource's printer columns are
// filled by the API server, under names the answer's masking does not see beside their values.
// Kinds read together come as tables with a blank line between them, each with a header of its own.
func maskColumns(ctx context.Context, tables string) string {
	if !redactOpts.Enabled || redactOpts.Disabled["key_name"] {
		return tables
	}
	parts := strings.Split(tables, "\n\n")
	for i, part := range parts {
		lines := strings.Split(part, "\n")
		for j, line := range lines {
			if !strings.HasPrefix(line, "Warning:") {
				maskTable(ctx, lines[j:])
				break
			}
		}
		parts[i] = strings.Join(lines, "\n")
	}
	return strings.Join(parts, "\n\n")
}

// A printer column of these names holds the name of a Secret, unless a word of secretValueColumn stands before it.
var (
	secretNameColumn  = regexp.MustCompile(`(^|_|-)(secret|credentials?)$`)
	secretValueColumn = regexp.MustCompile(`(client|api|app|shared|consumer|signing|webhook)[_-]?secret$`)
)

// maskTable masks the cells of one table, its header first. kubectl writes a header in capitals: a first line that is
// not is a row, of a table printed without one.
func maskTable(ctx context.Context, lines []string) {
	starts := columnStart.FindAllStringIndex(lines[0], -1)
	if len(starts) == 0 || lines[0] != strings.ToUpper(lines[0]) {
		return
	}
	// from the last column to the first: a mask wider than its cell moves only what was already read
	for c := len(starts) - 1; c >= 0; c-- {
		from := starts[c][1] - 1
		header := []rune(lines[0])[from:]
		to := -1
		if c+1 < len(starts) {
			to = starts[c+1][1] - 1
			header = header[:to-from]
		}
		name := strings.ReplaceAll(strings.ToLower(strings.TrimSpace(string(header))), " ", "_")
		if secretNameColumn.MatchString(name) && !secretValueColumn.MatchString(name) {
			continue
		}
		for i := 1; i < len(lines); i++ {
			line := []rune(lines[i])
			if len(line) <= from {
				continue
			}
			end := len(line)
			if to >= 0 && to < end {
				end = to
			}
			value := strings.TrimSpace(string(line[from:end]))
			if value == "" || value == "<none>" || !redact.HoldsCredential(name, value) {
				continue
			}
			mask := "<REDACTED>"
			if to >= 0 {
				mask += strings.Repeat(" ", max(2, to-from-len(mask)))
			}
			lines[i] = string(line[:from]) + mask + string(line[end:])
			countReadStats(ctx, redact.Stats{Count: 1, Kinds: map[string]int{"key_name": 1}})
		}
	}
}

// columnStart: the start of a column of kubectl's table, the line's start or what follows two or more spaces.
var columnStart = regexp.MustCompile(`(^|\s{2,})\S`)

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
// know its first line only: by container, the block that is open.
type logKeys map[string]*keyBlock

type keyBlock struct {
	lines int // the lines the block still covers
	// what stands around the body in the block's lines (a time, the fields of a log record), digits as one 0: the
	// block's short last line has the same
	before, after []byte
	seen          bool // a line of the body came
	// mention: words follow the BEGIN mark on its line, so it may only be named; then a line is masked only when it
	// holds a part of a key. Otherwise every line up to END or keyBlockLines is, however the body is folded.
	mention bool
	// fragment: a body line came with no BEGIN mark, so the read starts inside the block
	fragment bool
}

// nextField: `name=` as a log record's next field is written.
var nextField = regexp.MustCompile(`^[ \t]+[A-Za-z_][A-Za-z0-9_.\-]*=`)

// onlyNamed: a space and more words follow the mark that starts at raw, past any closing quote or bracket. The
// record's next field behind a closing quote is no such word: there the mark was a whole value.
func onlyNamed(raw []byte) bool {
	const end = "PRIVATE KEY-----"
	after := raw[bytes.Index(raw, []byte(end))+len(end):]
	rest := bytes.TrimLeft(after, "\"'`)]}")
	if quoted := bytes.ContainsAny(after[:len(after)-len(rest)], "\"'`"); quoted && nextField.Match(rest) {
		return false
	}
	return len(rest) > 0 && (rest[0] == ' ' || rest[0] == '\t') && len(bytes.TrimSpace(rest)) > 0
}

var (
	// a body line, as base64 or as JSON may write its / and +
	base64Run = regexp.MustCompile(`(?:[A-Za-z0-9+/]|\\/|\\u002[BbFf]){40,}={0,2}`)
	// the body's last line can be short
	shortRun     = regexp.MustCompile(`(?:[A-Za-z0-9+/]|\\/|\\u002[BbFf]){16,}={0,2}`)
	bareBodyLine = regexp.MustCompile(`^\s*(\d{4}-\d\d-\d\dT\S+Z\s+)?([A-Za-z0-9+/]+={0,2}|(Proc-Type|DEK-Info): .*)?\s*$`)
	lastBase64   = regexp.MustCompile(`[A-Za-z0-9+/]+={0,2}`)
	digitRun     = regexp.MustCompile(`[0-9]+`)
)

func aroundBody(b []byte) []byte { return digitRun.ReplaceAll(b, []byte("0")) }

// body: the line holds a part of the key. A line of a block that only mentions the mark does not.
func (b *keyBlock) body(raw []byte) bool {
	if at := base64Run.FindIndex(raw); at != nil {
		b.before, b.after, b.seen = aroundBody(raw[:at[0]]), aroundBody(raw[at[1]:]), true
		return true
	}
	// before the body, only the headers an encrypted key puts there: a one-word line is the log's own
	if !b.seen {
		return bytes.Contains(raw, []byte("Proc-Type: ")) || bytes.Contains(raw, []byte("DEK-Info: "))
	}
	if bareBodyLine.Match(raw) {
		return true
	}
	// the last line behind words that change from line to line
	for _, run := range shortRun.FindAll(raw, -1) {
		if bytes.ContainsAny(run, "ABCDEFGHIJKLMNOPQRSTUVWXYZ") && bytes.ContainsAny(run, "abcdefghijklmnopqrstuvwxyz") {
			return true
		}
	}
	for _, at := range lastBase64.FindAllIndex(raw, -1) {
		if bytes.Equal(aroundBody(raw[:at[0]]), b.before) && bytes.Equal(aroundBody(raw[at[1]:]), b.after) {
			return true
		}
	}
	return false
}

// keyLineAlone is a line that holds base64 and nothing else, behind the pod and time kubectl may put before it.
var keyLineAlone = regexp.MustCompile(`^(?:\[pod/[^\]]*\] )?(?:\d{4}-\d\d-\d\dT\S+Z )?[ \t]*([A-Za-z0-9+/]+={0,2})[ \t\r]*$`)

// keyBodyLength: a PEM body line is 64 characters (OpenSSH writes 70). A shorter one is a body's last.
const keyBodyLength = 60

// keyShape says whether raw is a full body line of a key, or could be the short last one. A full one has upper and lower
// case letters and a digit, which a hex digest, a lower-case path and a run of words do not.
func keyShape(raw []byte) (full, last bool) {
	m := keyLineAlone.FindSubmatch(raw)
	if m == nil {
		return false, false
	}
	word := m[1]
	upper := bytes.ContainsAny(word, "ABCDEFGHIJKLMNOPQRSTUVWXYZ")
	lower := bytes.ContainsAny(word, "abcdefghijklmnopqrstuvwxyz")
	if len(word) >= keyBodyLength {
		return upper && lower && bytes.ContainsAny(word, "0123456789"), false
	}
	return false, len(word)%4 == 0 && (upper && lower || bytes.HasSuffix(word, []byte("=")))
}

// mayStartFragment is false for the lines that cannot begin one, which is nearly every line of a log, so that they are
// not run through keyLineAlone: it has no END mark, and its last word is no full body line.
func mayStartFragment(raw []byte) bool {
	word := bytes.TrimRight(raw, " \t\r")
	word = word[bytes.LastIndexAny(word, " \t")+1:]
	return len(word) >= keyBodyLength && bytes.ContainsAny(word, "ABCDEFGHIJKLMNOPQRSTUVWXYZ") || bytes.Contains(raw, []byte("-----END "))
}

// fragment masks the lines of a key read without its BEGIN mark: every line shaped as a body line, the short last one
// right after them, and a line that holds a part of the body before an END mark. ok false: raw is none of these.
func (k logKeys) fragment(container string, raw []byte) (began, ok bool) {
	if !redactOpts.Enabled || redactOpts.Disabled["private_key"] {
		return false, false
	}
	open := k[container]
	if open != nil && !open.fragment || open == nil && !mayStartFragment(raw) {
		return false, false
	}
	full, last := keyShape(raw)
	begin, end := bytes.Contains(raw, []byte("-----BEGIN ")), bytes.Contains(raw, []byte("PRIVATE KEY-----")) && bytes.Contains(raw, []byte("-----END "))
	switch {
	case full:
		k[container] = &keyBlock{fragment: true}
		return open == nil, true
	case open != nil && last:
		delete(k, container)
		return false, true
	}
	if open != nil {
		delete(k, container)
	}
	if end && !begin && base64Run.Match(raw) {
		return open == nil, true
	}
	return false, false
}

// fragmentMark stands for a line masked by its shape alone: with no BEGIN mark it may be of a private key, of a
// certificate or of something else in base64, so it is not called, nor counted as, a private key.
const fragmentMark = "<REDACTED:pem>"

// wholeKeyBlock is pkg/redact's private key rule: a block with both marks in one text.
var wholeKeyBlock = regexp.MustCompile(`-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----`)

// maskKeyFragments is fragment over a log held as one text, for the reads that do not follow blocks line by line: the
// whole-text rule masks a block only where both of its marks were read. Those blocks are masked first, and the lines
// shaped like a key's body after a BEGIN mark with no end are the private key's, which is counted when one is masked;
// a short last line is taken only right after a full one, so that a line that only names the mark covers no word.
func maskKeyFragments(ctx context.Context, text string) string {
	if !redactOpts.Enabled || redactOpts.Disabled["private_key"] {
		return text
	}
	count := func(kind string, n int) {
		if n > 0 {
			countReadStats(ctx, redact.Stats{Count: n, Kinds: map[string]int{kind: n}})
		}
	}
	if strings.Contains(text, "PRIVATE KEY") {
		count("private_key", len(wholeKeyBlock.FindAllStringIndex(text, -1)))
		text = wholeKeyBlock.ReplaceAllString(text, "<REDACTED:private_key>")
	}
	keys := logKeys{}
	type unended struct {
		lines         int // the lines the block still covers
		full, counted bool
	}
	begun := map[string]*unended{} // by pod
	lines := strings.Split(text, "\n")
	for i, line := range lines {
		pod := ""
		if strings.HasPrefix(line, "[pod/") {
			pod, _, _ = strings.Cut(line, "] ")
		}
		named := strings.Contains(line, "PRIVATE KEY-----")
		if open := begun[pod]; open != nil && open.lines > 0 {
			open.lines--
			full, last := keyShape([]byte(line))
			last = last && open.full
			open.full = full
			if full || last {
				if !open.counted {
					open.counted = true
					count("private_key", 1)
				}
				lines[i] = "<REDACTED:private_key>"
				continue
			}
		}
		if named && strings.Contains(line, "-----BEGIN ") && !strings.Contains(line, "-----END ") {
			begun[pod] = &unended{lines: keyBlockLines}
			continue
		}
		if began, ok := keys.fragment(pod, []byte(line)); ok {
			if began {
				count("pem", 1)
			}
			lines[i] = fragmentMark
		}
	}
	return strings.Join(lines, "\n")
}

// line gives raw, or the placeholder for a line of a key block or fragment; began is the kind to count where one
// starts here, else "".
func (k logKeys) line(container string, raw []byte) (out []byte, began string) {
	const placeholder = "<REDACTED:private_key>"
	if !redactOpts.Enabled || redactOpts.Disabled["private_key"] {
		return raw, ""
	}
	has := func(mark string) bool {
		i := bytes.Index(raw, []byte(mark))
		return i >= 0 && bytes.Contains(raw[i:], []byte("PRIVATE KEY-----"))
	}
	if began, ok := k.fragment(container, raw); ok {
		if began {
			return []byte(fragmentMark), "pem"
		}
		return []byte(fragmentMark), ""
	}
	if open := k[container]; open != nil {
		open.lines--
		end := has("-----END ")
		if end || open.lines <= 0 {
			delete(k, container)
		}
		if end || !open.mention || open.body(raw) {
			return []byte(placeholder), ""
		}
		return raw, ""
	}
	if has("-----BEGIN ") && !has("-----END ") {
		at := bytes.Index(raw, []byte("-----BEGIN "))
		k[container] = &keyBlock{lines: keyBlockLines, mention: onlyNamed(raw[at:])}
		// the mark with no body behind it tells nothing, and the line is often the one that says what failed
		if !base64Run.Match(raw[at:]) {
			return raw, "private_key"
		}
		return []byte(placeholder), "private_key"
	}
	return raw, ""
}
