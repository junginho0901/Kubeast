package auth

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"sort"
	"strings"
	"testing"
)

func sortedList(l []string) string {
	s := append([]string(nil), l...)
	sort.Strings(s)
	return strings.Join(s, ",")
}

// The cases ai-service's test_token_version_grants.py runs too: the same answer gives the same grants in both languages.
func TestFetchTokenVersion_FixtureCases(t *testing.T) {
	raw, err := os.ReadFile("../../ai-service/tests/fixtures/token_version_grants_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Cases []struct {
			Name string          `json:"name"`
			Body json.RawMessage `json:"body"`
			Want *struct {
				Matrix     map[string][]string `json:"matrix"`
				Roles      map[string]string   `json:"roles"`
				Namespaces map[string][]string `json:"namespaces"`
			} `json:"want"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	if len(f.Cases) == 0 {
		t.Fatal("no cases")
	}
	for _, c := range f.Cases {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write(c.Body)
		}))
		v := NewJWTValidator(JWKSConfig{JWKSURL: srv.URL, Issuer: "iss", Audience: "aud", TokenVersionURL: srv.URL})
		state, err := v.fetchTokenVersion("tok", "u1")
		srv.Close()
		if err != nil {
			t.Errorf("%s: %v", c.Name, err)
			continue
		}
		if c.Want == nil {
			if state.Grants != nil {
				t.Errorf("%s: grants %v, want none", c.Name, state.Grants)
			}
			continue
		}
		g := state.Grants
		if g == nil {
			t.Errorf("%s: no grants", c.Name)
			continue
		}
		if len(g.Perms) != len(c.Want.Matrix) || len(g.Roles) != len(c.Want.Roles) || len(g.Namespaces) != len(c.Want.Namespaces) {
			t.Errorf("%s: %v %v %v", c.Name, g.Perms, g.Roles, g.Namespaces)
			continue
		}
		for id, w := range c.Want.Matrix {
			if sortedList(g.Perms[id]) != sortedList(w) {
				t.Errorf("%s: %s %v want %v", c.Name, id, g.Perms[id], w)
			}
		}
		for id, w := range c.Want.Roles {
			if g.Roles[id] != w {
				t.Errorf("%s: role %s", c.Name, id)
			}
		}
		for id, w := range c.Want.Namespaces {
			if sortedList(g.Namespaces[id]) != sortedList(w) {
				t.Errorf("%s: ns %s %v want %v", c.Name, id, g.Namespaces[id], w)
			}
		}
	}
}
