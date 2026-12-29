package redact

import (
	"regexp"
	"strings"
)

// Python twin: app/services/redact.py `_sub_url_credentials` and `_URL_TOKEN`.
var (
	// urlHead: a URL through the colon of its userinfo; the user's name may be empty (redis://:password@host).
	urlHead = regexp.MustCompile(`[A-Za-z][A-Za-z0-9+.\-]*://[^:/\s@"']*:`)
	// urlToken: a web address whose userinfo is one long word, as an access token is put there.
	urlToken = regexp.MustCompile(`(?i)(https?://)([A-Za-z0-9_\-.~%+=]{16,})@`)
)

// maskURLPasswords replaces what stands between a URL's userinfo colon and its "@". A password may hold "@": it goes from
// the colon to the first "@", and on to the last one before the path that follows.
func maskURLPasswords(s string, st *Stats) string {
	var out strings.Builder
	at, dead := 0, -1
	for _, loc := range urlHead.FindAllStringIndex(s, -1) {
		p := loc[1]
		if loc[0] < at || p < dead {
			continue
		}
		cut := len(s)
		if stop := strings.IndexAny(s[p:], "@ \t\r\n\f\v\"'"); stop >= 0 {
			cut = p + stop
		}
		if cut == len(s) || s[cut] != '@' {
			dead = cut // a password field with no "@" is not read again from the next start
			continue
		}
		authority := s[cut:]
		if end := strings.IndexAny(authority, "/?#, \t\r\n\f\v\"'"); end >= 0 {
			authority = authority[:end]
		}
		cut += strings.LastIndexByte(authority, '@')
		// or the whole userinfo is that mark
		marked := s[p:cut] == "<REDACTED:password>" || s[p:cut] == "password>" && strings.HasSuffix(s[loc[0]:p], "://<REDACTED:")
		if cut == p || marked {
			continue
		}
		out.WriteString(s[at:p])
		out.WriteString("<REDACTED:password>")
		at = cut
		st.add("url_credentials", 1)
	}
	if at > 0 {
		out.WriteString(s[at:])
		s = out.String()
	}
	return replaceCount(urlToken, s, func(m string) string {
		sub := urlToken.FindStringSubmatch(m)
		if !strings.ContainsAny(sub[2], "0123456789") || !strings.ContainsAny(strings.ToLower(sub[2]), "abcdefghijklmnopqrstuvwxyz") {
			return m
		}
		return sub[1] + "<REDACTED:password>@"
	}, st, "url_credentials")
}
