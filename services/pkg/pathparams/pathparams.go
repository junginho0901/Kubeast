// Package pathparams gives handlers a route's parameters as the path's words.
package pathparams

import (
	"fmt"
	"net/http"
	"net/url"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/pkg/response"
)

// Unescape gives every handler and middleware after it the route's parameters as the path's words: chi matches a path
// on r.URL.RawPath when the client escaped it otherwise than Go would (a "(" left as it is, a space as %20 beside it)
// and then keeps each parameter escaped. It runs in an inline group (chi Group or With), where the route is already
// matched. A parameter that does not unescape is a 400 naming it.
func Unescape(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if refusal := UnescapeParams(r); refusal != "" {
			response.Error(w, http.StatusBadRequest, refusal)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// UnescapeParams unescapes, in place and once, the parameters of a route chi matched on r.URL.RawPath; a path chi
// matched on r.URL.Path holds them unescaped already. It answers why a parameter that does not unescape is refused,
// or "".
func UnescapeParams(r *http.Request) string {
	rctx := chi.RouteContext(r.Context())
	if rctx == nil || r.URL.RawPath == "" {
		return ""
	}
	params := &rctx.URLParams
	for i, v := range params.Values {
		words, err := url.PathUnescape(v)
		if err != nil {
			return fmt.Sprintf("invalid %s %q in the path: %v", params.Keys[i], v, err)
		}
		params.Values[i] = words
	}
	return ""
}
