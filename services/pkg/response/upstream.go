package response

import (
	"context"
	"errors"
	"log/slog"
	"regexp"
)

// upstreamUnreachable stands in for a failed call in what a caller reads.
const upstreamUnreachable = "server unreachable"

// upstreamTimedOut stands in for a call whose time ran out before an answer.
const upstreamTimedOut = "server did not answer in time"

// failedCall matches the text of a failed outbound call as Go writes it: net/url's `Get "http://host/path": dial tcp
// 10.0.0.1:80: …`, or the dial or lookup alone. Also when an error on the way flattened it to text with %v.
var failedCall = regexp.MustCompile(`(?:Get|Post|Put|Patch|Delete|Head|Options) "[a-z][a-z0-9+.-]*://[^"]*":.*|(?:dial (?:tcp|udp)|lookup) .*`)

// callTimedOut matches what Go writes in a failed call whose time ran out: the context's deadline, http.Client's
// Timeout, a read, write or dial deadline, and the transport's waits for the TLS handshake and the response headers.
var callTimedOut = regexp.MustCompile(`context deadline exceeded|Client\.Timeout exceeded|i/o timeout|TLS handshake timeout|timeout awaiting response headers`)

// Public is err as a caller may read it: what failed stays, the internal address it failed at does not (OWASP Error
// Handling: generic response, details logged server side). A call whose time ran out reads as such (TimedOut), any
// other failed call as unreachable. The whole error goes to the log.
func Public(err error) string {
	if err == nil {
		return ""
	}
	msg := err.Error()
	timedOut := typedTimeout(err)
	public := failedCall.ReplaceAllStringFunc(msg, func(call string) string {
		if timedOut || callTimedOut.MatchString(call) {
			return upstreamTimedOut
		}
		return upstreamUnreachable
	})
	if public != msg {
		slog.Warn("upstream call failed", "err", msg)
	}
	return public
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
