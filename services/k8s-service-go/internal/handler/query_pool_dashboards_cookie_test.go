package handler

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// The dashboard read check asks with the token the sign-in check read: the __Host- cookie, not one planted beside it.
func TestBearerOfTakesTheSessionCookieByItsRules(t *testing.T) {
	for cookie, want := range map[string]string{
		"kubeast.token=other; __Host-kubeast.token=own":  "own",
		"kubeast.token=before":                           "before",
		"__Host-kubeast.token=a; __Host-kubeast.token=b": "",
	} {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.Header.Set("Cookie", cookie)
		if got := bearerOf(r, "kubeast.token"); got != want {
			t.Errorf("%s: %q, want %q", cookie, got, want)
		}
	}
}
