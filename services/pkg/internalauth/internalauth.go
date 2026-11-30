// Package internalauth authenticates service-to-service calls on the
// /internal routes with a shared bearer-style token (header X-Internal-Token).
//
// The gateway never proxies /internal, so these routes are reachable only on
// the cluster network; the token makes the *caller* a known service as well,
// so a user's session alone (or any pod that can open a connection) cannot
// pull a cluster kubeconfig. The end user's own credential still travels in
// Authorization for authorization and the audit actor — the two are checked
// separately (OWASP microservices: authenticate the calling service, propagate
// the user context as its own validated claim).
//
// The token is static (a Secret value, like a Kubernetes static token file):
// changing it means rolling the services that hold it. An unset token refuses
// every internal call with 503 rather than letting them through.
package internalauth

import (
	"crypto/subtle"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/response"
)

// Header carries the token.
const Header = "X-Internal-Token"

// Env is the variable every service reads the token from.
const Env = "INTERNAL_API_TOKEN"

// MinSecretBytes is the shortest shared secret a service starts with: 32 bytes, the output size of SHA-256, under which
// RFC 2104 §3 strongly discourages an HMAC key. It holds for this token and for AI_APPROVAL_SECRET, the HMAC key
// ai-service and tool-server sign approvals with.
const MinSecretBytes = 32

// ErrSecretTooShort is the start-up error for a shared secret that is set but shorter than MinSecretBytes.
var ErrSecretTooShort = errors.New("shared secret too short")

// CheckSecretLength returns ErrSecretTooShort when value, without surrounding spaces, is set and shorter than
// MinSecretBytes; the message names env and the length, never the value. An empty value passes: each service already
// answers an unset secret (503 on the calls that need it, or no start).
func CheckSecretLength(env, value string) error {
	n := len(strings.TrimSpace(value))
	if n == 0 || n >= MinSecretBytes {
		return nil
	}
	return fmt.Errorf("%w: %s is %d bytes; Kubeast services start only with shared secrets of %d bytes or more. "+
		"Put a value of %d bytes or more (openssl rand -hex 32) in %s of every service that reads it",
		ErrSecretTooShort, env, n, MinSecretBytes, MinSecretBytes, env)
}

// Middleware refuses requests whose token does not match. token == "" refuses
// all of them (503) so a misconfigured deployment fails closed and visibly.
func Middleware(token string) func(http.Handler) http.Handler {
	token = strings.TrimSpace(token)
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if token == "" {
				response.Error(w, http.StatusServiceUnavailable, "internal API token not configured")
				return
			}
			got := strings.TrimSpace(r.Header.Get(Header))
			if got == "" || subtle.ConstantTimeCompare([]byte(got), []byte(token)) != 1 {
				response.Error(w, http.StatusUnauthorized, "internal API token required")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// Set puts the token on an outgoing request (no-op when empty, so the callee
// answers 401 and the log says why).
func Set(req *http.Request, token string) {
	if token = strings.TrimSpace(token); token != "" {
		req.Header.Set(Header, token)
	}
}
