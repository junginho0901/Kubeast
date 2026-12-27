package redact

import (
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Credentials as prose, markdown, tables and command lines write them: a decorated or Korean name (**password**: x,
// | password | x |, 비밀번호: x), a value on the line below its name, a flag followed by a space, a program's own
// password flag, an Authorization header and cookies. The same rules as ai-service's redact_written.py; both run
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
		{regexp.MustCompile(`(?:비밀번호|패스워드)$`), "password"},
		{regexp.MustCompile(`(?:토큰)$`), "token"},
		{regexp.MustCompile(`(?:API ?키|api ?키)$`), "api_key"},
		{regexp.MustCompile(`(?:액세스 ?키|접근 ?키)$`), "access_key"},
		{regexp.MustCompile(`(?:시크릿 ?키|비밀 ?키)$`), "secret_key"},
		{regexp.MustCompile(`(?:시크릿)$`), "secret"},
	}
	englishEnds = []string{"password", "passwords", "passwd", "pwd", "secret", "token", "key", "keys", "credential", "credentials"}
	koreanEnds  = []string{"비밀번호", "패스워드", "토큰", "키", "시크릿"}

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
	"ok": true,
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

var (
	// A reference that is closed stands for a value kept elsewhere: ${NAME}, $(a command), {{ template }}.
	reference        = regexp.MustCompile(`\$\{[A-Za-z_][A-Za-z0-9_.\-]{0,64}\}|\$\((?:[^()\n]|\([^()\n]*\))+\)|\{\{[^{}\n]{0,128}\}\}`)
	leadingReference = regexp.MustCompile(`^(?:\$\{[A-Za-z_][A-Za-z0-9_.\-]{0,64}\}|\$\((?:[^()\n]|\([^()\n]*\))+\)|\{\{[^{}\n]{0,128}\}\})`)
	// A note or a placeholder that opens with a bracket: (the, [optional], [REDACTED
	bracketed = regexp.MustCompile(`^[(\[][A-Za-z]*[)\]]?$`)
)

var (
	// The references a name alone fills: a label's value that holds one is composed, as `e2e-${tag}-1` is.
	namedReference = regexp.MustCompile(`\$\{[A-Za-z_][A-Za-z0-9_.\-]{0,64}\}|\$\([A-Za-z_][A-Za-z0-9_.\-]{0,64}\)|\{\{[^{}\n]{0,128}\}\}`)
	alnum          = regexp.MustCompile(`[A-Za-z0-9]`)
	// Behind a flag ending in "-pass": a number, a time, an address with its port or a file's name.
	notAPass = regexp.MustCompile(`^(?:[0-9]{1,4}(?:ms|[smhd])?|[a-z][a-z0-9.\-]*:[0-9]{1,5}|[0-9A-Za-z_\-]+\.(?:mp4|log|txt|json|ya?ml))$`)
)

// What an example writes where a value goes: ... or %NAME%.
var placeholder = regexp.MustCompile(`^(?:\.{3,}|%[A-Za-z_][A-Za-z0-9_]{0,64}%)$`)

// A substitution that spells its value out: echo or printf with no variable in it holds the value, not a place for it.
var spelledSubstitution = regexp.MustCompile(`^\$\([ \t]*(?:echo|printf)(?:[ \t]|\\+[nrt])[^$\x60]*$`)

// onlyReferences reports a value kept elsewhere: nothing but marks stands beside its references.
func onlyReferences(value string) bool {
	rest := reference.ReplaceAllStringFunc(value, func(r string) string {
		if spelledSubstitution.MatchString(r) {
			return r
		}
		return ""
	})
	return rest != value && !alnum.MatchString(rest)
}

// quotesAReference reports a reference that fills the quotes opened before s[at]; it may hold quotes of the other kind.
func quotesAReference(s string, at int, quote string) bool {
	m := leadingReference.FindStringIndex(s[at:])
	return m != nil && !spelledSubstitution.MatchString(s[at:at+m[1]]) && strings.HasPrefix(s[at+m[1]:], quote)
}

// Flags whose names end in "pass" and hold a password; the rules for such a key would read a result.
var passFlags = []string{"pass", "passphrase", "requirepass", "masterauth"}

// isLabelValue is isWrittenValue for what a label holds, where a value composed around a named reference stays.
func isLabelValue(key, value string, quoted bool) bool {
	return !namedReference.MatchString(value) && isWrittenValue(key, value, quoted)
}

// isWrittenValue reports whether what stands where a value would is one. In quotes a first character says nothing about it.
func isWrittenValue(key, value string, quoted bool) bool {
	v := strings.Trim(value, "*_`~\"'.,;:!()")
	if v == "" || !isASCII(v) || placeholder.MatchString(value) || onlyReferences(value) || (!quoted && (value == "{{" || value == "{{-")) || (strings.HasPrefix(value, "<") && strings.Contains(value, ">")) {
		return false
	}
	if !quoted && (bracketed.MatchString(value) || hasAnyPrefix(v, "http://", "https://", "/", "./", "~/")) {
		return false
	}
	if hasAnyPrefix(v, "http://", "https://") || (strings.HasPrefix(v, "/") && strings.Contains(v[1:], "/")) {
		return false
	}
	l := strings.ToLower(v)
	if states[l] || inlineNotAValue[l] {
		return false
	}
	return endsWithAny(strings.ToLower(key), passFlags) || !inlineValueStays(key, v)
}

// endsThere reports whether a value ends its line, cell or sentence. Korean written right against a short one, or against
// letters, makes it a word: 8자, ConfigMap에.
func endsThere(rest, value string) bool {
	if r, _ := utf8.DecodeRuneInString(rest); r > 0x7f && unicode.IsLetter(r) && (len(value) < 6 || onlyLetters(value)) {
		return false
	}
	return labelEnd.MatchString(rest)
}

func onlyLetters(s string) bool {
	for _, r := range s {
		if !unicode.IsLetter(r) {
			return false
		}
	}
	return s != ""
}

var (
	wordsOnly    = regexp.MustCompile(`^(?:[A-Z]?[a-z]+(?:[A-Z][a-z]+)*|[A-Z]+)$`)
	variableName = regexp.MustCompile(`^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$`)
	countShaped  = regexp.MustCompile(`^[0-9][0-9,.]*[KMkm]?$`)
	fileName     = regexp.MustCompile(`^[a-z0-9_.\-]+\.(?:crt|cert|key|pem|json|yaml|yml|conf|txt|env)$`)
	// A Kubernetes object's name: lower-case parts, one of them a word no hexadecimal id spells (spellsNoHex).
	objectName = regexp.MustCompile(`^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$`)
	wordPart   = regexp.MustCompile(`^[a-z]*[g-z][a-z]*$`)
)

func spellsNoHex(v string) bool {
	for _, part := range strings.Split(v, "-") {
		if wordPart.MatchString(part) {
			return true
		}
	}
	return false
}

// namesOrStates reports what stands where a value would and is none: a dash, a variable's name, and under any name but a
// password's a word of letters (unauthorized, JWT, username), a count, or a file's or an object's name.
func namesOrStates(key, value string) bool {
	v := strings.Trim(value, "*_`~\"'.,;:!()")
	if v == "-" || variableName.MatchString(v) {
		return true
	}
	k := strings.ToLower(key)
	if strings.HasSuffix(k, "-pass") && notAPass.MatchString(v) {
		return true
	}
	if endsWithAny(k, []string{"password", "passwords", "passwd", "pwd"}) || endsWithAny(k, passFlags) {
		return false
	}
	if strings.Contains(k, "token") && countShaped.MatchString(v) {
		return true
	}
	return wordsOnly.MatchString(v) || fileName.MatchString(baseName(v)) || (objectName.MatchString(v) && spellsNoHex(v))
}

// trimmedValue is a bare value without the sentence punctuation and decoration behind it. A reference keeps what closes it.
func trimmedValue(v string) string {
	end := len(strings.TrimRight(v, "*_`~.,;:)]}"))
	for _, r := range reference.FindAllStringIndex(v, -1) {
		end = max(end, r[1])
	}
	return v[:end]
}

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

// lastRunes is the last n characters of s.
func lastRunes(s string, n int) string {
	i := len(s)
	for ; n > 0 && i > 0; n-- {
		_, size := utf8.DecodeLastRuneInString(s[:i])
		i -= size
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
		key, korean := labelName(lastRunes(s[:i], nameWindow), decorated)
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
		after := at + m[1]
		if bare {
			// a backslash that writes no new line or quote is part of the value
			if after < len(s) && s[after] == '\\' && (after+1 == len(s) || !strings.ContainsRune(`nrt"\`, rune(s[after+1]))) {
				after++
				value = trimmedValue(s[start:after])
				end = start + len(value)
			}
		}
		if !isLabelValue(key, value, !bare) || (!bare && strings.ContainsAny(value, " \t")) || !endsThere(s[after:], value) ||
			namesOrStates(key, value) {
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

// A markdown table's line under its head, or a border as a database's client draws it.
var tableDivider = regexp.MustCompile(`^[ \t]*[|+]?[ \t:]*-{3}[ \t:|+\-]*\r?$`)

// maskTables masks a cell next to a credential's name, and the cells under a column it heads.
func maskTables(s string, st *Stats) string {
	lines := strings.Split(s, "\n")
	columns := map[int]string{}
	headed := false
	for i, line := range lines {
		if tableDivider.MatchString(line) {
			continue
		}
		if !strings.HasPrefix(strings.TrimLeft(line, " \t"), "|") {
			clear(columns)
			headed = false
			continue
		}
		cells := strings.Split(line, "|")
		if !headed && i+1 < len(lines) && tableDivider.MatchString(lines[i+1]) {
			headed = true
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
			if value == "" || strings.ContainsAny(value, " \t") || cellName(value) != "" || !isLabelValue(key, value, false) || namesOrStates(key, value) {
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
			strings.HasSuffix(m[2], ":") || !isLabelValue(head[2], m[2], false) || namesOrStates(head[2], m[2]) {
			continue
		}
		lines[i] = m[1] + "<REDACTED:" + head[2] + ">" + m[3]
		st.add("key_name", 1)
	}
	return strings.Join(lines, "\n")
}

// --- command lines ---

// What stands between quotes: a substitution that spells its value out, its own quotes included, or up to the next quote.
const inQuotes = `(?:\$\([ \t]{0,8}(?:echo|printf)[ \t](?:[^$()\\\n]|\\+["'nrt]){1,256}\)[^"'\\\n]{0,256}|[^"'\\\n]{1,256})`

var spacedFlag = regexp.MustCompile(`(?i)(^|[^A-Za-z0-9_.\-])(--(?:[A-Za-z0-9_.\-]{0,48}?(?:password|passwd|pwd|token|secret|api[_\-]?key|access[_\-]?key|secret[_\-]?key|private[_\-]?key|requirepass|masterauth)` +
	`|(?:[A-Za-z0-9_.\-]{0,48}?[_.\-])?(?:pass|passphrase)))` +
	`((?:[ \t]|\\\r?\n){1,16})(?:(\\?["'])(` + inQuotes + `)|([^ \t\r\n"'<>|;&\\$\-][^ \t\r\n"'<>|;&\\]*))`)

// turnsOff reports a flag that turns something off: --no-password takes no value.
func turnsOff(name string) bool {
	return hasAnyPrefix(strings.ToLower(name), "no-", "skip-", "disable-", "allow-empty-")
}

// maskFlags masks --password x. In a help text or a sentence a word follows too, so a word of letters alone stays.
func maskFlags(s string, st *Stats) string {
	var out strings.Builder
	written := 0
	for at := 0; ; {
		sub := spacedFlag.FindStringSubmatchIndex(s[at:])
		if sub == nil {
			break
		}
		for i := range sub {
			if sub[i] >= 0 {
				sub[i] += at
			}
		}
		at = sub[1]
		key := strings.TrimLeft(s[sub[4]:sub[5]], "-")
		// ^ also matches where a long quoted value was cut; a flag glued to a name is none
		if sub[2] == sub[3] && sub[4] > 0 && isProgramByte(s[sub[4]-1]) {
			at = sub[5]
			continue
		}
		if turnsOff(key) {
			// what follows it is not its value, and may be the next flag
			at = sub[5]
			continue
		}
		var start int
		var value string
		quoted := sub[8] >= 0
		if quoted {
			start, value = sub[10], s[sub[10]:sub[11]]
		} else {
			start, value = sub[12], trimmedValue(s[sub[12]:sub[13]])
		}
		if value == "" || plainWord.MatchString(value) || inlineReference.MatchString(value) ||
			!isWrittenValue(key, value, quoted) || namesOrStates(key, value) || fileAfterAKey("", value) || strings.HasPrefix(value, "id=") ||
			(quoted && quotesAReference(s, start, s[sub[8]:sub[9]])) {
			continue
		}
		st.add("key_name", 1)
		out.WriteString(s[written:start])
		out.WriteString("<REDACTED:" + key + ">")
		written = start + len(value)
	}
	if written == 0 {
		return s
	}
	out.WriteString(s[written:])
	return out.String()
}

const flagBlank = `(?:[ \t=]|\\\r?\n)`

var (
	// longer names first: the leftmost alternative is taken
	programName = regexp.MustCompile(`curl|mysqldump|mysqladmin|mysql|mariadb-dump|mariadb|sshpass|redis-cli|docker login|podman login|helm registry login`)
	// group 1 through the colon after the user: 2 the quote; 3 the password
	userFlagQuoted = `([ \t\n](?:-[A-Za-z]{0,6}[uU]|--user|--proxy-user)` + flagBlank + `{0,16}(\\?["'])[^ \t\r\n:"'=\\$\-` + "`" + `][^ \t\r\n:"'\\` + "`" + `]{0,127}:)(` + inQuotes + `)`
	userFlagBare   = `([ \t\n](?:-[A-Za-z]{0,6}[uU]|--user|--proxy-user)` + flagBlank + `{0,16}[^ \t\r\n:"'=\\$\-` + "`" + `][^ \t\r\n:"'\\` + "`" + `]{0,127}:)([^ \t\r\n"'\\` + "`" + `]+)`
	userFlag       = regexp.MustCompile(userFlagQuoted + `|` + userFlagBare)
	// group 1 through the flag; 2 quote, 3 quoted password; or 4 through the flag, 5 bare
	placedFlags = map[string]*regexp.Regexp{
		"mysql": placedFlag(`[ \t]-p`),
		// sshpass reads its own flags only before the command it runs
		"sshpass":   placedFlag(`^(?:[ \t]+-(?:[evVh]|[fdP][ \t]*[^ \t\r\n]+))*[ \t]+-p[ \t]{0,8}`),
		"redis-cli": placedFlag(`[ \t]-a[ \t]{1,8}`),
		"login":     placedFlag(`[ \t]-p[ \t=]{1,8}`),
	}
	// mysql's glued -p is a container's port in `docker run --name mysql -p3306:3306`.
	portsShaped = regexp.MustCompile(`^[0-9.]*:?[0-9]{1,5}:[0-9]{1,5}(?:/(?:tcp|udp))?$`)
	// Where one command of a line ends and the next begins, outside quotes: group 1.
	commandSeparators = regexp.MustCompile(`"[^"]*"|'[^']*'|([ \t](?:&&|\|\|?)|;)`)
)

func placedFlag(flag string) *regexp.Regexp {
	return regexp.MustCompile(`(` + flag + `)(?:(\\?["'])(` + inQuotes + `)|([^ \t\r\n"';|&\\$\-` + "`" + `][^ \t\r\n"';|&\\` + "`" + `]*))`)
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

// programsIn is where each program named in s stands as a word.
func programsIn(s string) [][]int {
	var found [][]int
	for _, m := range programName.FindAllStringIndex(s, -1) {
		if (m[0] > 0 && isProgramByte(s[m[0]-1])) || (m[1] < len(s) && isProgramByte(s[m[1]])) {
			continue
		}
		found = append(found, m)
	}
	return found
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

// password reports whether what a program's flag holds is a password, not the text that closes around the flag or a
// reference. In quotes it may begin with any character a closing quote is not read as.
func password(value string, quoted bool) bool {
	if value == "" || strings.IndexByte(" \t,;:)]}", value[0]) >= 0 || strings.HasPrefix(value, "//") ||
		inlineReference.MatchString(value) || placeholder.MatchString(value) || onlyReferences(value) {
		return false
	}
	if strings.HasPrefix(value, "<") && strings.Contains(value, ">") {
		return false
	}
	if !quoted && hasAnyPrefix(value, "<", "$", "{", "*", "%", "`", ".") {
		return false
	}
	switch strings.ToLower(value) {
	case "password", "passwd", "pass", "pwd", "secret", "token": // an example writes the word itself: curl -u user:password
		return false
	}
	return true
}

// maskFlagValues masks the password group of one program's flag. A match holds it in one of two groups: quoted is the
// one behind an opening quote, bare the other.
func maskFlagValues(re *regexp.Regexp, line, family string, quoted, bare int, st *Stats) string {
	var out strings.Builder
	written := 0
	for _, m := range re.FindAllStringSubmatchIndex(line, -1) {
		g := quoted
		if m[2*g] < 0 {
			g = bare
		}
		start, end := m[2*g], m[2*g+1]
		value := line[start:end]
		if g == bare {
			value = strings.TrimRight(value, ",;)")
		} else if strings.IndexByte(".<`", value[0]) >= 0 {
			// the quote closed a sentence or a string
			if quote := line[m[2*g-2]:m[2*g-1]]; strings.Contains(value, " ") || !strings.HasPrefix(line[end:], quote[len(quote)-1:]) {
				continue
			}
		}
		if g == quoted && quotesAReference(line, start, line[m[2*g-2]:m[2*g-1]]) {
			continue
		}
		if !password(value, g == quoted) || (family == "mysql" && portsShaped.MatchString(value)) {
			continue
		}
		out.WriteString(line[written:start])
		out.WriteString("<REDACTED:password>")
		written = start + len(value)
		st.add("key_name", 1)
	}
	if written == 0 {
		return line
	}
	out.WriteString(line[written:])
	return out.String()
}

// maskCommand masks one command: each program's flags, from where the program is named on.
func maskCommand(command string, st *Stats) string {
	first := map[string]int{}
	for _, m := range programsIn(command) {
		family := programFamily(command[m[0]:m[1]])
		if _, ok := first[family]; !ok {
			first[family] = m[1]
		}
	}
	families := make([]string, 0, len(first))
	for family := range first {
		families = append(families, family)
	}
	// the last one first, so that an earlier place stays where it was
	slices.SortFunc(families, func(a, b string) int { return first[b] - first[a] })
	for _, family := range families {
		at := first[family]
		rest := command[at:]
		if family == "curl" {
			rest = maskFlagValues(userFlag, rest, family, 3, 5, st)
		} else {
			rest = maskFlagValues(placedFlags[family], rest, family, 3, 4, st)
		}
		command = command[:at] + rest
	}
	return command
}

// maskPrograms masks the password where a program's own flag puts it, on the command that names the program.
func maskPrograms(s string, st *Stats) string {
	var out strings.Builder
	written, end := 0, -1
	for _, m := range programsIn(s) {
		if m[0] < end {
			continue
		}
		start := max(strings.LastIndexByte(s[:m[0]], '\n')+1, end, 0)
		end = commandEnd(s, m[1])
		line := s[start:end]
		// every one of these flags stands behind a blank: a line without one has nothing to read
		if !slices.ContainsFunc([]string{" -", "\t-", "\n-"}, func(mark string) bool { return flagFollows(line, mark) }) {
			continue
		}
		var masked strings.Builder
		at := 0
		for _, sep := range commandSeparators.FindAllStringSubmatchIndex(line, -1) {
			if sep[2] >= 0 {
				masked.WriteString(maskCommand(line[at:sep[0]], st))
				masked.WriteString(line[sep[2]:sep[3]])
				at = sep[1]
			}
		}
		masked.WriteString(maskCommand(line[at:], st))
		if masked.String() != line {
			out.WriteString(s[written:start])
			out.WriteString(masked.String())
			written = end
		}
	}
	if written == 0 {
		return s
	}
	out.WriteString(s[written:])
	return out.String()
}

// --- headers and cookies ---

var headerValue = regexp.MustCompile(`(?i)((?:^|[^A-Za-z])(?:proxy-)?authorization(?:\\?["'])?[ \t]{0,8}[:=][ \t]{0,8}(?:\\?["'])?)` +
	`((?:bearer|basic|token|apikey|api-key|splunk|sso-key|geniekey|key|bot|oauth)[ \t]{1,8})?([A-Za-z0-9._~+/=\-]{6,})`)

// maskHeaders masks the credential of an Authorization header behind a scheme, of any length. Without a scheme it is one
// with a digit and 8 characters in a header a command sends (-H), and else with 16 and no object's name:
// `authorization: x` alone is a key that names a setting.
func maskHeaders(s string, st *Stats) string {
	if !containsFold(s, "authorization") {
		return s
	}
	var out strings.Builder
	written := 0
	for _, m := range headerValue.FindAllStringSubmatchIndex(s, -1) {
		value := strings.TrimRight(s[m[6]:m[7]], ".")
		longEnough := len(value) >= 16 && !readsAsAName(value)
		if sentByCommand(s, m[0]) {
			longEnough = len(value) >= 8
		}
		if plainWord.MatchString(value) || (m[4] < 0 &&
			(!longEnough || !strings.ContainsAny(value, "0123456789") || strings.HasPrefix(value, "AWS4-"))) {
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

const secretHeader = `[A-Za-z0-9_\-]{0,48}?(?:token|secret|password|api-?key|auth-key|access-key|app-key|application-key|subscription-key)`

var (
	// group 1 through the colon: 2 the quote, 3 quoted value; or 4 through the colon, 5 bare value
	sentHeader = regexp.MustCompile(`(?i)((?:^|[^A-Za-z0-9_\-])(?:-H|--header)(?:=|[ \t]{1,8}|[ \t]*\\\r?\n[ \t]*)(\\?["'])` + secretHeader + `[ \t]*:[ \t]*)([^"'\\\r\n \t][^"'\\\r\n]*)` +
		`|((?:^|[^A-Za-z0-9_\-])(?:-H|--header)(?:=|[ \t]{1,8}|[ \t]*\\\r?\n[ \t]*)` + secretHeader + `[ \t]*:[ \t]*)([^ \t"'\\\r\n]+)`)
	headerLine = regexp.MustCompile(`(?i)^(` + secretHeader + `[ \t]*:[ \t]*)([^ \t\r\n][^\r\n]*)$`)
)

func isHeaderValue(value string) bool {
	l := strings.ToLower(value)
	return !hasAnyPrefix(value, "<", "$", "{", "*", "%", "...") && !states[l] && !inlineNotAValue[l] && l != "fetch" &&
		!variableName.MatchString(value)
}

// maskSentHeaders masks a header a command sends whose name says it holds a credential.
func maskSentHeaders(s string, st *Stats) string {
	var out strings.Builder
	written := 0
	for _, m := range sentHeader.FindAllStringSubmatchIndex(s, -1) {
		g := 3
		if m[2*g] < 0 {
			g = 5
		}
		if !isHeaderValue(s[m[2*g]:m[2*g+1]]) {
			continue
		}
		out.WriteString(s[written:m[2*g]])
		out.WriteString("<REDACTED:token>")
		written = m[2*g+1]
		st.add("key_name", 1)
	}
	if written == 0 {
		return s
	}
	out.WriteString(s[written:])
	return out.String()
}

var (
	cookieHeader = regexp.MustCompile(`(?i)((?:^|[^A-Za-z\-])(?:set-)?cookie(?:\\?["'])?[ \t]{0,8}:[ \t]{0,8}(?:\\?["'])?)([^"'\\\r\n<>]+)`)
	cookiePair   = regexp.MustCompile(`([^=;, \t]+=)([^;, \t]+)`)
)

var cookieAttributes = map[string]bool{
	"path=": true, "domain=": true, "expires=": true, "max-age=": true, "samesite=": true, "version=": true, "priority=": true,
}

// maskCookies masks the value of each cookie of six characters or more; names and attributes stay.
func maskCookies(value string, st *Stats) string {
	var out strings.Builder
	written := 0
	for _, m := range cookiePair.FindAllStringSubmatchIndex(value, -1) {
		// a pair begins the value or follows a separator
		if m[0] > 0 && !strings.ContainsRune("; \t", rune(value[m[0]-1])) {
			continue
		}
		held := value[m[4]:m[5]]
		if cookieAttributes[strings.ToLower(value[m[2]:m[3]])] || utf8.RuneCountInString(held) < 6 || hasAnyPrefix(held, "$", "{", "*", "%", "...") {
			continue
		}
		// letters or digits alone say a state, a name or a number: session=expired, name=INGRESSCOOKIE
		if onlyLetters(held) || strings.Trim(held, "0123456789") == "" {
			continue
		}
		out.WriteString(value[written:m[4]])
		out.WriteString("<REDACTED:cookie>")
		written = m[5]
		st.add("key_name", 1)
	}
	if written == 0 {
		return value
	}
	out.WriteString(value[written:])
	return out.String()
}

// namesHeader reports a member maskMember reads by its name.
func namesHeader(name string) bool {
	switch strings.ToLower(name) {
	case "cookie", "set-cookie", "authorization", "proxy-authorization":
		return true
	}
	return false
}

// maskMember masks what a decoded mapping says by where it stands: a Cookie or Authorization member, and a header written
// as a name and a value. name is the member's key, or the header's name for its value.
func maskMember(name, held string, o Options, st *Stats) string {
	switch strings.ToLower(name) {
	case "cookie", "set-cookie":
		if o.on("key_name") {
			return maskCookies(held, st)
		}
	case "authorization", "proxy-authorization":
		if o.on("authorization") {
			const prefix = "Authorization: "
			return maskHeaders(prefix+held, st)[len(prefix):]
		}
	}
	return held
}

// maskWritten applies every rule here but the Authorization header's, which is its own switch.
func maskWritten(s string, st *Stats) string {
	// Each rule first looks for what it cannot match without: most text goes through none of them.
	named := nextCredentialWord(s, 0) >= 0 || slices.ContainsFunc(koreanEnds, func(w string) bool { return strings.Contains(s, w) })
	if named && (strings.ContainsAny(s, ":=") || strings.Contains(s, "：")) {
		s = maskLabels(s, st)
	}
	if named && strings.IndexByte(s, '|') >= 0 {
		s = maskTables(s, st)
	}
	if named && (strings.Contains(s, ":\n") || strings.Contains(s, ":\r\n")) {
		s = maskNextLine(s, st)
	}
	if strings.Contains(s, "--") {
		s = maskFlags(s, st)
	}
	if slices.ContainsFunc([]string{"curl", "mysql", "mariadb", "sshpass", "redis-cli", " login"}, func(w string) bool { return strings.Contains(s, w) }) {
		s = maskPrograms(s, st)
	}
	if strings.Contains(s, "-H") || strings.Contains(s, "--header") {
		s = maskSentHeaders(s, st)
	}
	if strings.Contains(s, "ookie") || strings.Contains(s, "OOKIE") {
		s = cookieHeader.ReplaceAllStringFunc(s, func(m string) string {
			sub := cookieHeader.FindStringSubmatch(m)
			return sub[1] + maskCookies(sub[2], st)
		})
	}
	return s
}
