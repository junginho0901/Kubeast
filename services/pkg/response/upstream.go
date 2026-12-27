package response

import (
	"context"
	"errors"
	"log/slog"
	"regexp"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// upstreamUnreachable stands in for a failed call in what a caller reads.
const upstreamUnreachable = "server unreachable"

// upstreamTimedOut stands in for a call whose time ran out before an answer.
const upstreamTimedOut = "server did not answer in time"

// failedCall matches the text of a failed outbound call as Go writes it, its quotes escaped or not (inside a JSON
// answer): net/url's `Get "http://host/path": dial tcp 10.0.0.1:80: …`, the dial, read, write or lookup alone, a
// kube-apiserver proxy error, an x509 name mismatch and pgx's connect failure. A redirect that was not followed is
// quoted as the store wrote it (//host/path, HTTP://host), so its words are looked for instead of a scheme. Also when an
// error on the way flattened it to text with %v. The quoted URL and the backquoted name stop at a line end, so a start
// with no end costs one line, not the rest of the text. It looks for Go's own words, never for the shape of an address,
// so a CIDR or a clusterIP in the Kubernetes API server's validation text is not touched.
var failedCall = regexp.MustCompile(`(?:Get|Post|Put|Patch|Delete|Head|Options|parse) \\*"[a-z][a-z0-9+.-]*://[^"\n]*":.*` +
	`|(?:Get|Post|Put|Patch|Delete|Head|Options) \\*".*: (?:the store redirected (?:to another|from https)|stopped after \d+ redirects).*` +
	`|(?:dial|read|write|readfrom|writeto) (?:tcp|udp)\S* .*` +
	`|lookup \S+ on \S+: .*|lookup \S+: (?:no such host|server misbehaving|i/o timeout|.*name resolution).*` +
	`|proxy error from \S+ while dialing .*` +
	`|(?:tls: [a-z ]+: )?x509: (?:certificate is (?:not )?valid for|cannot validate certificate for) .*` +
	"|(?s:failed to connect to `[^`\n]*`:.*)")

// callTimedOut matches what Go writes in a failed call whose time ran out: the context's deadline, http.Client's
// Timeout, a read, write or dial deadline, and the transport's waits for the TLS handshake and the response headers.
var callTimedOut = regexp.MustCompile(`context deadline exceeded|Client\.Timeout exceeded|i/o timeout|TLS handshake timeout|timeout awaiting response headers`)

// reasons are the only words that say why a call failed; the first that matches is used. They name no address, so the
// reason cannot bring one back.
var reasons = []struct {
	has *regexp.Regexp
	say string
}{
	{regexp.MustCompile(`the store redirected (to another|from https)`), "the store's redirect was not followed"},
	{regexp.MustCompile(`stopped after \d+ redirects`), "too many redirects"},
	{regexp.MustCompile(`getting credentials`), "credentials could not be obtained"},
	{regexp.MustCompile(`certificate signed by unknown authority`), "certificate signed by unknown authority"},
	{regexp.MustCompile(`certificate has expired or is not yet valid`), "certificate has expired or is not yet valid"},
	{regexp.MustCompile(`certificate is valid for|certificate is not valid for|doesn't contain any IP SANs`), "certificate is not valid for this address"},
	{regexp.MustCompile(`server gave HTTP response to HTTPS client`), "server gave HTTP response to HTTPS client"},
	{regexp.MustCompile(`remote error: tls: `), "TLS refused by the server"},
	{regexp.MustCompile(`connection refused`), "connection refused"},
	{regexp.MustCompile(`no such host`), "no such host"},
	{regexp.MustCompile(`server misbehaving`), "name lookup failed"},
	{regexp.MustCompile(`no endpoints available for service`), "no endpoints available for the service"},
	{regexp.MustCompile(`service "[^"]*" not found`), "service not found"},
	{regexp.MustCompile(`no route to host`), "no route to host"},
	{regexp.MustCompile(`network is unreachable`), "network is unreachable"},
	{regexp.MustCompile(`connection reset by peer`), "connection reset by peer"},
	{regexp.MustCompile(`broken pipe|\bEOF\b`), "connection closed"},
	{regexp.MustCompile(`context canceled`), "request canceled"},
	{regexp.MustCompile(`malformed HTTP response`), "malformed HTTP response"},
	{regexp.MustCompile(`code 50[234]`), "bad gateway"},
	{regexp.MustCompile(`^parse `), "the address cannot be read"},
	{regexp.MustCompile(`password authentication failed|SQLSTATE 28`), "sign-in refused"},
}

// outcome is the words a failed call is shown as: it ran out of time, or it did not connect and why (a fixed reason).
func outcome(call string, timedOut bool) string {
	if timedOut || callTimedOut.MatchString(call) {
		return upstreamTimedOut
	}
	for _, r := range reasons {
		if r.has.MatchString(call) {
			return upstreamUnreachable + " (" + r.say + ")"
		}
	}
	return upstreamUnreachable
}

// Public is err as a caller may read it: what failed stays, the internal address it failed at does not (OWASP Error
// Handling: generic response, details logged server side). A call whose time ran out reads as such (TimedOut), any
// other failed call as unreachable with one of a fixed list of reasons. The whole error goes to the log.
func Public(err error) string { return PublicWith(err) }

// PublicWith is Public whose log line carries attrs too (slog key and value pairs), so a text stored without its raw
// words (a drain's row) can be found from the log by what the caller knows of it.
func PublicWith(err error, attrs ...any) string {
	if err == nil {
		return ""
	}
	msg := err.Error()
	timedOut := typedTimeout(err)
	public := failedCall.ReplaceAllStringFunc(msg, func(call string) string { return outcome(call, timedOut) })
	// a body that was no Status is not the API server's own words: it reads as a store's answer does
	if ForeignBody(err) {
		public = answerText(msg)
	}
	logChanged(msg, public, attrs...)
	return public
}

// ForeignBody says whether err holds a body that was no Kubernetes Status. A service that calls the Kubernetes API sets
// it, so the others do not carry its modules.
var ForeignBody = func(error) bool { return false }

// quotedBreak is a doubled backslash, or a line end or tab as a quoted body writes it.
var quotedBreak = regexp.MustCompile(`\\\\|\\[rnt]`)

// spaceQuotedBreaks puts a space where a quoted body broke a line: a letter before an address hides where it starts.
func spaceQuotedBreaks(s string) string {
	return quotedBreak.ReplaceAllStringFunc(s, func(m string) string {
		if m == `\\` {
			return m
		}
		return " "
	})
}

var anyQuotedBreak = regexp.MustCompile(`\\+[rnt]`)

// address is an address inside a text a store wrote: a URL, an [IPv6]:port, an IPv6 address, an IPv4 address (with a port
// or a prefix length), a host.name:port, a cluster DNS name.
var address = regexp.MustCompile(`[a-z][a-z0-9+.-]*://[^\s"'<>\\)]+` +
	`|\[[0-9a-fA-F:.]*:[0-9a-fA-F:.]*\]:\d{1,5}` +
	`|\b(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}\b` +
	`|\b(?:[0-9a-fA-F]{1,4}:){1,7}:(?:[0-9a-fA-F]{1,4}(?::[0-9a-fA-F]{1,4}){0,6}\b)?` +
	`|::[0-9a-fA-F]{1,4}(?::[0-9a-fA-F]{1,4}){0,6}\b` +
	`|\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5}\b|/\d{1,2}\b|\b)` +
	`|\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z][A-Za-z0-9-]*:\d{2,5}\b` +
	`|\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\.svc(?:\.[A-Za-z0-9-]+)*\b`)

// internalHost is a URL to hide: its host is an IP, a name with no dot, has a port, or ends .svc, .local or .internal.
// Other URLs (a documentation link) stay.
var internalHost = regexp.MustCompile(`^[a-z][a-z0-9+.-]*://(?:[^/@]*@)?(?:\[|(?:\d{1,3}\.){3}\d{1,3}(?:[:/?]|$)|[^/:?.]+(?:[:/?]|$)|[^/?]*:\d+|[^/?]*\.(?:svc|local|internal)(?:[./:?]|$))`)

// sourceFile is what ends a `name.ext:line` position (main.go:120, rules.yaml:7): the part after the last dot of a
// host.name:port that is a file's extension, not a top-level domain.
var sourceFile = regexp.MustCompile(`(?i)\.(?:go|py|rb|js|jsx|ts|tsx|java|kt|rs|c|h|cc|cpp|hpp|cs|php|yaml|yml|json|toml|xml|txt|md|conf|cfg|ini|log|tpl|gotmpl|proto|sql|lua)$`)

// imageTail is what follows a registry's host:port in an image reference: /path/name with a :tag or an @sha256 digest.
var imageTail = regexp.MustCompile(`^/[a-z0-9][a-z0-9._-]*(?:/[a-z0-9._-]+)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}|@sha256:[0-9a-f]{64})`)

// ipv4Start is a found text that begins with an IPv4 address: a registry given by IP is hidden.
var ipv4Start = regexp.MustCompile(`^(?:\d{1,3}\.){3}\d{1,3}`)

// versionBefore ends the text before a four-part version number (version 1.2.3.4, app@1.2.3.4).
var versionBefore = regexp.MustCompile(`(?i)(?:version[ :=]*v?|@)$`)

// keptURL is a URL left in a text, without its query: what follows the ? may hold a token.
func keptURL(u string) string {
	i := strings.IndexByte(u, '?')
	if i < 0 || u[i:] == "?…" {
		return u
	}
	return u[:i] + "?…"
}

// Answer is a text a store wrote (the body of its failure answer), as a caller may read it: failed calls inside it read
// as Public words them, and the addresses left become <address>, in a label value or a query too (a reader who typed the
// address does not need it echoed, and one who did not must not get it). A documentation link stays without its query, a
// file position (main.go:120), an image reference (registry.example.com:5000/app:1) and a version after the word version
// stay too. Call it only where such a body becomes an error, never on a Kubernetes API server's own text (a CIDR or a
// clusterIP in it is the message) nor on a success.
func Answer(text string) string {
	shown := answerText(text)
	logChanged(text, shown)
	return shown
}

// Hidden is Answer for a text read from storage each time it is shown (a recording's last error): the same words, with no
// log line for each read; the raw text was logged when it was written.
func Hidden(text string) string { return answerText(text) }

func answerText(text string) string {
	shown := failedCall.ReplaceAllStringFunc(spaceQuotedBreaks(text), func(call string) string { return outcome(call, false) })
	var out strings.Builder
	at := 0
	// A break quoted twice (a JSON body inside a quoted message) glues its letter to the address: looked for without it.
	seen := anyQuotedBreak.ReplaceAllStringFunc(shown, func(m string) string { return strings.Repeat(" ", len(m)) })
	for _, m := range address.FindAllStringIndex(seen, -1) {
		found := shown[m[0]:m[1]]
		switch {
		case strings.Contains(found, "://") && !internalHost.MatchString(found):
			out.WriteString(shown[at:m[0]])
			out.WriteString(keptURL(found))
			at = m[1]
			continue
		case !strings.Contains(found, "://") && strings.Contains(found, "/"): // a CIDR in the query
			continue
		case !strings.Contains(found, "://") && !strings.Contains(found, ":") && strings.Count(found, ".") == 3 && versionBefore.MatchString(shown[max(0, m[0]-12):m[0]]):
			continue
		case sourceFile.MatchString(found[:max(0, strings.LastIndexByte(found, ':'))]) && strings.Contains(found, ":") && !strings.Contains(found, "://") && !strings.Contains(found, "["):
			continue
		case strings.Contains(found, ":") && !strings.Contains(found, "://") && imageTail.MatchString(shown[m[1]:]) && !strings.HasPrefix(found, "[") && !ipv4Start.MatchString(found):
			continue
		}
		out.WriteString(shown[at:m[0]])
		out.WriteString("<address>")
		at = m[1]
	}
	out.WriteString(shown[at:])
	return out.String()
}

// WithAddress is err for a reader allowed to see where a call went (the cluster's registrar, a model's manager): the
// address stays, but the query string and every secret are removed, as in the log.
func WithAddress(err error) string {
	if err == nil {
		return ""
	}
	return Logged(err.Error())
}

// quotedQueryString is the query of an address Go quoted ("scheme://host/path?…" or "//host/path?…"): its path may hold a
// space or an escaped quote, and the query goes up to the closing quote.
var quotedQueryString = regexp.MustCompile(`((?:^|[^\\])"(?:[a-zA-Z][a-zA-Z0-9+.-]*:)?//(?:\\.|[^\s"/?\\])*(?:/(?:\\.|[^"\\\n?])*)?)\?(?:\\.|[^"\\\n])*`)

// goAddress is the query of the address a failed call or an unread Location header quotes, relative ones too ("/path?…",
// "name?…", "?…").
var goAddress = regexp.MustCompile(`((?:(?:Get|Post|Put|Patch|Delete|Head|Options|parse) |Location header )"(?:\\.|[^"\\\n?])*)\?(?:\\.|[^"\\\n])*`)

// queryString is the query of an address that is not quoted: it ends at a space.
var queryString = regexp.MustCompile(`((?::|")//[^\s"?]*)\?[^\s"]*`)

// userInfo is the user and password of an address written without its scheme ("//user:word@host/path"); redact.Text
// removes those of a full URL.
var userInfo = regexp.MustCompile(`("//)[^\s"/?]*@`)

// maxLogged is the most of a raw text the log keeps.
const maxLogged = 2000

// Logged is a raw error text as the log keeps it: its query strings cut, credentials removed (redact.Text with every
// credential rule on) and its length capped.
func Logged(s string) string {
	s = goAddress.ReplaceAllString(s, "$1?…")
	s = quotedQueryString.ReplaceAllString(s, "$1?…")
	s = queryString.ReplaceAllString(s, "$1?…")
	s = userInfo.ReplaceAllString(s, "$1")
	s, _ = redact.Text(s, redact.Options{Enabled: true})
	if len(s) > maxLogged {
		s = strings.ToValidUTF8(s[:maxLogged], "") + "…"
	}
	return s
}

// logChanged writes what the caller did not see only when something was changed, so a validation text that holds a
// value is not copied into the log.
func logChanged(raw, shown string, attrs ...any) {
	if raw != shown {
		slog.Warn("upstream call failed", append([]any{"err", Logged(raw), "shown", Logged(shown)}, attrs...)...)
	}
}

// TimedOut says whether err holds a call whose time ran out, as Public words it: by Go's rule (context.DeadlineExceeded
// or an error whose Timeout() is true), or for an error flattened to text on the way, by the text of the failed call.
// A server's own answer that names a timeout is not one.
func TimedOut(err error) bool {
	if err == nil {
		return false
	}
	if typedTimeout(err) {
		return true
	}
	for _, call := range failedCall.FindAllString(err.Error(), -1) {
		if callTimedOut.MatchString(call) {
			return true
		}
	}
	return false
}

// typedTimeout is the stores' rule for a call that ran out of time (alerts, traces, log search).
func typedTimeout(err error) bool {
	var te interface{ Timeout() bool }
	return errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &te) && te.Timeout())
}
