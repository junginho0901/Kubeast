package auth

import (
	"crypto/subtle"
	"net/http"
	"os"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/internalauth"
)

// MarkedTokenHopAllowed reports whether a request that carries a token made for an OAuth grant also carries the
// services' internal token (X-Internal-Token, the value of INTERNAL_API_TOKEN). A service takes such a token in the
// Authorization header only from another service holding that secret, the MCP server of ai-service and the tool
// server calling on the agent's behalf; a pod that merely reaches the service with a stolen token is refused. An unset
// secret refuses every marked token. The comparison takes the same time for any value of the same length.
func MarkedTokenHopAllowed(r *http.Request) bool {
	return MarkedTokenHopAllowedHeader(r.Header)
}

// MarkedTokenHopAllowedHeader is MarkedTokenHopAllowed for a caller that holds the request headers only.
func MarkedTokenHopAllowedHeader(h http.Header) bool {
	want := strings.TrimSpace(os.Getenv(internalauth.Env))
	if want == "" {
		return false
	}
	got := strings.TrimSpace(h.Get(internalauth.Header))
	return got != "" && subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1
}

// SetMarkedTokenHop adds the internal token to a call to another service when the Authorization value it forwards
// holds a token made for an OAuth grant; any other credential goes out as before.
func SetMarkedTokenHop(req *http.Request, authorization, internalToken string) {
	if IsOAuthMarked(authorization) {
		internalauth.Set(req, internalToken)
	}
}
