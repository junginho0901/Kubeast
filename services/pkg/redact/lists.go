package redact

import (
	"regexp"
	"strings"
)

// A command written as a list: command: ["mysql"] with args: ["-pX"], `- --password` with `- x` on the next line. The
// value of a flag is the item behind it. The same rules as ai-service's redact_lists.py; both run
// tests/fixtures/redact_list_cases.json.

var listFlag = regexp.MustCompile(`(?i)^--[A-Za-z0-9_.\-]{0,48}?(?:password|passwd|pwd|token|secret|api[_\-]?key|access[_\-]?key|secret[_\-]?key|private[_\-]?key|requirepass|masterauth)$`)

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
	if value == "" || strings.Contains(value, "\n") || hasAnyPrefix(value, "-", "$", "<", "[", "{", "/", "./", "~/", "@") {
		return false
	}
	l := strings.ToLower(value)
	if states[l] || inlineNotAValue[l] {
		return false
	}
	// redis names them for what they are; the rules for a name ending in "pass" would read a result
	k := strings.ToLower(key)
	return strings.HasSuffix(k, "requirepass") || strings.HasSuffix(k, "masterauth") || !inlineValueStays(key, value)
}

// maskArguments masks a command's arguments one for one: the value of a password flag is the argument behind it.
func maskArguments(items []string, programs map[string]bool, st *Stats) []string {
	out := append([]string(nil), items...)
	for i, item := range items {
		before := ""
		if i > 0 {
			before = items[i-1]
		}
		masked := item
		switch {
		case listFlag.MatchString(before):
			if key := strings.TrimLeft(before, "-"); isListValue(key, item) {
				masked = "<REDACTED:" + key + ">"
			}
		case before == "-H" || before == "--header":
			masked = maskHeaderItem(item, st)
		case programs["curl"] && (before == "-u" || before == "--user" || before == "--proxy-user" ||
			hasAnyPrefix(item, "-u", "--user=", "--proxy-user=")):
			if head, secret, found := strings.Cut(item, ":"); found && password(secret) {
				masked = head + ":<REDACTED:password>"
			}
		case programs["mysql"] && strings.HasPrefix(item, "-p") && len(item) > 2:
			if password(item[2:]) && !portsShaped.MatchString(item[2:]) {
				masked = "-p<REDACTED:password>"
			}
		case (before == "-p" && (programs["sshpass"] || programs["login"])) || (before == "-a" && programs["redis-cli"]):
			if password(item) {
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
	flowItem = regexp.MustCompile(`"((?:[^"\\\n]|\\.)*)"|'([^'\n]*)'`)
	argsKey  = regexp.MustCompile(`\bargs\\?["']?[ \t]*:[ \t\r\n]*$`)
	// One item of a block list: a word, or anything in quotes. Prose in a markdown list has spaces.
	blockItem = regexp.MustCompile(`^([ \t]*-[ \t]+)(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([^ \t\r\n"'#{\[][^ \t\r\n]*))([ \t]*\r?)$`)
)

// longestFlowList is the longest [...] read as a command.
const longestFlowList = 4000

// maskFlowLists masks ["--password", "x"]. An args list takes the programs its command list named.
func maskFlowLists(s string, st *Stats) string {
	var out strings.Builder
	written := 0
	named := map[string]bool{}
	for _, m := range flowList.FindAllStringIndex(s, -1) {
		if m[1]-m[0] > longestFlowList {
			continue
		}
		body := s[m[0]:m[1]]
		found := flowItem.FindAllStringSubmatchIndex(body, -1)
		if len(found) == 0 {
			continue
		}
		items := make([]string, len(found))
		spans := make([][2]int, len(found))
		for i, f := range found {
			g := 1
			if f[2] < 0 {
				g = 2
			}
			spans[i] = [2]int{f[2*g], f[2*g+1]}
			items[i] = body[f[2*g]:f[2*g+1]]
		}
		programs := programsOf(items, map[string]bool{})
		if argsKey.MatchString(s[max(0, m[0]-24):m[0]]) {
			for family := range named {
				programs[family] = true
			}
		}
		named = programs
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

// maskBlockLists masks the same list with one item a line.
func maskBlockLists(s string, st *Stats) string {
	lines := strings.Split(s, "\n")
	named := map[string]bool{}
	for i := 0; i < len(lines); {
		m := blockItem.FindStringSubmatchIndex(lines[i])
		if m == nil {
			switch strings.TrimSpace(lines[i]) {
			case "args:", "- args:", "command:", "- command:":
			default:
				named = map[string]bool{}
			}
			i++
			continue
		}
		var items []string
		var spans [][2]int
		for indent := m[3]; m != nil && m[3] == indent; {
			g := 2
			for m[2*g] < 0 {
				g++
			}
			line := lines[i+len(items)]
			items = append(items, line[m[2*g]:m[2*g+1]])
			spans = append(spans, [2]int{m[2*g], m[2*g+1]})
			m = nil
			if next := i + len(items); next < len(lines) {
				m = blockItem.FindStringSubmatchIndex(lines[next])
			}
		}
		programsOf(items, named)
		for j, value := range maskArguments(items, named, st) {
			if value != items[j] {
				lines[i+j] = lines[i+j][:spans[j][0]] + value + lines[i+j][spans[j][1]:]
			}
		}
		i += len(items)
	}
	return strings.Join(lines, "\n")
}

func maskListForms(s string, st *Stats) string {
	if strings.IndexByte(s, '[') >= 0 && (strings.Contains(s, `"-`) || strings.Contains(s, "'-")) {
		s = maskFlowLists(s, st)
	}
	if strings.Contains(s, "- -") || strings.Contains(s, `- "-`) || strings.Contains(s, "- '-") {
		s = maskBlockLists(s, st)
	}
	return s
}
