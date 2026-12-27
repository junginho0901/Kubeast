package handler

import (
	"fmt"
	"net/http"

	"github.com/go-chi/chi/v5"
	apipath "k8s.io/apimachinery/pkg/api/validation/path"

	"github.com/junginho0901/kubeast/services/pkg/pathparams"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// objectNameParams are the route parameters that name a Kubernetes object or namespace, which client-go takes only as
// a path segment name (no "/" or "%", not "." or "..").
var objectNameParams = map[string]string{
	"namespace":       "namespace",
	"name":            "resource name",
	"pod_name":        "resource name",
	"deployment_name": "resource name",
	"service_name":    "resource name",
	// the custom resource routes: one word of the API server's path each
	"group":   "API group",
	"version": "API version",
	"plural":  "resource",
}

// PathParams gives every handler and middleware after it the route's parameters as the path's words. chi matches a
// path on r.URL.RawPath when the client escaped it otherwise than Go would (a "(" left as it is, a space as %20 beside
// it), and then keeps each parameter escaped: an object named "rb <x>(1)" reached its handler as "rb%20%3Cx%3E(1)",
// which no object has and client-go refuses. Such a path's parameters are unescaped here (pathparams.UnescapeParams,
// the rule auth-service and session-service take too), once per request, in the inline group so the route is already
// matched; a path chi matched on r.URL.Path holds them unescaped already. A
// parameter that does not unescape, or an object name or namespace that client-go would refuse, is a 400 in
// client-go's words, before anything reads the cluster.
func PathParams(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rctx := chi.RouteContext(r.Context())
		if rctx == nil {
			next.ServeHTTP(w, r)
			return
		}
		if refusal := pathparams.UnescapeParams(r); refusal != "" {
			response.Error(w, http.StatusBadRequest, refusal)
			return
		}
		params := &rctx.URLParams
		for i, key := range params.Keys {
			what, ok := objectNameParams[key]
			if !ok || i >= len(params.Values) {
				continue
			}
			if msgs := apipath.IsValidPathSegmentName(params.Values[i]); len(msgs) > 0 {
				response.Error(w, http.StatusBadRequest, fmt.Sprintf("invalid %s %q: %v", what, params.Values[i], msgs))
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}
