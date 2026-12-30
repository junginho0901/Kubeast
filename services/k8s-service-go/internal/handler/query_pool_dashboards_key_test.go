package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sync"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// An answer of dashboards-service is kept for the grant of the token that asked: a person's sign-in token and an API
// key's token with a narrower ceiling, a grant limited to no namespace and another person with the same grant each ask
// for themselves, and a token refreshed with the same grant reads the answer kept.
func TestADashboardReadIsKeptForOneGrantAndNeverAnswersAnother(t *testing.T) {
	var mu sync.Mutex
	asked := map[string]int{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token := r.Header.Get("Authorization")
		mu.Lock()
		asked[token]++
		mu.Unlock()
		if token == "Bearer narrow" {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"detail":"You do not hold resource.dashboard.read on cluster self"}`))
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"id": "d1", "scope": map[string]string{"cluster": "self"}})
	}))
	t.Cleanup(srv.Close)
	questions := func() (n int) {
		mu.Lock()
		defer mu.Unlock()
		for _, c := range asked {
			n += c
		}
		return n
	}
	d := newDashboardReads(srv.URL, "kubeast.token")
	read := func(p auth.TokenPayload, token string) bool {
		r := httptest.NewRequest(http.MethodGet, "/api/v1/logsearch/query", nil)
		r.Header.Set("Authorization", "Bearer "+token)
		return d.readable(r.WithContext(context.WithValue(r.Context(), auth.TokenPayloadContextKey(), p)), "d1", "self")
	}

	session := auth.TokenPayload{UserID: "u1", Email: "u1@example.com", Perms: auth.PermissionMatrix{"self": {"resource.dashboard.read"}},
		Roles: map[string]string{"self": "Read"}, AuthTime: 100, ExpiresAt: 1000}
	apiKey := auth.TokenPayload{UserID: "u1", Email: "u1@example.com", Perms: auth.PermissionMatrix{"other": {"resource.dashboard.read"}},
		Roles: map[string]string{"other": "Read"}, APIKeyID: "k1", AuthTime: 100, ExpiresAt: 1000}
	refreshed := session
	refreshed.ExpiresAt = 2000
	noneHere := session
	noneHere.Namespaces = map[string][]string{"self": {}}
	someoneElse := session
	someoneElse.UserID = "u2"

	steps := []struct {
		name      string
		p         auth.TokenPayload
		token     string
		want      bool
		questions int
	}{
		{"the sign-in's token", session, "wide", true, 1},
		{"the API key's token of a narrower ceiling, after the sign-in's yes", apiKey, "narrow", false, 2},
		{"the sign-in's token refreshed with the same grant", refreshed, "wide-refreshed", true, 2},
		{"the API key's token again", apiKey, "narrow", false, 2},
		{"the same person with a grant limited to no namespace there", noneHere, "narrow", false, 3},
		{"another person with the same grant", someoneElse, "narrow", false, 4},
		{"the sign-in's token again", session, "wide", true, 4},
	}
	for _, s := range steps {
		if got := read(s.p, s.token); got != s.want || questions() != s.questions {
			t.Fatalf("%s: %v after %d questions, want %v after %d", s.name, got, questions(), s.want, s.questions)
		}
	}
}

// Every field of the token is in the key of a kept answer but those that decide no answer of dashboards-service; a
// field added to auth.TokenPayload fails here until it is put in the key or named as deciding none.
func TestEveryTokenFieldThatDecidesADashboardReadIsInItsKey(t *testing.T) {
	decideNone := map[string]bool{"Email": true, "TokenVersion": true, "AuthTime": true, "ExpiresAt": true, "ProvedAt": true}
	base := auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"self": {"resource.dashboard.read"}}}
	baseKey, ok := dashboardReadKey(base, "d1", "self")
	if !ok {
		t.Fatal("no key for a plain token")
	}
	typ := reflect.TypeOf(base)
	for i := 0; i < typ.NumField(); i++ {
		f := typ.Field(i)
		p := base
		v := reflect.ValueOf(&p).Elem().Field(i)
		switch v.Kind() {
		case reflect.String:
			v.SetString(v.String() + "-other")
		case reflect.Int, reflect.Int64:
			v.SetInt(v.Int() + 7)
		case reflect.Map:
			m := reflect.MakeMap(f.Type)
			for _, k := range v.MapKeys() {
				m.SetMapIndex(k, v.MapIndex(k))
			}
			var elem reflect.Value
			switch f.Type.Elem().Kind() {
			case reflect.String:
				elem = reflect.ValueOf("other").Convert(f.Type.Elem())
			case reflect.Slice:
				elem = reflect.ValueOf([]string{"other"}).Convert(f.Type.Elem())
			default:
				t.Fatalf("field %s: a map of %s this test does not set", f.Name, f.Type.Elem())
			}
			m.SetMapIndex(reflect.ValueOf("c-other"), elem)
			v.Set(m)
		default:
			t.Fatalf("field %s of kind %s: set it here and say whether it decides an answer", f.Name, v.Kind())
		}
		key, ok := dashboardReadKey(p, "d1", "self")
		if !ok {
			t.Fatalf("field %s: no key", f.Name)
		}
		if same := key == baseKey; same != decideNone[f.Name] {
			t.Errorf("field %s changed: key the same = %v, want %v", f.Name, same, decideNone[f.Name])
		}
	}
	for _, c := range [][2]string{{"d2", "self"}, {"d1", "other"}} {
		if key, _ := dashboardReadKey(base, c[0], c[1]); key == baseKey {
			t.Errorf("dashboard %s of cluster %s has the key of d1 of self", c[0], c[1])
		}
	}
}
