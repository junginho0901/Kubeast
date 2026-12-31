package auth

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
)

// The session cookie: its names, and the one place a request's is read, written and cleared.

// DefaultSessionCookie is the cookie's name when AUTH_COOKIE_NAME is unset.
const DefaultSessionCookie = "kubeast.token"

// HostCookiePrefix and SecureCookiePrefix are the name prefixes a browser holds to rules. A __Host- cookie must be
// Secure, with Path=/ and no Domain, so a page on another host of the same site can neither set nor replace it; a
// __Secure- cookie must only be Secure, which does not stop another host from setting it.
const (
	HostCookiePrefix   = "__Host-"
	SecureCookiePrefix = "__Secure-"
)

// TokenUseHeader is the JWT header field that says where a token may travel. It sorts before "alg", so it is the first
// key of the header.
const TokenUseHeader = "Kubeast-Token-Use"

// The values of TokenUseHeader. A sign-in token of a Secure-cookie install has TokenUseHostCookie: a cookie holding it
// is taken under the prefixed name only. TokenUseHeaderOnly and TokenUseOAuth tokens are never taken from a cookie.
const (
	TokenUseOAuth      = "oauth"
	TokenUseHostCookie = "host-cookie"
	TokenUseHeaderOnly = "header-only"
)

// ErrSessionCookieRefused says the request carries a session cookie that must not sign it in.
var ErrSessionCookieRefused = errors.New("session cookie refused")

// HasCookiePrefix reports whether a cookie name starts with __Host- or __Secure-.
func HasCookiePrefix(name string) bool {
	return strings.HasPrefix(name, HostCookiePrefix) || strings.HasPrefix(name, SecureCookiePrefix)
}

// SessionCookieName is the name the sign-in cookie is written under: the configured name ("" is the default), with
// __Host- before it when the cookie is Secure and the name has no prefix of its own.
func SessionCookieName(name string, secure bool) string {
	if name == "" {
		name = DefaultSessionCookie
	}
	if !secure || HasCookiePrefix(name) {
		return name
	}
	return HostCookiePrefix + name
}

// sessionCookieReadNames splits the names a configured name is read under: current, and plain, the unprefixed name
// that is also read when no current cookie came ("" when the configured name has a prefix of its own).
func sessionCookieReadNames(name string) (current, plain string) {
	if name == "" {
		name = DefaultSessionCookie
	}
	if HasCookiePrefix(name) {
		return name, ""
	}
	return HostCookiePrefix + name, name
}

// SessionCookieToken is the token of the request's session cookie, "" when it carries none. The services do not know
// whether the install writes Secure cookies, so both names are read: a __Host- cookie alone when one came (an expired or
// wrong one does not give way to the plain name), else the first cookie of the plain name. ErrSessionCookieRefused
// answers two __Host- cookies of one name, a token that travels in the Authorization header only, and under the plain
// name a token of a Secure-cookie install: one issued since the upgrade cannot be planted there by another host.
func SessionCookieToken(r *http.Request, name string) (string, error) {
	current, plain := sessionCookieReadNames(name)
	cookies := r.CookiesNamed(current)
	if len(cookies) > 1 && strings.HasPrefix(current, HostCookiePrefix) {
		return "", ErrSessionCookieRefused
	}
	underPlain := false
	if len(cookies) == 0 && plain != "" {
		cookies, underPlain = r.CookiesNamed(plain), true
	}
	if len(cookies) == 0 || cookies[0].Value == "" {
		return "", nil
	}
	token := cookies[0].Value
	// a token holds no space, and a service that trims the value would otherwise read a header the check below did not
	if strings.ContainsAny(token, " \t") || IsOAuthMarked(token) {
		return "", ErrSessionCookieRefused
	}
	switch tokenUse(token) {
	case TokenUseOAuth, TokenUseHeaderOnly:
		return "", ErrSessionCookieRefused
	case TokenUseHostCookie:
		if underPlain {
			return "", ErrSessionCookieRefused
		}
	}
	return token, nil
}

// tokenUse reads TokenUseHeader from a token's header without checking the signature, which the caller does; "" when
// there is none or the header cannot be read (such a token does not pass the signature check).
func tokenUse(token string) string {
	segment, _, _ := strings.Cut(token, ".")
	raw, err := base64.RawURLEncoding.DecodeString(segment)
	if err != nil {
		return ""
	}
	var header map[string]any
	if json.Unmarshal(raw, &header) != nil {
		return ""
	}
	use, _ := header[TokenUseHeader].(string)
	return use
}

// SetSessionCookie writes the sign-in cookie. SameSite is Strict: it never rides a cross-site request, and deep links
// still work since the first request only fetches the SPA's static HTML.
func SetSessionCookie(w http.ResponseWriter, name, token string, maxAge int, secure bool) {
	writeSessionCookie(w, SessionCookieName(name, secure), token, maxAge, secure || HasCookiePrefix(name))
}

// ClearSessionCookie removes the sign-in cookie under both of its names.
func ClearSessionCookie(w http.ResponseWriter, name string, secure bool) {
	current, plain := sessionCookieReadNames(name)
	// a browser ignores a line for a prefixed name that is not Secure with Path=/
	writeSessionCookie(w, current, "", -1, true)
	if plain != "" {
		writeSessionCookie(w, plain, "", -1, secure)
	}
}

// ClearPlainSessionCookie removes the cookie under the unprefixed name, once the prefixed one has taken its place. It
// does nothing where the plain name is the one written (cookies not Secure, or a configured name with a prefix).
func ClearPlainSessionCookie(w http.ResponseWriter, name string, secure bool) {
	if _, plain := sessionCookieReadNames(name); secure && plain != "" {
		writeSessionCookie(w, plain, "", -1, true)
	}
}

// HasBothSessionCookies reports whether the request carries the cookie under its prefixed name and under the plain one.
func HasBothSessionCookies(r *http.Request, name string) bool {
	current, plain := sessionCookieReadNames(name)
	return plain != "" && len(r.CookiesNamed(current)) > 0 && len(r.CookiesNamed(plain)) > 0
}

func writeSessionCookie(w http.ResponseWriter, name, value string, maxAge int, secure bool) {
	http.SetCookie(w, &http.Cookie{
		Name:     name,
		Value:    value,
		Path:     "/",
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteStrictMode,
	})
}
