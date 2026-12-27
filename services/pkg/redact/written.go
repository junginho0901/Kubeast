package redact

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Credentials as prose, markdown, tables and command lines write them: a decorated or Korean name (**password**: x,
// | password | x |, 비밀번호: x), a value on the line below its name, a flag followed by a space, a program's own
// password flag and an Authorization header. The same rules as ai-service's redact_written.py; both run
// tests/fixtures/redact_written_cases.json.
//
// Prose reads the same way, so a value here is one word of printable ASCII that ends where its line or cell does, and a
// word that states something (required, string, Bearer) is not one. Every pattern starts at a fixed mark and looks a
// bounded way around it, or reads a line once: the time grows with the text's length.

const (
	writtenName = `(?:passwords?|passwd|pwd|secret|token|api[ _\-]?keys?|access[ _\-]?keys?|private[ _\-]?keys?|secret[ _\-]?keys?|client[ _\-]?secret|credentials?)`
	marks       = "*`~"
	nameWindow  = 96
)

var (
	// The name a label ends with, with at most one word before it.
	englishName = regexp.MustCompile(`(?i)(?:^|[^A-Za-z0-9_.\-])((?:[A-Za-z0-9][A-Za-z0-9_.\-]{0,40} )?(?:[A-Za-z0-9][A-Za-z0-9_.\-]{0,40}?)?` + writtenName + `)$`)
	spacedName  = regexp.MustCompile(`(?i)(?:api|access|private|secret|client) (?:keys?|secret)$`)
	koreanNames = []struct {
		re  *regexp.Regexp
		key string
	}{
		{regexp.MustCompile(`(?:비밀번호|패스워드|암호)$`), "password"},
		{regexp.MustCompile(`(?:토큰)$`), "token"},
		{regexp.MustCompile(`(?:API ?키|api ?키)$`), "api_key"},
		{regexp.MustCompile(`(?:액세스 ?키|접근 ?키)$`), "access_key"},
		{regexp.MustCompile(`(?:시크릿 ?키|비밀 ?키)$`), "secret_key"},
		{regexp.MustCompile(`(?:시크릿)$`), "secret"},
	}
	englishEnds = []string{"password", "passwords", "passwd", "pwd", "secret", "token", "key", "keys", "credential", "credentials"}
	koreanEnds  = []string{"비밀번호", "패스워드", "암호", "토큰", "키", "시크릿"}

	labelPrefix = regexp.MustCompile("^[*_`~]{0,3}[ \\t]{0,8}")
	labelValue  = regexp.MustCompile("^(?:(`)([^`\\n]{1,256})`|(\"|')([^\"'\\n]{1,256})[\"']|[*_]{0,3}((?:[!#-&(-;=?-\\[\\]-_a-{}~]|\\\\[^nrt\"\\\\ \\t\\r\\n'`<>|]){1,256}))")
	// What may follow the value: the end of the line, cell, sentence or string, or a note in brackets or in Korean.
	labelEnd  = regexp.MustCompile("^[*_`~\"')\\]}.,;:!]{0,4}[ \\t]{0,8}(?:$|[\\r\\n|(<]|\\\\[nrt\"]|[^\\x00-\\x7f]|[\"'}\\]])")
	plainWord = regexp.MustCompile(`^(?:[A-Z]?[a-z]+|[A-Z]+)$`)
)

// Words a description or a table of fields writes where a value would stand.
var states = map[string]bool{
	"string": true, "str": true, "int": true, "integer": true, "bool": true, "boolean": true, "object": true, "number": true,
	"file": true, "optional": true, "secret": true, "password": true, "token": true, "see": true, "n/a": true, "tbd": true,
}

func isASCII(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= utf8.RuneSelf {
			return false
		}
	}
	return true
}

func hasAnyPrefix(s string, prefixes ...string) bool {
	for _, p := range prefixes {
		if strings.HasPrefix(s, p) {
			return true
		}
	}
	return false
}

func isWrittenValue(key, value string) bool {
	v := strings.Trim(value, "*_`~\"'.,;:!()")
	if v == "" || hasAnyPrefix(v, "<", "http://", "https://", "/", "./", "~/") || !isASCII(v) {
		return false
	}
	l := strings.ToLower(v)
	return !states[l] && !inlineNotAValue[l] && !inlineValueStays(key, v)
}

// endsThere reports whether a bare value ends its line, cell or sentence. Korean written right against a short one makes
// it a word: 8자.
func endsThere(rest, value string) bool {
	if r, _ := utf8.DecodeRuneInString(rest); len(value) < 6 && r > 0x7f && unicode.IsLetter(r) {
		return false
	}
	return labelEnd.MatchString(rest)
}

// trimmedValue is a bare value without the sentence punctuation and decoration behind it.
func trimmedValue(v string) string { return strings.TrimRight(v, "*_`~.,;:)]}") }

func endsWithAny(s string, ends []string) bool {
	for _, e := range ends {
		if strings.HasSuffix(s, e) {
			return true
		}
	}
	return false
}

func koreanKey(s string) string {
	for _, k := range koreanNames {
		if k.re.MatchString(s) {
			return k.key
		}
	}
	return ""
}

// lastBytes is the last n bytes of s, from a rune's start.
func lastBytes(s string, n int) string {
	if len(s) <= n {
		return s
	}
	i := len(s) - n
	for i < len(s) && !utf8.RuneStart(s[i]) {
		i++
	}
	return s[i:]
}

// labelName is the key of the credential name a text ends with, when it is written as these rules read it.
func labelName(before string, decoratedAfter bool) (key string, korean bool) {
	stripped := strings.TrimRight(before, " \t")
	bare := strings.TrimRight(strings.TrimRight(stripped, marks), "_")
	if endsWithAny(bare, koreanEnds) {
		key = koreanKey(bare)
		return key, key != ""
	}
	if !endsWithAny(strings.ToLower(lastBytes(bare, 16)), englishEnds) {
		return "", false
	}
	m := englishName.FindStringSubmatchIndex(bare)
	if m == nil {
		return "", false
	}
	name, start := bare[m[2]:m[3]], m[2]
	decorated := decoratedAfter || bare != stripped || (start > 0 && strings.IndexByte(marks, bare[start-1]) >= 0) ||
		strings.HasSuffix(bare[:start], "__")
	if !decorated && !spacedName.MatchString(name) {
		return "", false
	}
	key = strings.ReplaceAll(name, " ", "_")
	l := strings.ToLower(key)
	if !keyIsSensitive(key) && !endsWithAny(l, []string{"password", "passwd", "secret", "token"}) {
		return "", false
	}
	return key, false
}

func maskLabels(s string, st *Stats) string {
	var out strings.Builder
	written := 0
	for i := 0; i < len(s); i++ {
		sep := 0
		switch {
		case s[i] == ':' || s[i] == '=':
			sep = 1
		case strings.HasPrefix(s[i:], "："):
			sep = len("：")
		}
		if sep == 0 || i < written {
			continue
		}
		prefix := labelPrefix.FindString(s[i+sep:])
		at := i + sep + len(prefix)
		decorated := strings.TrimRight(prefix, " \t") != "" || (at < len(s) && strings.IndexByte("`*_", s[at]) >= 0)
		key, korean := labelName(lastBytes(s[max(0, i-nameWindow*3):i], nameWindow), decorated)
		if key == "" || (s[i] == '=' && !korean) { // = after an English name is the inline rule's
			continue
		}
		m := labelValue.FindStringSubmatchIndex(s[at:])
		if m == nil {
			continue
		}
		var start, end int
		var value string
		bare := false
		switch {
		case m[2] >= 0:
			start, value = at+m[4], s[at+m[4]:at+m[5]]
		case m[6] >= 0:
			start, value = at+m[8], s[at+m[8]:at+m[9]]
		default:
			start, value, bare = at+m[10], trimmedValue(s[at+m[10]:at+m[11]]), true
		}
		end = start + len(value)
		if !isWrittenValue(key, value) || (bare && !endsThere(s[at+m[1]:], value)) {
			continue
		}
		out.WriteString(s[written:start])
		out.WriteString("<REDACTED:" + key + ">")
		written = end
		st.add("key_name", 1)
	}
	if written == 0 {
		return s
	}
	out.WriteString(s[written:])
	return out.String()
}

// cellName is the key of a table cell that is a credential's name.
func cellName(cell string) string {
	bare := strings.Trim(cell, " \t\r*`~_:")
	if utf8.RuneCountInString(bare) > 48 {
		return ""
	}
	if k := koreanKey(bare); k != "" {
		return k
	}
	m := englishName.FindStringSubmatchIndex(bare)
	if m == nil || m[2] != 0 {
		return ""
	}
	if key := strings.ReplaceAll(bare, " ", "_"); keyIsSensitive(key) {
		return key
	}
	return ""
}

var tableDivider = regexp.MustCompile(`^[ \t]*\|?[ \t:]*-{3}[ \t:|\-]*\r?$`)

// maskTables masks a cell next to a credential's name, and the cells under a column it heads.
func maskTables(s string, st *Stats) string {
	lines := strings.Split(s, "\n")
	columns := map[int]string{}
	for i, line := range lines {
		if !strings.HasPrefix(strings.TrimLeft(line, " \t"), "|") {
			clear(columns)
			continue
		}
		if tableDivider.MatchString(line) {
			continue
		}
		cells := strings.Split(line, "|")
		if i+1 < len(lines) && tableDivider.MatchString(lines[i+1]) {
			clear(columns)
			for j, c := range cells {
				if key := cellName(c); key != "" {
					columns[j] = key
				}
			}
			continue
		}
		changed := false
		for j := 1; j < len(cells); j++ {
			key := columns[j]
			if key == "" {
				key = cellName(cells[j-1])
			}
			if key == "" {
				continue
			}
			value := strings.Trim(cells[j], " \t\r*`~\"'")
			if value == "" || strings.ContainsAny(value, " \t") || cellName(value) != "" || !isWrittenValue(key, value) {
				continue
			}
			cells[j] = strings.Replace(cells[j], value, "<REDACTED:"+key+">", 1)
			st.add("key_name", 1)
			changed = true
		}
		if changed {
			lines[i] = strings.Join(cells, "|")
		}
	}
	return strings.Join(lines, "\n")
}

var (
	nameAlone  = regexp.MustCompile(`^([ \t]*)(?:-[ \t]+)?["']?([A-Za-z0-9_.\-]{1,64})["']?[ \t]*:[ \t]*\r?$`)
	valueAlone = regexp.MustCompile(`^([ \t]+)([!-~]+)([ \t]*\r?)$`)
)

// maskNextLine masks the one word on the line below `password:`, further in.
func maskNextLine(s string, st *Stats) string {
	lines := strings.Split(s, "\n")
	for i := 1; i < len(lines); i++ {
		if !strings.HasSuffix(strings.TrimRight(lines[i-1], "\r \t"), ":") {
			continue
		}
		head := nameAlone.FindStringSubmatch(lines[i-1])
		if head == nil || !keyIsSensitive(head[2]) {
			continue
		}
		m := valueAlone.FindStringSubmatch(lines[i])
		if m == nil || len(m[1]) <= len(head[1]) || strings.IndexByte("-#*&!|>[{<", m[2][0]) >= 0 ||
			strings.HasSuffix(m[2], ":") || !isWrittenValue(head[2], m[2]) {
			continue
		}
		lines[i] = m[1] + "<REDACTED:" + head[2] + ">" + m[3]
		st.add("key_name", 1)
	}
	return strings.Join(lines, "\n")
}

// --- command lines ---

var spacedFlag = regexp.MustCompile(`(?i)(^|[^A-Za-z0-9_.\-])(--[A-Za-z0-9_.\-]{0,48}?(?:password|passwd|pwd|token|secret|api[_\-]?key|access[_\-]?key|secret[_\-]?key|private[_\-]?key))` +
	`((?:[ \t]|\\\r?\n){1,16})(?:(\\?["'])([^"'\\\n]{1,256})|([^ \t\r\n"'<>|;&\\$\-][^ \t\r\n"'<>|;&\\]*))`)

// maskFlags masks --password x. In a help text or a sentence a word follows too, so a word of letters alone stays.
func maskFlags(s string, st *Stats) string {
	return spacedFlag.ReplaceAllStringFunc(s, func(m string) string {
		sub := spacedFlag.FindStringSubmatchIndex(m)
		key := strings.TrimLeft(m[sub[4]:sub[5]], "-")
		var start int
		var value string
		if sub[8] >= 0 {
			start, value = sub[10], m[sub[10]:sub[11]]
		} else {
			start, value = sub[12], trimmedValue(m[sub[12]:sub[13]])
		}
		if value == "" || plainWord.MatchString(value) || strings.HasPrefix(value, "$") || !isWrittenValue(key, value) ||
			fileAfterAKey("", value) || strings.HasPrefix(value, "id=") {
			return m
		}
		st.add("key_name", 1)
		return m[:start] + "<REDACTED:" + key + ">" + m[start+len(value):]
	})
}

const flagBlank = `(?:[ \t=]|\\\r?\n)`

var (
	// longer names first: the leftmost alternative is taken
	programName = regexp.MustCompile(`curl|mysqldump|mysqladmin|mysql|mariadb-dump|mariadb|sshpass|redis-cli|docker login|podman login|helm registry login`)
	// group 1 through the flag; 2 quote, 3 user, 4 password; or 5 user, 6 password
	userFlag = regexp.MustCompile(`([ \t\n](?:-[A-Za-z]{0,6}[uU]|--user|--proxy-user)` + flagBlank + `{0,16})` +
		`(?:(\\?["'])([^ \t\r\n:"'=\\$\-][^ \t\r\n:"'\\]{0,127}:)([^"'\\\n]{1,256})|([^ \t\r\n:"'=\\$\-][^ \t\r\n:"'\\]{0,127}:)([^ \t\r\n"'\\]+))`)
	// group 1 through the flag; 2 quote, 3 quoted password; or 4 bare
	placedFlags = map[string]*regexp.Regexp{
		"mysql":     placedFlag(`[ \t]-p`),
		"sshpass":   placedFlag(`[ \t]-p[ \t]{0,8}`),
		"redis-cli": placedFlag(`[ \t]-a[ \t]{1,8}`),
		"login":     placedFlag(`[ \t]-p[ \t=]{1,8}`),
	}
)

func placedFlag(flag string) *regexp.Regexp {
	return regexp.MustCompile(`(` + flag + `)(?:(\\?["'])([^"'\\\n]{1,256})|([^ \t\r\n"';|&\\$\-][^ \t\r\n"';|&\\]*))`)
}

func programFamily(name string) string {
	switch {
	case strings.HasPrefix(name, "mysql"), strings.HasPrefix(name, "mariadb"):
		return "mysql"
	case strings.HasSuffix(name, "login"):
		return "login"
	}
	return name
}

func isProgramByte(c byte) bool {
	return c == '_' || c == '.' || c == '-' || c >= '0' && c <= '9' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z'
}

// commandEnd is where the command line that holds s[at] ends, its continued lines included.
func commandEnd(s string, at int) int {
	for {
		i := strings.IndexByte(s[at:], '\n')
		if i < 0 {
			return len(s)
		}
		end := at + i
		if !strings.HasSuffix(strings.TrimRight(s[max(0, end-2):end], "\r"), `\`) {
			return end
		}
		at = end + 1
	}
}

// maskPlaced masks a password group of one program's flag on a command line. first is the index of the group that holds
// the text before the password, password the groups that may hold it.
func maskPlaced(re *regexp.Regexp, line string, password [2]int, st *Stats) string {
	var out strings.Builder
	written := 0
	for _, m := range re.FindAllStringSubmatchIndex(line, -1) {
		g := password[0]
		if m[2*g] < 0 {
			g = password[1]
		}
		start, end := m[2*g], m[2*g+1]
		if hasAnyPrefix(line[start:end], "<REDACTED", "$", "{", "*", "%") {
			continue
		}
		out.WriteString(line[written:start])
		out.WriteString("<REDACTED:password>")
		written = end
		st.add("key_name", 1)
	}
	if written == 0 {
		return line
	}
	out.WriteString(line[written:])
	return out.String()
}

// maskPrograms masks the password where a program's own flag puts it, on the line that names the program.
func maskPrograms(s string, st *Stats) string {
	type command struct {
		start, end int
		families   map[string]bool
	}
	var lines []command
	end := -1
	for _, m := range programName.FindAllStringIndex(s, -1) {
		if (m[0] > 0 && isProgramByte(s[m[0]-1])) || (m[1] < len(s) && isProgramByte(s[m[1]])) {
			continue
		}
		family := programFamily(s[m[0]:m[1]])
		if m[0] < end {
			lines[len(lines)-1].families[family] = true
			continue
		}
		end = commandEnd(s, m[1])
		lines = append(lines, command{m[1], end, map[string]bool{family: true}})
	}
	var out strings.Builder
	written := 0
	for _, c := range lines {
		line := s[c.start:c.end]
		masked := line
		if c.families["curl"] {
			masked = maskPlaced(userFlag, masked, [2]int{4, 6}, st)
		}
		for _, family := range []string{"login", "mysql", "redis-cli", "sshpass"} {
			if c.families[family] {
				masked = maskPlaced(placedFlags[family], masked, [2]int{3, 4}, st)
			}
		}
		if masked != line {
			out.WriteString(s[written:c.start])
			out.WriteString(masked)
			written = c.end
		}
	}
	if written == 0 {
		return s
	}
	out.WriteString(s[written:])
	return out.String()
}

// --- Authorization headers ---

var headerValue = regexp.MustCompile(`(?i)((?:^|[^A-Za-z])(?:proxy-)?authorization(?:\\?["'])?[ \t]{0,8}[:=][ \t]{0,8}(?:\\?["'])?)` +
	`((?:bearer|basic|token|apikey|api-key|splunk|sso-key)[ \t]{1,8})?([A-Za-z0-9._~+/=\-]{6,})`)

// maskHeaders masks the credential of an Authorization header behind a scheme, of any length. Without one only a header a
// command sends (-H) holds it: `authorization: x` alone is a key that names a setting.
func maskHeaders(s string, st *Stats) string {
	if !containsFold(s, "authorization") {
		return s
	}
	var out strings.Builder
	written := 0
	for _, m := range headerValue.FindAllStringSubmatchIndex(s, -1) {
		value := strings.TrimRight(s[m[6]:m[7]], ".")
		if plainWord.MatchString(value) ||
			(m[4] < 0 && (!sentByCommand(s, m[0]) || len(value) < 8 || !strings.ContainsAny(value, "0123456789"))) {
			continue
		}
		out.WriteString(s[written:m[6]])
		out.WriteString("<REDACTED:token>")
		written = m[6] + len(value)
		st.add("authorization", 1)
	}
	if written == 0 {
		return s
	}
	out.WriteString(s[written:])
	return out.String()
}

// sentByCommand reports whether the header that starts around at is the argument of -H or --header.
func sentByCommand(s string, at int) bool {
	// the match may begin on the character before the name
	for at < len(s) && !(s[at] >= 'a' && s[at] <= 'z' || s[at] >= 'A' && s[at] <= 'Z') {
		at++
	}
	before := strings.TrimRight(s[max(0, at-16):at], " =\"'\\")
	return strings.HasSuffix(before, "-H") || strings.HasSuffix(before, "--header")
}

// maskWritten applies every rule here but the header's, which is its own switch (authorization).
func maskWritten(s string, st *Stats) string {
	if strings.ContainsAny(s, ":=") || strings.Contains(s, "：") {
		s = maskLabels(s, st)
	}
	if strings.IndexByte(s, '|') >= 0 {
		s = maskTables(s, st)
	}
	if strings.Contains(s, ":\n") || strings.Contains(s, ":\r\n") {
		s = maskNextLine(s, st)
	}
	if strings.Contains(s, "--") {
		s = maskFlags(s, st)
	}
	if programName.MatchString(s) {
		s = maskPrograms(s, st)
	}
	return s
}
