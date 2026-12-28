package redact

import (
	"maps"
	"regexp"
	"slices"
	"strings"
)

// A command written as a list: command: ["mysql"] with args: ["-pX"], `- --password` with `- x` on the next line. The
// value of a flag is the item behind it. The same rules as ai-service's redact_lists.py; both run
// tests/fixtures/redact_list_cases.json.

var listFlag = regexp.MustCompile(`(?i)^--(?:[A-Za-z0-9_.\-]{0,48}?(?:password|passwd|pwd|token|secret|api[_\-]?key|access[_\-]?key|secret[_\-]?key|private[_\-]?key|requirepass|masterauth)` +
	`|(?:[A-Za-z0-9_.\-]{0,48}?[_.\-])?(?:pass|passphrase))$`)

func baseName(s string) string { return s[strings.LastIndexByte(s, '/')+1:] }

// programsOf is the programs a command's arguments name, added to found.
func programsOf(items []string, found map[string]bool) map[string]bool {
	for i, item := range items {
		name := baseName(item)
		if name == "login" && i > 0 {
			if before := baseName(items[i-1]); before == "docker" || before == "podman" || before == "registry" {
				found["login"] = true
			}
		} else if loc := programName.FindStringIndex(name); loc != nil && loc[0] == 0 && loc[1] == len(name) {
			found[programFamily(name)] = true
		}
	}
	return found
}

func isListValue(key, value string) bool {
	if value == "" || strings.Contains(value, "\n") || hasAnyPrefix(value, "-", "@") {
		return false
	}
	return isWrittenValue(key, value, false) && !namesOrStates(key, value)
}

var userArgument = regexp.MustCompile(`^(?:-[A-Za-z]{0,6}[uU]|--user|--proxy-user)$`)

// sshpassFlag is where sshpass's own -p stands: before the command it runs. -1 when it has none.
func sshpassFlag(items []string, programs map[string]bool) int {
	if !programs["sshpass"] {
		return -1
	}
	i := slices.IndexFunc(items, func(a string) bool { return baseName(a) == "sshpass" }) + 1
	for i < len(items) {
		switch items[i] {
		case "-e", "-v", "-V", "-h": // no value
			i++
		case "-f", "-d", "-P": // the value is the next argument
			i += 2
		default:
			if strings.HasPrefix(items[i], "-p") {
				return i
			}
			return -1
		}
	}
	return -1
}

// maskArguments masks a command's arguments one for one: the value of a password flag is the argument behind it.
func maskArguments(items []string, programs map[string]bool, st *Stats) []string {
	out := append([]string(nil), items...)
	sshpass := sshpassFlag(items, programs)
	for i, item := range items {
		before := ""
		if i > 0 {
			before = items[i-1]
		}
		masked := item
		flag, value, _ := strings.Cut(item, "=")
		switch {
		case strings.Contains(value, " ") && listFlag.MatchString(flag) && !turnsOff(strings.TrimLeft(flag, "-")):
			// an earlier rule may have marked the first word only
			if key := strings.TrimLeft(flag, "-"); isListValue(key, value) ||
				(strings.HasPrefix(value, "<REDACTED:") && strings.Contains(value, "> ")) {
				masked = flag + "=<REDACTED:" + key + ">"
			}
		case listFlag.MatchString(before) && !turnsOff(strings.TrimLeft(before, "-")):
			if key := strings.TrimLeft(before, "-"); isListValue(key, item) {
				masked = "<REDACTED:" + key + ">"
			}
		case before == "-H" || before == "--header":
			masked = maskHeaderItem(item, st)
		case programs["curl"] && (userArgument.MatchString(before) ||
			hasAnyPrefix(item, "-u", "--user=", "--proxy-user=")):
			if head, secret, found := strings.Cut(item, ":"); found && password(secret, true) {
				masked = head + ":<REDACTED:password>"
			}
		case programs["mysql"] && strings.HasPrefix(item, "-p") && len(item) > 2:
			if password(item[2:], true) && !portsShaped.MatchString(item[2:]) {
				masked = "-p<REDACTED:password>"
			}
		case i == sshpass && len(item) > 2:
			if password(item[2:], true) {
				masked = "-p<REDACTED:password>"
			}
		case (before == "-p" && (i-1 == sshpass || programs["login"])) || (before == "-a" && programs["redis-cli"]):
			if password(item, true) {
				masked = "<REDACTED:password>"
			}
		}
		if masked != item {
			out[i] = masked
			st.add("key_name", 1)
		}
	}
	return out
}

// maskHeaderItem masks one argument behind -H.
func maskHeaderItem(item string, st *Stats) string {
	if m := headerLine.FindStringSubmatch(item); m != nil && isHeaderValue(m[2]) {
		return m[1] + "<REDACTED:token>"
	}
	return maskHeaders(item, st)
}

// maskListItems masks a decoded list of strings, read as arguments.
func maskListItems(list []any, st *Stats) {
	items := make([]string, len(list))
	flagged := false
	for i, v := range list {
		s, ok := v.(string)
		if !ok {
			return
		}
		items[i], flagged = s, flagged || strings.HasPrefix(s, "-")
	}
	if !flagged {
		return
	}
	for i, value := range maskArguments(items, programsOf(items, map[string]bool{}), st) {
		list[i] = value
	}
}

// maskCommandMembers masks the command and args of a decoded container, read together.
func maskCommandMembers(t map[string]any, st *Stats) {
	lists := map[string][]string{}
	programs := map[string]bool{}
	for _, k := range []string{"command", "args"} {
		list, ok := t[k].([]any)
		if !ok {
			continue
		}
		items := make([]string, len(list))
		for i, v := range list {
			if items[i], ok = v.(string); !ok {
				break
			}
		}
		if ok {
			lists[k] = items
			programsOf(items, programs)
		}
	}
	for k, items := range lists {
		masked := maskArguments(items, programs, st)
		list := t[k].([]any)
		for i := range list {
			list[i] = masked[i]
		}
	}
}

var (
	flowList = regexp.MustCompile(`\[[^\[\]]*\]`)
	flowItem = regexp.MustCompile(`^(?:"((?:[^"\\\n]|\\.)*)"|'([^'\n]*)')`)
	// An item in escaped quotes, as a list inside a string writes it. Without the closing group the quote is open.
	escapedItem = regexp.MustCompile(`^\\"((?:[^"\\\n]|\\\\\\"|\\[^"\n])*)(\\")?`)
	// A quote its line never closes: it gives no item, and no quote inside it could close either.
	openQuote = regexp.MustCompile(`^"(?:[^"'\\\n]|\\[^'\n])*`)
	argsKey   = regexp.MustCompile(`\bargs\\?["']?[ \t]*:[ \t\r\n]*$`)
	// What stands between an args list and the command list of the same container, written behind it.
	thenCommand = regexp.MustCompile(`^[ \t]*,?[ \t\r\n]*(?:-[ \t]+)?\\?["']?command\\?["']?[ \t]*:[ \t\r\n]*`)
	leadingList = regexp.MustCompile(`^\[[^\[\]]*\]`)
	// One item of a block list: a word, or anything in quotes. Prose in a markdown list has spaces.
	blockItem = regexp.MustCompile(`^([ \t]*-[ \t]+)(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([^ \t\r\n"'#{\[][^ \t\r\n]*))([ \t]*\r?)$`)
)

// longestFlowList is the longest [...] read as a command.
const longestFlowList = 4000

const bareItemStops = "[],\"' \t\r\n"

// flowItems is where each item of a [...] stands: one in quotes, or one bare word between the list's marks.
func flowItems(body string) [][2]int {
	var found [][2]int
	blanksFrom := func(i int) int {
		for i < len(body) && (body[i] == ' ' || body[i] == '\t') {
			i++
		}
		return i
	}
	for i := 0; i < len(body); {
		switch body[i] {
		case '\\':
			if f := escapedItem.FindStringSubmatchIndex(body[i:]); f != nil {
				if f[4] >= 0 {
					found = append(found, [2]int{i + f[2], i + f[3]})
				}
				i += f[1]
				continue
			}
		case '"', '\'':
			if f := flowItem.FindStringSubmatchIndex(body[i:]); f != nil {
				g := 1
				if f[2] < 0 {
					g = 2
				}
				found = append(found, [2]int{i + f[2*g], i + f[2*g+1]})
				i += f[1]
				continue
			}
			if n := len(openQuote.FindString(body[i:])); n > 0 && (i+n == len(body) || body[i+n] == '\n') {
				i += n
				continue
			}
		case '[', ',':
			start := blanksFrom(i + 1)
			end := start
			for end < len(body) && strings.IndexByte(bareItemStops, body[end]) < 0 {
				end++
			}
			if next := blanksFrom(end); end > start && next < len(body) && (body[next] == ',' || body[next] == ']') {
				found = append(found, [2]int{start, end})
				i = end
				continue
			}
		}
		i++
	}
	return found
}

func itemsOf(body string, spans [][2]int) []string {
	items := make([]string, len(spans))
	for i, span := range spans {
		items[i] = body[span[0]:span[1]]
	}
	return items
}

// commandBehind adds to found the programs of the command list written right behind the args list that ends at s[at].
func commandBehind(s string, at int, found map[string]bool) {
	between := thenCommand.FindStringIndex(s[at:])
	if between == nil {
		return
	}
	if body := leadingList.FindString(s[at+between[1]:]); body != "" && len(body) <= longestFlowList {
		programsOf(itemsOf(body, flowItems(body)), found)
	}
}

// maskFlowLists masks ["--password", "x"]. An args list takes the programs of its command list, before or behind it.
func maskFlowLists(s string, st *Stats) string {
	var out strings.Builder
	written, last := 0, 0
	named := map[string]bool{}
	for _, m := range flowList.FindAllStringIndex(s, -1) {
		if m[1]-m[0] > longestFlowList {
			continue
		}
		body := s[m[0]:m[1]]
		spans := flowItems(body)
		if len(spans) == 0 {
			continue
		}
		items := itemsOf(body, spans)
		programs := programsOf(items, map[string]bool{})
		if argsKey.MatchString(s[max(0, m[0]-24):m[0]]) {
			if !strings.Contains(s[last:m[0]], "\n---") {
				maps.Copy(programs, named)
			}
			commandBehind(s, m[1], programs)
		}
		named, last = programs, m[1]
		for i, value := range maskArguments(items, programs, st) {
			if value == items[i] {
				continue
			}
			out.WriteString(s[written : m[0]+spans[i][0]])
			out.WriteString(value)
			written = m[0] + spans[i][1]
		}
	}
	if written == 0 {
		return s
	}
	out.WriteString(s[written:])
	return out.String()
}

type blockList struct {
	items []string
	spans [][2]int
}

// itemOn is where the groups of the block item on a line stand, or nil. A bare word ending in a colon is a key of the
// next object, not an item.
func itemOn(line string) []int {
	m := blockItem.FindStringSubmatchIndex(line)
	if m == nil || (m[8] >= 0 && line[m[9]-1] == ':') {
		return nil
	}
	return m
}

// blockAt is the block list that starts on line i: its items, all at one indent.
func blockAt(lines []string, i int) blockList {
	var found blockList
	indent := -1
	for ; i < len(lines); i++ {
		m := itemOn(lines[i])
		if m == nil || (indent >= 0 && m[3] != indent) {
			break
		}
		indent = m[3]
		g := 2
		for m[2*g] < 0 {
			g++
		}
		found.items = append(found.items, lines[i][m[2*g]:m[2*g+1]])
		found.spans = append(found.spans, [2]int{m[2*g], m[2*g+1]})
	}
	return found
}

func keyOn(line string) string {
	return strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), "- "))
}

// commandBelow adds to found the programs of the `command:` that follows the args block which ends before line i.
func commandBelow(lines []string, i int, found map[string]bool) {
	if i >= len(lines) {
		return
	}
	head := keyOn(lines[i])
	if head == "command:" {
		programsOf(blockAt(lines, i+1).items, found)
	} else if strings.HasPrefix(head, "command:") {
		if body := flowList.FindString(head); body != "" {
			programsOf(itemsOf(body, flowItems(body)), found)
		}
	}
}

// maskBlockLists masks the same list with one item a line.
func maskBlockLists(s string, st *Stats) string {
	lines := strings.Split(s, "\n")
	named := map[string]bool{}
	args := false
	for i := 0; i < len(lines); {
		found := blockAt(lines, i)
		if len(found.items) == 0 {
			head := keyOn(lines[i])
			if head != "args:" && head != "command:" {
				named = map[string]bool{}
			}
			args = head == "args:"
			i++
			continue
		}
		programsOf(found.items, named)
		if args {
			commandBelow(lines, i+len(found.items), named)
		}
		for j, value := range maskArguments(found.items, named, st) {
			if value != found.items[j] {
				lines[i+j] = lines[i+j][:found.spans[j][0]] + value + lines[i+j][found.spans[j][1]:]
			}
		}
		i += len(found.items)
		args = false
	}
	return strings.Join(lines, "\n")
}

// flagFollows reports whether mark stands before the rest of a flag: a letter or a second hyphen.
func flagFollows(s, mark string) bool {
	for {
		i := strings.Index(s, mark)
		if i < 0 {
			return false
		}
		s = s[i+len(mark):]
		if s != "" && (s[0] == '-' || s[0]|0x20 >= 'a' && s[0]|0x20 <= 'z') {
			return true
		}
	}
}

// flagItemLine reports whether some line is a block item that is a flag: an access log's `- -` is not at a line's start.
func flagItemLine(s string) bool {
	for _, mark := range []string{"- -", `- "-`, "- '-"} {
		for at := 0; ; {
			i := strings.Index(s[at:], mark)
			if i < 0 {
				break
			}
			before := at + i
			for before > 0 && (s[before-1] == ' ' || s[before-1] == '\t') {
				before--
			}
			if before == 0 || s[before-1] == '\n' {
				return true
			}
			at += i + len(mark)
		}
	}
	return false
}

func maskListForms(s string, st *Stats) string {
	if strings.IndexByte(s, '[') >= 0 && slices.ContainsFunc([]string{`"-`, "'-", "[-", ", -", ",-"}, func(mark string) bool { return flagFollows(s, mark) }) {
		s = maskFlowLists(s, st)
	}
	if flagItemLine(s) {
		s = maskBlockLists(s, st)
	}
	return s
}
