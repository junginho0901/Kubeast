package security

import (
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// tokenUseOf is the Kubeast-Token-Use field of a token's header, nil when it has none.
func tokenUseOf(t *testing.T, token string) any {
	t.Helper()
	segment, _, _ := strings.Cut(token, ".")
	raw, err := base64.RawURLEncoding.DecodeString(segment)
	if err != nil {
		t.Fatal(err)
	}
	var header map[string]any
	if err := json.Unmarshal(raw, &header); err != nil {
		t.Fatal(err)
	}
	return header["Kubeast-Token-Use"]
}

func TestTokensSayWhereTheyMayTravel(t *testing.T) {
	m := newTestManager(t)
	// enough clusters that the token is issued without its grants, on the second signing
	many := auth.PermissionMatrix{}
	for i := range 200 {
		many[strings.Repeat("c", 20)+string(rune('A'+i%26))+strings.Repeat("x", i/26)] = []string{"resource.*.read", "resource.*.write"}
	}
	check := func(about, token string, err error, want any) {
		t.Helper()
		if err != nil {
			t.Fatalf("%s: %v", about, err)
		}
		if got := tokenUseOf(t, token); got != want {
			t.Errorf("%s: Kubeast-Token-Use = %v, want %v", about, got, want)
		}
	}
	for _, secure := range []bool{false, true} {
		m.HostCookie = secure
		var want any
		if secure {
			want = "host-cookie"
		}
		tok, err := m.CreateToken("u1", "u1@example.com", "Member", nil, nil, nil, 0)
		check("a sign-in's", tok, err, want)
		tok, err = m.CreateToken("u1", "u1@example.com", "Member", many, nil, nil, 0)
		check("a sign-in's without its grants", tok, err, want)
		tok, err = m.CreateAPIKeyToken("u1", "u1@example.com", "Member", nil, nil, nil, 0, "key-1")
		check("an API key's", tok, err, "header-only")
		tok, err = m.CreateAPIKeyToken("u1", "u1@example.com", "Member", many, nil, nil, 0, "key-1")
		check("an API key's without its grants", tok, err, "header-only")
		tok, err = m.CreateAPIKeyToken("u1", "u1@example.com", "Member", nil, nil, nil, 0, "oauth:g1")
		check("an OAuth grant's", tok, err, "oauth")
		tok, err = m.CreateInvestigatorToken("c", "", nil, time.Minute)
		check("the investigator's", tok, err, "header-only")
	}
}
