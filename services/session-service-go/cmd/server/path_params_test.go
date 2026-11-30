package main

import (
	"os"
	"strings"
	"testing"
)

// The conversation routes take pathparams.Unescape in an inline group under /api/v1, after the token check and before
// the first route with a parameter: a Use on the /api/v1 router itself runs before the route is matched and would
// unescape nothing (pathparams' tests hold what it does).
func TestTheConversationRoutesUnescapeTheirParameters(t *testing.T) {
	raw, err := os.ReadFile("main.go")
	if err != nil {
		t.Fatal(err)
	}
	src := string(raw)
	if n := strings.Count(src, "r.Use(pathparams.Unescape)"); n != 1 {
		t.Fatalf("%d uses of pathparams.Unescape, want 1", n)
	}
	api, token, group := strings.Index(src, `r.Route("/api/v1"`), strings.Index(src, "r.Use(jwtValidator.Middleware)"), strings.Index(src, "r.Group(func(r chi.Router) {")
	unescape, first := strings.Index(src, "r.Use(pathparams.Unescape)"), strings.Index(src, "{session_id}")
	if api < 0 || !(api < token && token < group && group < unescape && unescape < first) {
		t.Fatalf("/api/v1 at %d, token check at %d, group at %d, Unescape at %d, first route with a parameter at %d", api, token, group, unescape, first)
	}
	if between := src[group:unescape]; strings.Count(between, "r.Get(")+strings.Count(between, "r.Post(") != 0 {
		t.Fatalf("a route comes before Unescape in its group: %q", between)
	}
}
