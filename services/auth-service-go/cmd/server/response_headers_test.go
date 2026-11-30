package main

import (
	"net/http"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	chimw "github.com/go-chi/chi/v5/middleware"

	"github.com/junginho0901/kubeast/services/pkg/answerheaders"
)

// Each route the router has, found by walking it, is asked with no token and by a person, and each read by a global admin:
// what it answers has no header the gateway does not count on.
func TestEveryAnswerOfARouteHasTheHeadersTheGatewayCountsOn(t *testing.T) {
	api := newAuthAPI(t, pendingRequest{owner: "requester"})
	var routes [][2]string
	if err := chi.Walk(api.router.(chi.Routes), func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		routes = append(routes, [2]string{method, route})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if len(routes) < 70 {
		t.Fatalf("only %d routes were found: the walk lost some", len(routes))
	}
	// as main.go: the fakes answer some reads with a panic, the audit log's among them
	api.router = chimw.Recoverer(api.router)
	person, admin := api.sessionToken(), api.grantor([]string{"*"})
	answers := map[int]int{}
	for _, route := range routes {
		method, path := route[0], route[1]
		if !strings.HasPrefix(path, "/api/v1/") {
			t.Errorf("%s %s is not under /api/, where the gateway's answers are no-store", method, path)
		}
		for who, token := range map[string]string{"no token": "", "a person": person, "a global admin": admin} {
			if who == "a global admin" && method != http.MethodGet {
				continue
			}
			w := api.raw(token, method, routeParam.ReplaceAllString(path, "x"), "{}")
			answers[w.Code]++
			for _, fault := range answerheaders.Faults(w.Header(), w.Body.Bytes()) {
				t.Errorf("%s %s (%s, %d): %s", method, path, who, w.Code, fault)
			}
		}
	}
	t.Logf("%d routes asked, answers by status %v", len(routes), answers)
	if answers[http.StatusUnauthorized] < 50 || answers[http.StatusForbidden] < 30 || answers[http.StatusOK] < 15 {
		t.Errorf("answers by status %v: the refusals and the answers were not read", answers)
	}
}
